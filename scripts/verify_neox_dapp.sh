#!/usr/bin/env bash
# Neo X dApp template (templates/neox-dapp-guestbook), end to end without a browser extension:
#   0 tools → 1 forge build + test → 2 npm deps, viem bundle (web/vendor/viem.js), helper unit tests →
#   3 Anvil (chain 31337): deploy with forge create, 3 entries via cast → 4 headless Chromium (Playwright)
#   drives web/ through a stand-in EIP-1193 wallet (EIP-6963): RPC fallback, wrong-chain RPC, capped
#   eth_getLogs, wrong network → 4902 → add → switch, input checks, TipTooSmall decoded from the simulation,
#   cancel, a real sign with Neo X fees, chainChanged, a silent chain change, accountsChanged → owner withdraw
#   → 4b WalletConnect over the real relay with a scripted Reown WalletKit wallet (QR decodes to the URI,
#   pairing, cancel 4001, a real entry with Neo X fees, reload restore, wallet on chain 1 → 4902 → add →
#   switch → entry, both-side disconnects, rejected session; skipped without a project ID in
#   ~/.config/neo-dev-kb/walletconnect-project-id or $WALLETCONNECT_PROJECT_ID)
#   → 5 OPTIONAL real T4 deploy (NEOX_ACCOUNT=t4-account T4_DEPLOY=1): deploy + one entry from NEOX_ACCOUNT_2,
#   writes web/config.t4-demo.json → 6 T4 read + simulate e2e against the contract in web/config.t4-demo.json
#   (live T4, the stand-in wallet cancels every send: nothing is broadcast).
# Anvil signs for its own public dev accounts (no keys). T4 signing only with Foundry keystores and
# --password-file (scripts/neox_keystore.sh); the password files are never read.
# Usage: bash scripts/verify_neox_dapp.sh
#        NEOX_ACCOUNT=t4-account T4_DEPLOY=1 bash scripts/verify_neox_dapp.sh   (adds step 5, ~0.03 T4 GAS)
#        SKIP_T4=1 bash scripts/verify_neox_dapp.sh                            (no network after npm)
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$REPO/templates/neox-dapp-guestbook"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neox-dapp.XXXXXX")"
T4=https://neoxt4seed1.ngd.network
PORT=${ANVIL_PORT:-8551}; RPC=http://127.0.0.1:$PORT
DEV0=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266   # Anvil dev accounts (public, unlocked): owner
DEV1=0x70997970C51812dc3A010C7d01b50e0d17dc79C8   # earlier signer
DEV2=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC   # the page's user
FEES=(--priority-gas-price 20gwei --gas-price 40gwei)   # G7, G59
MIN_TIP=1000000000000000                                  # 0.001 GAS
FAILED=0; APID=""
. "$REPO/scripts/neox_keystore.sh"
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
stop_anvil() { stop_pids "$APID"; APID=""; }
trap stop_anvil EXIT

echo "== 0. Tools"
for t in forge anvil cast node npm; do command -v $t >/dev/null || { echo "  ❌ $t missing"; exit 1; }; done
if cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then echo "  ❌ port $PORT in use (set ANVIL_PORT)"; exit 1; fi
pass "$(forge --version | head -1) | node $(node --version) | npm $(npm --version)"

echo "== 1. Contract: forge build + test"
cp -R "$TPL" "$WORK/t"; rm -rf "$WORK/t/test/node_modules" "$WORK/t/web/vendor" "$WORK/t/web/walletconnect.local.json" "$WORK/t/contract/out" "$WORK/t/contract/cache"
cd "$WORK/t/contract" || exit 1
forge build >"$WORK/build.log" 2>&1 && pass "forge build" || { fail "forge build"; tail -15 "$WORK/build.log"; exit 1; }
python3 -c "import json;m=json.load(open('out/Guestbook.sol/Guestbook.json'))['metadata'];print('    evmVersion:',m['settings']['evmVersion'],'| solc',m['compiler']['version'])"
forge test >"$WORK/test.log" 2>&1 && pass "forge test: $(grep -Eo 'Suite result: ok\. [0-9]+ passed' "$WORK/test.log")" || { fail "forge test"; grep -E '\[FAIL' "$WORK/test.log"; }

