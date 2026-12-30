#!/usr/bin/env bash
# "Last depositor wins" on Neo X (templates/neox-dapp-last-deposit), end to end without a browser extension:
#   1 forge build + test → 2 npm deps, viem bundle, helper tests → 3 Anvil whose clock runs 2,000 s behind: deploy, then
#   headless Chromium with a stand-in wallet: deadline by block time only (G37), a deposit mined too late, the same-second
#   gas estimate (G208), full blocks and the page's higher tip (G215), lost wallet answer, a winner that refuses GAS
#   → 4 OPTIONAL real T4 round (T4_DEPLOY=1): deploy with a 60 s period, two deposits, G208 estimates on a live node,
#   refused early payout, payout → 5 the page against that contract on T4 (T4_CONTRACT/T4_BLOCK, or the one from step 4;
#   the stand-in wallet cancels every send).
# Anvil signs for its own public dev accounts (no keys). T4 signing only with Foundry keystores and --password-file
# (scripts/neox_keystore.sh); the password files are never read.
# Usage: bash scripts/verify_neox_last_deposit.sh
#        T4_DEPLOY=1 NEOX_ACCOUNT=<keystore> NEOX_ACCOUNT_2=<keystore> bash scripts/verify_neox_last_deposit.sh   (~0.05 T4 GAS)
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$REPO/templates/neox-dapp-last-deposit"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neox-last-deposit.XXXXXX")"
T4=https://neoxt4seed1.ngd.network
PORT=${ANVIL_PORT:-8553}; RPC=http://127.0.0.1:$PORT
DEV0=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266          # Anvil dev account (public, unlocked)
FEES=(--priority-gas-price 20gwei --gas-price 40gwei)   # G7, G59
MIN=10000000000000000                                    # 0.01 GAS
FAILED=0; APID=""
. "$REPO/scripts/neox_keystore.sh"
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
trap 'stop_pids "$APID"' EXIT

echo "== 0. Tools"
for t in forge anvil cast node npm python3; do command -v $t >/dev/null || { echo "  ❌ $t missing"; exit 1; }; done
if cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then echo "  ❌ port $PORT in use (set ANVIL_PORT)"; exit 1; fi
pass "$(forge --version | head -1) | node $(node --version)"

echo "== 1. Contract"
mkdir "$WORK/t"
(cd "$TPL" && tar --exclude node_modules --exclude vendor --exclude out --exclude cache -cf - .) | tar -xf - -C "$WORK/t"
cd "$WORK/t/contract" || exit 1
forge build >"$WORK/build.log" 2>&1 && pass "forge build" || { fail "forge build"; tail -15 "$WORK/build.log"; exit 1; }
forge test >"$WORK/test.log" 2>&1 && pass "forge test: $(grep -Eo 'Suite result: ok\. [0-9]+ passed' "$WORK/test.log")" || { fail "forge test"; grep -E '\[FAIL' "$WORK/test.log"; }

echo "== 2. Page: npm deps, viem bundle, helper tests"
cd "$WORK/t/test" || exit 1
( npm install --no-audit --no-fund && npm run vendor && npx playwright install chromium-headless-shell ) >"$WORK/npm.log" 2>&1 \
  && pass "viem $(node -p "require('viem/package.json').version"), playwright $(node -p "require('playwright/package.json').version")" || { fail "npm"; tail -10 "$WORK/npm.log"; exit 1; }
node --test neox.test.mjs >"$WORK/unit.log" 2>&1 && pass "helpers: $(grep -E '^ℹ pass ' "$WORK/unit.log")" || { fail "helpers"; grep -A10 '✖' "$WORK/unit.log" | head -30; }

