#!/usr/bin/env bash
# Neo X ERC-721 practice task (templates/neox-foundry-erc721):
#   1. git init + forge install (pinned forge-std, OpenZeppelin) + forge build + forge test
#   2. Anvil fork of T4 (needs internet; no keys: Anvil dev account via --unlocked)
#      forge script deploy, then the viem client: multicall reads, mint 2, custom-error decode, owner/uri reads
#   3. cast checks: non-owner withdraw reverts, owner withdraw empties the contract
#   4. read-only: viem multicall on live T4 + MainNet with and without the Multicall3 override (G75)
#   5. OPTIONAL real T4 broadcast, only if NEOX_ACCOUNT is set (owner/deployer keystore; buyer NEOX_ACCOUNT_2,
#      default t4-account-2): G66 check (forge script without fee flags must be refused), deploy with the flags
#      (price 0.001 GAS), buyer mints 2, viem client reads, non-owner withdraw simulated (reverts), owner withdraws.
#      Passwords: ~/.foundry/password-files/<account> (or NEOX_PASSWORD_DIR) passed with --password-file, never read.
# Usage: bash scripts/verify_neox_erc721.sh
#        NEOX_ACCOUNT=t4-account bash scripts/verify_neox_erc721.sh   (adds step 5, spends ~0.15 T4 GAS)
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neox721-verify.XXXXXX")"
T4=https://neoxt4seed1.ngd.network
PORT=${ANVIL_PORT:-8549}; RPC=http://127.0.0.1:$PORT
DEV=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266      # Anvil dev account 0 (public, unlocked)
DEV2=0x70997970C51812dc3A010C7d01b50e0d17dc79C8     # Anvil dev account 1
FEES=(--priority-gas-price 20gwei --gas-price 40gwei)
FAILED=0
. "$REPO/scripts/neox_keystore.sh"
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }

echo "== 0. Tools"
for t in forge anvil cast node npm git; do command -v $t >/dev/null || { echo "  ❌ $t missing"; exit 1; }; done
echo "  $(forge --version | head -1) | node $(node --version) | npm $(npm --version)"

echo "== 1. Build + test"
cp -R "$REPO/templates/neox-foundry-erc721" "$WORK/t" && cd "$WORK/t" || exit 1
git init -q
if forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.7.0 >"$WORK/install.log" 2>&1; then
  pass "forge install ($(grep -o 'Installed [^ ]* tag=[^@]*' "$WORK/install.log" | tr '\n' ' '))"
else fail "forge install"; tail -5 "$WORK/install.log"; fi
if forge build >"$WORK/build.log" 2>&1; then pass "forge build"; else fail "forge build"; tail -15 "$WORK/build.log"; fi
python3 -c "import json;m=json.load(open('out/GasPunks.sol/GasPunks.json'))['metadata'];print('    evmVersion:',m['settings']['evmVersion'],'| solc',m['compiler']['version'])" 2>/dev/null
if forge test >"$WORK/test.log" 2>&1; then pass "forge test"; else fail "forge test"; fi
grep -E "\[(PASS|FAIL)|Suite result" "$WORK/test.log" | sed 's/^/    /'

echo "== 2. Anvil fork of T4: deploy + viem client"
anvil --port "$PORT" --fork-url "$T4" --hardfork osaka >"$WORK/anvil.log" 2>&1 &
APID=$!; trap 'stop_pids $APID' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
echo "    fork chain-id $(cast chain-id --rpc-url "$RPC") at block $(cast block-number --rpc-url "$RPC")"
if forge script script/Deploy.s.sol --rpc-url "$RPC" --unlocked --sender $DEV --broadcast \
     --priority-gas-price 20gwei --with-gas-price 40gwei >"$WORK/deploy.log" 2>&1; then
  NFT=$(python3 -c "import json;print(json.load(open('broadcast/Deploy.s.sol/12227332/run-latest.json'))['receipts'][0]['contractAddress'])")
  DTX=$(python3 -c "import json;print(json.load(open('broadcast/Deploy.s.sol/12227332/run-latest.json'))['transactions'][0]['hash'])")
  pass "deploy at $NFT (gasUsed $(cast receipt "$DTX" gasUsed --rpc-url "$RPC"), tx type $(cast tx "$DTX" type --rpc-url "$RPC"), tip $(cast tx "$DTX" maxPriorityFeePerGas --rpc-url "$RPC") max $(cast tx "$DTX" maxFeePerGas --rpc-url "$RPC"))"
  [ "$(cast call "$NFT" 'owner()(address)' --rpc-url "$RPC")" = "$DEV" ] && pass "owner = deployer" || fail "owner"
else fail "deploy"; tail -10 "$WORK/deploy.log"; NFT=""; fi