echo "== 2. Page: npm deps, viem bundle, helper tests"
cd "$WORK/t/test" || exit 1
( npm install --no-audit --no-fund && npm run vendor && npx playwright install chromium-headless-shell ) >"$WORK/npm.log" 2>&1 \
  && pass "npm deps (viem $(node -p "require('viem/package.json').version"), esbuild $(node -p "require('esbuild/package.json').version"), playwright $(node -p "require('playwright/package.json').version")); vendor/viem.js $(wc -c <../web/vendor/viem.js | tr -d ' ') bytes" \
  || { fail "npm"; tail -10 "$WORK/npm.log"; exit 1; }
node --test neox.test.mjs >"$WORK/unit.log" 2>&1
U="$(grep -E '^ℹ (pass|fail) ' "$WORK/unit.log" | tr '\n' ' ')"
grep -q '^ℹ fail 0' "$WORK/unit.log" && pass "helpers: $U" || { fail "helpers: $U"; grep -B2 -A10 '✖' "$WORK/unit.log" | head -30; }

echo "== 3. Anvil + deploy + 3 entries (10 empty blocks before each)"
anvil --port "$PORT" --hardfork osaka >"$WORK/anvil.log" 2>&1 &
APID=$!
for _ in $(seq 1 30); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.5; done
cd "$WORK/t/contract" || exit 1
forge create src/Guestbook.sol:Guestbook --rpc-url "$RPC" --unlocked --from $DEV0 --broadcast "${FEES[@]}" \
  --constructor-args $MIN_TIP >"$WORK/deploy.log" 2>&1
ADDR=$(grep -Eo 'Deployed to: 0x[0-9a-fA-F]{40}' "$WORK/deploy.log" | awk '{print $3}')
DTX=$(grep -Eo 'Transaction hash: 0x[0-9a-f]{64}' "$WORK/deploy.log" | awk '{print $3}')
[ -n "$ADDR" ] && pass "deploy → $ADDR (gasUsed $(cast receipt "$DTX" gasUsed --rpc-url "$RPC"))" || { fail "deploy"; tail -8 "$WORK/deploy.log"; exit 1; }
DBLOCK=$(cast receipt "$DTX" blockNumber --rpc-url "$RPC")
for m in first second third; do
  cast rpc anvil_mine 10 --rpc-url "$RPC" >/dev/null   # spread the entries over blocks (capped getLogs check)
  cast send "$ADDR" 'sign(string)' "$m" --value $MIN_TIP --rpc-url "$RPC" --unlocked --from $DEV1 "${FEES[@]}" >"$WORK/sign-$m.log" 2>&1 || fail "cast sign $m"
done
G=$(grep -E '^gasUsed' "$WORK/sign-first.log" | awk '{print $2}')
[ "$(cast call "$ADDR" 'count()(uint256)' --rpc-url "$RPC")" = 3 ] && pass "3 entries via cast (first sign gasUsed $G)" || fail "count"

echo "== 4. Page in headless Chromium with a stand-in EIP-1193 wallet (Anvil)"
cd "$WORK/t/test" || exit 1
node e2e.mjs local "$RPC" "$ADDR" "$DBLOCK" $DEV2 $DEV0 >"$WORK/e2e-local.log" 2>&1
cat "$WORK/e2e-local.log"
grep -q 'E2E: ALL PASSED' "$WORK/e2e-local.log" || FAILED=1

echo "== 4b. WalletConnect: page + scripted wallet (Reown WalletKit) over the real relay (Anvil)"
node -e "for (const p of ['@walletconnect/ethereum-provider','@reown/walletkit','@walletconnect/core']) console.log('    ' + p + ' ' + JSON.parse(require('fs').readFileSync('node_modules/' + p + '/package.json','utf8')).version)"
echo "    vendor/walletconnect.js $(wc -c <../web/vendor/walletconnect.js | tr -d ' ') bytes"
E2E_OUT="$WORK" node e2e-wc.mjs "$RPC" "$ADDR" "$DBLOCK" $DEV2 >"$WORK/e2e-wc.log" 2>&1
grep -E '^\s+(✅|❌|⏭|tx|WalletConnect logged)|^E2E-WC' "$WORK/e2e-wc.log"
grep -qE 'E2E-WC: (ALL PASSED|SKIPPED)' "$WORK/e2e-wc.log" || { FAILED=1; tail -20 "$WORK/e2e-wc.log"; }
stop_anvil