echo "== 3. Anvil + the page in headless Chromium"
anvil --port "$PORT" --hardfork osaka --gas-limit 60000000 --timestamp $(( $(date +%s) - 2000 )) >"$WORK/anvil.log" 2>&1 &
APID=$!
for _ in $(seq 1 30); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.5; done
kill -0 "$APID" 2>/dev/null || { fail "anvil didn't start"; exit 1; }
cd "$WORK/t/contract" || exit 1
forge create src/LastDeposit.sol:LastDeposit --rpc-url "$RPC" --unlocked --from $DEV0 --broadcast "${FEES[@]}" --constructor-args $MIN 600 >"$WORK/deploy.log" 2>&1
ADDR=$(awk '/Deployed to:/{print $3}' "$WORK/deploy.log"); DTX=$(awk '/Transaction hash:/{print $3}' "$WORK/deploy.log")
[ -n "$ADDR" ] && pass "deploy → $ADDR (gasUsed $(cast receipt "$DTX" gasUsed --rpc-url "$RPC"))" || { fail "deploy"; tail -8 "$WORK/deploy.log"; exit 1; }
cd "$WORK/t/test" || exit 1
node e2e.mjs local "$RPC" "$ADDR" 0 >"$WORK/e2e-local.log" 2>&1; cat "$WORK/e2e-local.log"
grep -q 'E2E: ALL PASSED' "$WORK/e2e-local.log" || FAILED=1
stop_pids "$APID"; APID=""

TADDR=${T4_CONTRACT:-}; TBLOCK=${T4_BLOCK:-}
if [ "${T4_DEPLOY:-0}" = 1 ]; then
  echo "== 4. A real round on T4 (60 s period)"
  : "${NEOX_ACCOUNT:?set NEOX_ACCOUNT}" "${NEOX_ACCOUNT_2:?set NEOX_ACCOUNT_2}"
  [ "$(cast chain-id --rpc-url "$T4")" = 12227332 ] || { fail "T4 chain id"; exit 1; }
  neox_ks "$NEOX_ACCOUNT"; KS1=("${KS[@]}"); neox_ks "$NEOX_ACCOUNT_2"; KS2=("${KS[@]}")
  A1=$(cast wallet address "${KS1[@]}"); A2=$(cast wallet address "${KS2[@]}")
  B1=$(cast balance "$A1" --rpc-url "$T4"); B2=$(cast balance "$A2" --rpc-url "$T4")
  cd "$WORK/t/contract" || exit 1
  forge create src/LastDeposit.sol:LastDeposit --rpc-url "$T4" "${KS1[@]}" --broadcast "${FEES[@]}" --constructor-args $MIN 60 >"$WORK/t4-deploy.log" 2>&1
  TADDR=$(awk '/Deployed to:/{print $3}' "$WORK/t4-deploy.log"); TTX=$(awk '/Transaction hash:/{print $3}' "$WORK/t4-deploy.log")
  [ -n "$TADDR" ] || { fail "T4 deploy"; tail -8 "$WORK/t4-deploy.log"; exit 1; }
  TBLOCK=$(cast receipt "$TTX" blockNumber --rpc-url "$T4")
  pass "T4 deploy → $TADDR, tx $TTX, block $TBLOCK, gasUsed $(cast receipt "$TTX" gasUsed --rpc-url "$T4")"
  t4send() { cast send "$TADDR" "$@" --rpc-url "$T4" "${FEES[@]}" --json 2>"$WORK/t4-err.log" | python3 -c "import json,sys;r=json.load(sys.stdin);print(r['transactionHash'],int(r['status'],16),int(r['gasUsed'],16),int(r['blockNumber'],16))"; }
  # the limit is ours, not the bare estimate (G208)
  read -r H ST G BN < <(t4send 'deposit(uint256)' 1 --value $MIN --gas-limit 120000 "${KS1[@]}"); [ "${ST:-0}" = 1 ] && pass "deposit 1: tx $H, gas $G" || fail "deposit 1: $(cat "$WORK/t4-err.log")"
  # G208 on a live Neo X node: the leader's next deposit, priced for the same second and for 5 s later
  python3 - "$T4" "$TADDR" "$A1" "$BN" <<'PY' && pass "G208 on a live node" || fail "G208 on a live node"