if [ -n "$NFT" ]; then
  cd client
  if npm install --no-audit --no-fund >"$WORK/npm.log" 2>&1; then pass "npm install (viem $(node -p "require('viem/package.json').version"))"; else fail "npm install"; tail -5 "$WORK/npm.log"; fi
  npx tsx nft.ts "$RPC" "$NFT" $DEV >"$WORK/client.log" 2>&1; cat "$WORK/client.log" | sed 's/^/    /'
  grep -q "mint 2: success" "$WORK/client.log" && pass "viem mint" || fail "viem mint"
  grep -q "wrong payment reverted: WrongPayment" "$WORK/client.log" && pass "custom error decoded" || fail "custom error decode"
  grep -q "#2 owner $DEV uri ipfs://example/2" "$WORK/client.log" && pass "multicall ownerOf/tokenURI" || fail "multicall reads"
  cd ..

  echo "== 3. Withdraw (cast)"
  BAL=$(cast balance "$NFT" --rpc-url "$RPC"); echo "    contract balance: $BAL wei"
  if cast send "$NFT" 'withdraw(address)' $DEV2 --rpc-url "$RPC" --unlocked --from $DEV2 "${FEES[@]}" >"$WORK/w1.log" 2>&1; then
    fail "non-owner withdraw should revert"; else pass "non-owner withdraw reverts ($(grep -o 'OwnableUnauthorizedAccount\|custom error [^,]*' "$WORK/w1.log" | head -1))"; fi
  B0=$(cast balance $DEV2 --rpc-url "$RPC")
  if cast send "$NFT" 'withdraw(address)' $DEV2 --rpc-url "$RPC" --unlocked --from $DEV "${FEES[@]}" >"$WORK/w2.log" 2>&1 \
     && [ "$(cast balance "$NFT" --rpc-url "$RPC")" = 0 ]; then
    B1=$(cast balance $DEV2 --rpc-url "$RPC")
    pass "owner withdraw: recipient +$(python3 -c "print(($B1-$B0)/1e18)") GAS (gasUsed $(grep -E '^gasUsed' "$WORK/w2.log" | awk '{print $2}'))"
  else fail "owner withdraw"; tail -5 "$WORK/w2.log"; fi
fi
stop_pids $APID; trap - EXIT

echo "== 4. viem Multicall3 on live Neo X (read-only, G75)"
cat > client/mc.ts <<'TS'
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { neoxT4, neoxMainnet } from "viem/chains";
const MC3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;
const abi = parseAbi(["function getChainId() view returns (uint256)"]);
for (const base of [neoxT4, neoxMainnet]) {
  const call = { address: MC3, abi, functionName: "getChainId" } as const;
  let plain: string; try { await createPublicClient({ chain: base, transport: http() }).multicall({ contracts: [call] }); plain = "works"; } catch (e: any) { plain = "throws: " + e.shortMessage; }
  const fixed = { ...base, contracts: { ...base.contracts, multicall3: { address: MC3 } } };
  const r = await createPublicClient({ chain: fixed, transport: http() }).multicall({ allowFailure: false, contracts: [call] });
  console.log(`${base.name}: stock chain ${plain} | with multicall3 override → chainId ${r[0]}`);
}
TS
(cd client && npx tsx mc.ts 2>&1 | sed 's/^/    /')

