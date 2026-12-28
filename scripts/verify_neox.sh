#!/usr/bin/env bash
# Neo X check with Foundry:
#   1. forge build + forge test on templates/neox-foundry-erc20 (offline)
#   1b. local Anvil deploy + transfer (no keys, anvil dev account via --unlocked)
#   2. read-only cast checks against Neo X TestNet T4 (chain id, fees, code at key addresses)
#   3. OPTIONAL deploy to T4 + a transfer, only if NEOX_ACCOUNT is set to a Foundry keystore
#      account name holding T4 GAS (create with: cast wallet import <name> --interactive)
#      Password: NEOX_PASSWORD_FILE, else ~/.foundry/password-files/<account> if it exists, else Foundry prompts.
#      The file is only passed to forge/cast with --password-file; this script never reads it.
# Usage: bash scripts/verify_neox.sh                       # steps 1, 1b, 2
#        NEOX_ACCOUNT=t4-account bash scripts/verify_neox.sh  # steps 1-3
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neox-verify.XXXXXX")"
T4=https://neoxt4seed1.ngd.network
FAILED=0
. "$REPO/scripts/neox_keystore.sh"
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }

echo "== 0. Foundry"
if ! command -v forge >/dev/null; then
  echo "  ❌ Foundry not installed. Install: curl -L https://foundry.paradigm.xyz | bash && foundryup"; exit 1
fi
forge --version | head -1 | sed 's/^/  /'

echo "== 1. Build + test (offline)"
cp -R "$REPO/templates/neox-foundry-erc20" "$WORK/t" && cd "$WORK/t" || exit 1
if forge build >"$WORK/build.log" 2>&1; then pass "forge build"; else fail "forge build"; tail -15 "$WORK/build.log"; fi
python3 -c "import json;m=json.load(open('out/MyToken.sol/MyToken.json'))['metadata'];print('    evmVersion:',m['settings']['evmVersion'],'| solc',m['compiler']['version'])" 2>/dev/null
if forge test -vv >"$WORK/test.log" 2>&1; then pass "forge test"; else fail "forge test"; fi
grep -E "\[(PASS|FAIL)|Suite result|passed|failed" "$WORK/test.log" | head -15 | sed 's/^/    /'

echo "== 1b. Local Anvil deploy + read + transfer (no keys: anvil dev account via --unlocked)"
LPORT=${ANVIL_PORT:-8546}; LRPC=http://127.0.0.1:$LPORT
LFROM=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
anvil --port "$LPORT" --hardfork osaka --block-base-fee-per-gas 20000000000 >"$WORK/anvil.log" 2>&1 &
APID=$!; trap 'stop_pids $APID' EXIT
for _ in $(seq 1 40); do cast chain-id --rpc-url "$LRPC" >/dev/null 2>&1 && break; sleep 0.5; done
if forge create src/MyToken.sol:MyToken --rpc-url "$LRPC" --unlocked --from $LFROM --broadcast \
     --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000000000 >"$WORK/local.log" 2>&1; then
  LTOKEN=$(grep -i "Deployed to:" "$WORK/local.log" | awk '{print $NF}')
  LTX=$(grep -i "Transaction hash" "$WORK/local.log" | awk '{print $NF}')
  pass "local deploy at $LTOKEN (gasUsed $(cast receipt "$LTX" gasUsed --rpc-url "$LRPC"))"
  echo "    symbol: $(cast call "$LTOKEN" 'symbol()(string)' --rpc-url "$LRPC")  totalSupply: $(cast call "$LTOKEN" 'totalSupply()(uint256)' --rpc-url "$LRPC")"
  if cast send "$LTOKEN" 'transfer(address,uint256)' 0x000000000000000000000000000000000000dEaD 1000000000000000000 \
       --rpc-url "$LRPC" --unlocked --from $LFROM --priority-gas-price 20gwei --gas-price 40gwei >"$WORK/lsend.log" 2>&1 \
     && [ "$(cast call "$LTOKEN" 'balanceOf(address)(uint256)' 0x000000000000000000000000000000000000dEaD --rpc-url "$LRPC" | awk '{print $1}')" = 1000000000000000000 ]; then
    pass "local transfer (gasUsed $(grep -E '^gasUsed' "$WORK/lsend.log" | awk '{print $2}'))"
  else fail "local transfer"; tail -5 "$WORK/lsend.log" | sed 's/^/    /'; fi
else fail "local deploy"; tail -8 "$WORK/local.log" | sed 's/^/    /'; fi
stop_pids $APID; trap - EXIT