import json,sys,urllib.request
u,c,a,bn=sys.argv[1:]
def rpc(m,p):
    r=json.load(urllib.request.urlopen(urllib.request.Request(u,json.dumps({"jsonrpc":"2.0","id":1,"method":m,"params":p}).encode(),{"content-type":"application/json","user-agent":"curl/8"}),timeout=20))
    if "error" in r: raise SystemExit(f"    {m}: {r['error']}")
    return r["result"]
t=int(rpc("eth_getBlockByNumber",[hex(int(bn)),False])["timestamp"],16)
tx={"from":a,"to":c,"value":hex(10**16),"data":"0xb6b55f25"+f"{1:064x}"}
g=[int(rpc("eth_estimateGas",[tx,"latest",None,{"time":hex(t+d)}]),16) for d in (0,5)]
print(f"    eth_estimateGas with a block time override: same second {g[0]}, 5 s later {g[1]}, difference {g[1]-g[0]}")
sys.exit(0 if g[1]-g[0]>=2500 else 1)
PY
  read -r H ST G BN < <(t4send 'deposit(uint256)' 1 --value $MIN --gas-limit 120000 "${KS2[@]}"); [ "${ST:-0}" = 1 ] && pass "deposit 2: tx $H, gas $G" || fail "deposit 2: $(cat "$WORK/t4-err.log")"
  cast call "$TADDR" 'settle()' --rpc-url "$T4" >"$WORK/t4-early.log" 2>&1 && fail "early payout accepted" || pass "payout before the deadline refused: $(grep -Eo 'NotOver[^,]*|0x[0-9a-f]{8}' "$WORK/t4-early.log" | head -1)"
  D=$(cast call "$TADDR" 'deadline()(uint64)' --rpc-url "$T4" | awk '{print $1}'); W0=$(date +%s)
  until [ "$(cast block latest -f timestamp --rpc-url "$T4")" -ge "$D" ] 2>/dev/null; do sleep 2; [ $(( $(date +%s) - W0 )) -gt 400 ] && { fail "no block past the deadline in 400 s"; exit 1; }; done
  pass "first block stamped at or past the deadline seen $(( $(date +%s) - D )) s after it by this machine's clock"
  read -r H ST G BN < <(t4send 'settle()' --gas-limit 250000 "${KS1[@]}")
  [ "${ST:-0}" = 1 ] && [ "$(cast balance "$TADDR" --rpc-url "$T4")" = 0 ] && [ "$(cast call "$TADDR" 'round()(uint256)' --rpc-url "$T4")" = 2 ] \
    && pass "account 1 pays the pot to account 2: tx $H, gas $G; contract empty, round 2" || fail "settle: $(cat "$WORK/t4-err.log")"
  python3 -c "print('    spent on fees by both accounts together: %.6f T4 GAS' % (($B1+$B2-$(cast balance "$A1" --rpc-url "$T4")-$(cast balance "$A2" --rpc-url "$T4"))/1e18))"
fi
if [ -n "$TADDR" ]; then
  echo "== 5. The page on live T4 (nothing broadcast)"
  cd "$WORK/t/test" || exit 1
  # The page's user: only its public address is used, for the simulation. It needs a little T4 GAS.
  node e2e.mjs t4 "$TADDR" "$TBLOCK" "${NEOX_T4_USER:-0x568a054cdbea3de3a676fd968f0546faf385eff6}" >"$WORK/e2e-t4.log" 2>&1; cat "$WORK/e2e-t4.log"
  grep -q 'E2E: ALL PASSED' "$WORK/e2e-t4.log" || FAILED=1
fi

echo
[ "$FAILED" = 0 ] && echo "RESULT: ALL STEPS PASSED" || echo "RESULT: SOME STEPS FAILED"
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