if [ -n "${NEOX_ACCOUNT:-}" ]; then
  echo "== 5. Real T4 broadcast (owner '$NEOX_ACCOUNT', buyer '${NEOX_ACCOUNT_2:-neox-test-2}')"
  neox_ks "$NEOX_ACCOUNT" "${NEOX_PASSWORD_FILE:-}"; KO=("${KS[@]}")
  neox_ks "${NEOX_ACCOUNT_2:-neox-test-2}" "${NEOX_PASSWORD_FILE_2:-}"; KB=("${KS[@]}")
  OWN=$(cast wallet address "${KO[@]}"); BUY=$(cast wallet address "${KB[@]}")
  O0=$(cast balance "$OWN" --rpc-url $T4); U0=$(cast balance "$BUY" --rpc-url $T4)
  echo "    owner $OWN $(cast from-wei "$O0") GAS | buyer $BUY $(cast from-wei "$U0") GAS"
  export PRICE_WEI=1000000000000000 MAX_SUPPLY=100 BASE_URI=ipfs://example/
  # G66: no fee flags -> forge script estimates the tip from eth_feeHistory (0 on Neo X) -> 1 wei tip -> must be refused. review-ok: NEOX-FEES the refusal is what this step checks
  forge script script/Deploy.s.sol --rpc-url $T4 "${KO[@]}" --sender "$OWN" --broadcast >"$WORK/g66.log" 2>&1 &
  GP=$!; for _ in $(seq 1 120); do kill -0 $GP 2>/dev/null || break; sleep 1; done
  if kill -0 $GP 2>/dev/null; then kill $GP; fail "G66: forge script without fee flags still running after 120 s"; tail -5 "$WORK/g66.log" | sed 's/^/      /'
  else wait $GP; G66RC=$?
    grep -E "Estimated max priority fee|priority" "$WORK/g66.log" | head -2 | sed 's/^/    /'
    if [ $G66RC != 0 ] && grep -q "minGasTipCap" "$WORK/g66.log"; then pass "G66: forge script without fee flags refused by T4: $(grep -o 'policy minGasTipCap[^,]*' "$WORK/g66.log" | head -1)"
    else fail "G66: forge script without fee flags exit $G66RC (expected a minGasTipCap refusal)"; tail -8 "$WORK/g66.log" | sed 's/^/      /'; fi
  fi
  [ "$(cast balance "$OWN" --rpc-url $T4)" = "$O0" ] && pass "G66: nothing was spent by the refused attempt" || echo "    note: owner balance changed after the G66 attempt"
  # the refused broadcast leaves "unfinished operations" in broadcast/; --start-fresh archives them (--resume would resend the 1 wei tip)
  if forge script script/Deploy.s.sol --rpc-url $T4 "${KO[@]}" --sender "$OWN" --broadcast --start-fresh \
       --priority-gas-price 20gwei --with-gas-price 40gwei >"$WORK/t4deploy.log" 2>&1; then
    TNFT=$(python3 -c "import json;print(json.load(open('broadcast/Deploy.s.sol/12227332/run-latest.json'))['receipts'][0]['contractAddress'])")
    TDTX=$(python3 -c "import json;print(json.load(open('broadcast/Deploy.s.sol/12227332/run-latest.json'))['transactions'][0]['hash'])")
    pass "T4 deploy at $TNFT"
    echo "    deploy tx $TDTX block $(cast receipt "$TDTX" blockNumber --rpc-url $T4) gasUsed $(cast receipt "$TDTX" gasUsed --rpc-url $T4) tip $(cast tx "$TDTX" maxPriorityFeePerGas --rpc-url $T4) maxFee $(cast tx "$TDTX" maxFeePerGas --rpc-url $T4) effectiveGasPrice $(cast receipt "$TDTX" effectiveGasPrice --rpc-url $T4)"
    [ "$(cast call "$TNFT" 'owner()(address)' --rpc-url $T4)" = "$OWN" ] && pass "owner = deployer" || fail "owner"
    if cast send "$TNFT" 'mint(uint256)' 2 --value 2000000000000000 --rpc-url $T4 "${KB[@]}" "${FEES[@]}" >"$WORK/t4mint.log" 2>&1; then
      pass "buyer minted 2: $(grep -E '^transactionHash' "$WORK/t4mint.log" | awk '{print $2}') gasUsed $(grep -E '^gasUsed' "$WORK/t4mint.log" | awk '{print $2}')"
    else fail "buyer mint"; tail -5 "$WORK/t4mint.log" | sed 's/^/    /'; fi
    (cd client && npx tsx nft.ts "$T4" "$TNFT" >"$WORK/t4client.log" 2>&1); sed 's/^/    /' "$WORK/t4client.log"
    grep -q "owner $BUY" "$WORK/t4client.log" && pass "viem reads on T4 (multicall ownerOf = buyer)" || fail "viem reads on T4"
    if cast call "$TNFT" 'withdraw(address)' "$BUY" --from "$BUY" --rpc-url $T4 >"$WORK/t4w1.log" 2>&1; then fail "non-owner withdraw should revert"
    else pass "non-owner withdraw reverts in simulation ($(grep -o 'OwnableUnauthorizedAccount\|custom error [^,]*\|0x118cdaa7' "$WORK/t4w1.log" | head -1))"; fi
    if cast send "$TNFT" 'withdraw(address)' "$OWN" --rpc-url $T4 "${KO[@]}" "${FEES[@]}" >"$WORK/t4w2.log" 2>&1 && [ "$(cast balance "$TNFT" --rpc-url $T4)" = 0 ]; then
      pass "owner withdraw: $(grep -E '^transactionHash' "$WORK/t4w2.log" | awk '{print $2}') gasUsed $(grep -E '^gasUsed' "$WORK/t4w2.log" | awk '{print $2}'), contract balance 0"
    else fail "owner withdraw"; tail -5 "$WORK/t4w2.log" | sed 's/^/    /'; fi
  else fail "T4 deploy"; tail -10 "$WORK/t4deploy.log" | sed 's/^/    /'; fi
  O1=$(cast balance "$OWN" --rpc-url $T4); U1=$(cast balance "$BUY" --rpc-url $T4)
  echo "    owner net $(python3 -c "print(($O1-$O0)/1e18)") GAS | buyer net $(python3 -c "print(($U1-$U0)/1e18)") GAS (incl. 0.002 GAS paid to the contract and withdrawn to the owner)"
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL RUN STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