echo "== 2. Read-only T4 checks"
echo "    chain-id:  $(cast chain-id --rpc-url $T4 2>&1)   (expect 12227332)"
echo "    gas-price: $(cast gas-price --rpc-url $T4 2>&1) wei (expect 40000000000)"
echo "    base-fee:  $(cast base-fee --rpc-url $T4 2>&1) wei (expect 20000000000)"
for a in 0x82096F92248dF7afDdef72E545F06e5be0cf0F99 0xcA11bde05977b3631167028862bE2a173976CA11 0x402085c248EeA27D92E8b30b2C58ed07f9E20001; do
  c=$(cast code $a --rpc-url $T4 2>&1); echo "    code at $a: $(( (${#c} - 2) / 2 )) bytes"
done

if [ -n "${NEOX_ACCOUNT:-}" ]; then
  echo "== 3. Deploy to T4 with keystore account '$NEOX_ACCOUNT'"
  neox_ks "$NEOX_ACCOUNT" "${NEOX_PASSWORD_FILE:-}"
  [ ${#KS[@]} -gt 2 ] && echo "    signing with --password-file (unattended)" || echo "    no password file: Foundry will prompt"
  ADDR=$(cast wallet address "${KS[@]}" 2>/dev/null)
  BAL0=$(cast balance "$ADDR" --rpc-url $T4 2>&1)
  echo "    deployer $ADDR balance: $(cast from-wei "$BAL0" 2>&1) GAS"
  if forge create src/MyToken.sol:MyToken --rpc-url $T4 "${KS[@]}" --broadcast \
       --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000000000 >"$WORK/deploy.log" 2>&1; then
    TOKEN=$(grep -i "Deployed to:" "$WORK/deploy.log" | awk '{print $NF}')
    DTX=$(grep -i "Transaction hash" "$WORK/deploy.log" | awk '{print $NF}')
    pass "deployed at $TOKEN"
    echo "    deploy tx $DTX: block $(cast receipt "$DTX" blockNumber --rpc-url $T4) gasUsed $(cast receipt "$DTX" gasUsed --rpc-url $T4) effectiveGasPrice $(cast receipt "$DTX" effectiveGasPrice --rpc-url $T4)"
    echo "    symbol: $(cast call $TOKEN 'symbol()(string)' --rpc-url $T4)  totalSupply: $(cast call $TOKEN 'totalSupply()(uint256)' --rpc-url $T4)"
    if cast send $TOKEN 'transfer(address,uint256)' 0x000000000000000000000000000000000000dEaD 1000000000000000000 \
         --rpc-url $T4 "${KS[@]}" --priority-gas-price 20gwei --gas-price 40gwei >"$WORK/send.log" 2>&1 \
       && [ "$(cast call "$TOKEN" 'balanceOf(address)(uint256)' 0x000000000000000000000000000000000000dEaD --rpc-url $T4 | awk '{print $1}')" = 1000000000000000000 ]; then
      pass "transfer sent and balance checked"; grep -E "^(status|transactionHash|blockNumber|gasUsed|effectiveGasPrice)" "$WORK/send.log" | sed 's/^/    /'
    else fail "transfer"; tail -8 "$WORK/send.log" | sed 's/^/    /'; fi
    echo "    low-tip test (tip 1 gwei → expect a minGasTipCap refusal, G7):"
    if cast send $TOKEN 'transfer(address,uint256)' 0x000000000000000000000000000000000000dEaD 1 --rpc-url $T4 \
         "${KS[@]}" --priority-gas-price 1gwei --gas-price 21gwei >"$WORK/under.log" 2>&1; then
      fail "1 gwei tip was accepted (G7 wrong?)"; grep -E "^(status|transactionHash)" "$WORK/under.log" | sed 's/^/      /'
    elif grep -q "minGasTipCap" "$WORK/under.log"; then pass "1 gwei tip refused: $(grep -o 'error code.*' "$WORK/under.log" | head -1)"
    else fail "1 gwei tip failed for another reason"; tail -3 "$WORK/under.log" | sed 's/^/      /'; fi
    BAL1=$(cast balance "$ADDR" --rpc-url $T4 2>&1)
    echo "    total spent on T4: $(python3 -c "print(($BAL0-$BAL1)/1e18)") GAS"
  else fail "deploy"; tail -12 "$WORK/deploy.log" | sed 's/^/    /'; fi
else
  echo "== 3. Deploy skipped (set NEOX_ACCOUNT=<foundry keystore name> with T4 GAS to run it)"
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL RUN STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
echo "Paste this whole output back to Claude."
exit "$FAILED"