CFG_T4="$TPL/web/config.t4-demo.json"
if [ -n "${NEOX_ACCOUNT:-}" ] && [ "${T4_DEPLOY:-0}" = 1 ]; then
  echo "== 5. T4 deploy (keystore $NEOX_ACCOUNT) + one entry from ${NEOX_ACCOUNT_2:-neox-test-2}"
  [ "$(cast chain-id --rpc-url "$T4")" = 12227332 ] || { fail "T4 chain id"; exit 1; }
  neox_ks "$NEOX_ACCOUNT" "${NEOX_PASSWORD_FILE:-}"; KS1=("${KS[@]}")
  neox_ks "${NEOX_ACCOUNT_2:-neox-test-2}"; KS2=("${KS[@]}")
  cd "$WORK/t/contract" || exit 1
  forge create src/Guestbook.sol:Guestbook --rpc-url "$T4" "${KS1[@]}" --broadcast "${FEES[@]}" \
    --constructor-args $MIN_TIP >"$WORK/t4-deploy.log" 2>&1
  TADDR=$(grep -Eo 'Deployed to: 0x[0-9a-fA-F]{40}' "$WORK/t4-deploy.log" | awk '{print $3}')
  TTX=$(grep -Eo 'Transaction hash: 0x[0-9a-f]{64}' "$WORK/t4-deploy.log" | awk '{print $3}')
  if [ -n "$TADDR" ]; then
    TBLOCK=$(cast receipt "$TTX" blockNumber --rpc-url "$T4")
    pass "T4 deploy → $TADDR, tx $TTX, block $TBLOCK, gasUsed $(cast receipt "$TTX" gasUsed --rpc-url "$T4") @ $(cast receipt "$TTX" effectiveGasPrice --rpc-url "$T4") wei"
    cast send "$TADDR" 'sign(string)' "Hello from the neo-dev-kb dApp template 👋" --value $MIN_TIP --rpc-url "$T4" "${KS2[@]}" "${FEES[@]}" >"$WORK/t4-sign.log" 2>&1
    STX=$(grep -E '^transactionHash' "$WORK/t4-sign.log" | awk '{print $2}')
    [ "$(grep -E '^status' "$WORK/t4-sign.log" | awk '{print $2}')" = 1 ] && pass "T4 entry #0 from ${NEOX_ACCOUNT_2:-neox-test-2}: tx $STX, gasUsed $(grep -E '^gasUsed' "$WORK/t4-sign.log" | awk '{print $2}')" || { fail "T4 sign"; tail -5 "$WORK/t4-sign.log"; }
    printf '{\n  "chainId": 12227332,\n  "contract": "%s",\n  "deployBlock": %s\n}\n' "$TADDR" "$TBLOCK" > "$CFG_T4"
    pass "wrote templates/neox-dapp-guestbook/web/config.t4-demo.json"
  else fail "T4 deploy"; tail -8 "$WORK/t4-deploy.log"; fi
fi

if [ "${SKIP_T4:-0}" != 1 ] && [ -f "$CFG_T4" ]; then
  echo "== 6. T4 read + simulate (live, nothing broadcast)"
  read -r TADDR TBLOCK < <(python3 -c "import json;c=json.load(open('$CFG_T4'));print(c['contract'],c['deployBlock'])")
  # The page's user on T4: any address with a little T4 GAS (for the simulation); only read, never signs.
  USER_T4=${NEOX_T4_USER:?set NEOX_T4_USER to a T4 address holding a little GAS (read only), or SKIP_T4=1}
  cd "$WORK/t/test" || exit 1
  node e2e.mjs t4 "$TADDR" "$TBLOCK" "$USER_T4" >"$WORK/e2e-t4.log" 2>&1
  cat "$WORK/e2e-t4.log"
  grep -q 'E2E: ALL PASSED' "$WORK/e2e-t4.log" || FAILED=1
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
