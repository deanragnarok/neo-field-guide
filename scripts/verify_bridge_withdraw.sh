#!/usr/bin/env bash
# Neo X -> N3 GAS withdrawal helper (templates/neox-bridge-withdraw-cli). Needs internet, no keys.
#   1. npm ci + typecheck
#   2. N3 address -> _to: CLI vs neo-go util convert (G71, G73)
#   3. Live T4, eth_call only (dummy sender + balance override): OK, rounding, InvalidAmount (G44),
#      AmountBelowMinAmount, AmountExceedsMaxAmount, MaxFeeExceeded, contract recipient warning (G43), relay check
#      (N3 nativeWithdrawalNonce vs Neo X withdrawal nonce: nothing waiting, or a warning with the gap)
#   4. MainNet guard: --send on MainNet without --allow-mainnet is refused before anything is sent
#   5. Anvil fork of T4: real withdrawNative from an unlocked Anvil dev account; NativeWithdrawal
#      event to/amount, bridge withdrawal nonce +1, withdrawalHash == keccak(nonce, to, amount)
#   6. OPTIONAL real T4 -> N3 TestNet withdrawal, only if NEOX_ACCOUNT is set (Foundry keystore with T4 GAS;
#      cast signs with --password-file ~/.foundry/password-files/<name>, never read here): withdraw.ts --keystore --send,
#      then poll GAS.balanceOf of the N3 recipient on a C# TestNet seed until it grows by exactly the amount (G73 N3 side).
#      Recipient: BRIDGE_N3_TO (required: your own N3 TestNet address).
#      Amount: BRIDGE_AMOUNT (default 0.1 = the T4 minimum). Spends amount + 0.01 bridge fee + ~0.004 gas.
# Usage: bash scripts/verify_bridge_withdraw.sh      (~1 min after npm downloads)
#        NEOX_ACCOUNT=t4-account bash scripts/verify_bridge_withdraw.sh   (+ step 6, waits up to 15 min for the relay)
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neox-bridge-withdraw.XXXXXX")"
T4=https://testnet.rpc.banelabs.org/
MAINNET=https://mainnet-1.rpc.banelabs.org
PORT=${PORT:-8549}; RPC=http://127.0.0.1:$PORT
BRIDGE=0x1212000000000000000000000000000000000004
DEV=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266      # Anvil dev account 0 (public, unlocked)
N3=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn              # NeoGo's public privnet test account (G71 example)
TO=0xb248508f4ef7088e10c48f14d04be3272ca29eee        # its script hash, display order
GAS_N3=0xd2a4cff31913016155e38e474a2c06d08be276cf    # N3 GAS contract: a contract recipient
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
cleanup() { stop_pids "${ANVIL_PID:-}"; }
trap cleanup EXIT
NB_SIG='nativeBridge()(bool,(uint256,bytes32),(uint256,bytes32),(uint256,uint256,uint256,uint256,uint256))'

echo "== 1. Install + typecheck"
for t in node npm anvil cast; do command -v $t >/dev/null || { echo "  ❌ $t missing"; exit 1; }; done
cp -R "$REPO/templates/neox-bridge-withdraw-cli" "$WORK/cli" && cd "$WORK/cli" || exit 1
npm ci --no-audit --no-fund >"$WORK/npm.log" 2>&1 && pass "npm ci (viem $(node -p 'require("./node_modules/viem/package.json").version'), neon-core $(node -p 'require("./node_modules/@cityofzion/neon-core/package.json").version'))" || { fail "npm ci"; tail -5 "$WORK/npm.log"; exit 1; }
npx tsc -p . >"$WORK/tsc.log" 2>&1 && pass "tsc typecheck" || { fail "typecheck"; head -5 "$WORK/tsc.log"; }
W() { npx tsx withdraw.ts "$@" 2>&1; }   # capture, then grep: grep -q on a pipe trips pipefail (SIGPIPE)

echo "== 2. Address conversion"
OUT=$(W --to $N3 --amount 0.1 --n3-rpc http://127.0.0.1:1)
grep -q "_to              $TO " <<<"$OUT" && pass "_to = $TO (display order)" || fail "_to wrong: $(grep '_to' <<<"$OUT")"
if command -v neo-go >/dev/null; then
  LE=$(neo-go util convert $N3 2>/dev/null | awk '/LE ScriptHash/{print $NF; exit}')
  [ "0x$LE" = "$TO" ] && pass "matches neo-go util convert 'LE ScriptHash' (G71: NeoGo calls display order LE)" || fail "neo-go LE=$LE"
fi
grep -q 'not a valid N3 address' <<<"$(W --to ${N3%?}x --amount 0.1)" && pass "bad checksum address rejected" || fail "bad address accepted"

echo "== 3. Live T4 simulation (eth_call, no account)"
OUT=$(W --to $N3 --amount 0.123456789123)
grep -q 'rounded down to 8 decimals' <<<"$OUT" && grep -q 'simulate         OK' <<<"$OUT" && pass "0.123456789123 → 0.12345678 GAS, simulate OK" || { fail "rounding/simulate"; tail -3 <<<"$OUT"; }
grep 'bridge config' <<<"$OUT" | sed 's/^/    /'
expect() { local want="$1"; shift; local o; o=$(W --to $N3 "$@"); if grep -q "simulate reverted: $want" <<<"$o"; then pass "$* → $(grep -o "simulate reverted: .*" <<<"$o" | cut -d" " -f3-)"; else fail "$* (expected $want)"; tail -2 <<<"$o"; fi; }
expect 'InvalidAmount' --amount 0.123456789123 --no-round
expect 'AmountBelowMinAmount' --amount 0.05
expect 'AmountExceedsMaxAmount' --amount 200000
expect 'MaxFeeExceeded' --amount 0.2 --max-fee 0.005
GASADDR=$(cd "$WORK/cli" && node --input-type=module -e "import {wallet} from '@cityofzion/neon-core'; console.log(wallet.getAddressFromScriptHash('${GAS_N3#0x}'))")
grep -q 'recipient is a CONTRACT (GasToken)' <<<"$(W --to "$GASADDR" --amount 0.2)" && pass "contract recipient ($GASADDR = GAS) → claimable warning (G43)" || fail "no contract warning for $GASADDR"
RELAY=$(W --to "$N3" --amount 0.2 | grep -E '^(relay  |WARNING  +relay is)')
[ -n "$RELAY" ] && pass "relay check: ${RELAY#relay            }" || fail "no relay line (N3 nativeWithdrawalNonce vs Neo X withdrawal nonce)"

echo "== 4. MainNet guard"
OUT=$(W --to $N3 --amount 0.2 --rpc $MAINNET --from $DEV --send)
grep -q 'refusing to send on MainNet' <<<"$OUT" && pass "--send on MainNet refused without --allow-mainnet" || { fail "MainNet guard"; tail -2 <<<"$OUT"; }
grep 'bridge config' <<<"$OUT" | sed 's/^/    MainNet /'

echo "== 4b. No contract at the bridge address (plain Anvil chain, nothing deployed): refused before sending"
anvil --port "$PORT" --hardfork osaka >"$WORK/anvil-empty.log" 2>&1 & EMPTY_PID=$!
for i in $(seq 1 30); do cast chain-id --rpc-url "http://127.0.0.1:$PORT" >/dev/null 2>&1 && break; sleep 1; done
OUT="$(W --to NUqaB3PxoYYpJ6nnMyph6dmMVCJQBYiKoJ --amount 1 --rpc "http://127.0.0.1:$PORT" --n3-rpc http://127.0.0.1:9 --from $DEV --send)"
stop_pids $EMPTY_PID
grep -q "no contract at 0x1212000000000000000000000000000000000004" <<<"$OUT" && ! grep -q "^sent" <<<"$OUT" \
  && pass "no code at the bridge address → refused before anything is sent (getCode)" || { fail "getCode guard"; tail -3 <<<"$OUT"; }

echo "== 5. Anvil fork of T4: send"
anvil --port "$PORT" --fork-url "$T4" --hardfork osaka >"$WORK/anvil.log" 2>&1 &
ANVIL_PID=$!
for _ in $(seq 1 30); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
N0=$(cast call $BRIDGE "$NB_SIG" --rpc-url "$RPC" | sed -n 3p | sed -E 's/^\(([0-9]+),.*/\1/')
B0=$(cast balance $DEV --rpc-url "$RPC")
OUT=$(W --to $N3 --amount 0.5 --rpc "$RPC" --from $DEV --send); RC=$?
grep -E '^(sent|NativeWithdrawal)' <<<"$OUT" | sed 's/^/    /'
[ $RC = 0 ] && grep -q "NativeWithdrawal nonce $((N0+1)) " <<<"$OUT" && pass "withdrawNative sent; event nonce $((N0+1)), to + amount checked by the CLI" || { fail "send (rc $RC)"; tail -3 <<<"$OUT"; }
N1=$(cast call $BRIDGE "$NB_SIG" --rpc-url "$RPC" | sed -n 3p | sed -E 's/^\(([0-9]+),.*/\1/')
[ "$N1" = "$((N0+1))" ] && pass "bridge withdrawal nonce $N0 → $N1" || fail "nonce $N0 → $N1"
B1=$(cast balance $DEV --rpc-url "$RPC")
echo "    sender paid $(python3 -c "print(($B0-$B1)/1e18)") GAS (0.5 + 0.01 bridge fee + tx gas)"
TX=$(grep -oE '^sent +0x[0-9a-f]{64}' <<<"$OUT" | awk '{print $2}')
if [ -n "$TX" ]; then
  DATA=$(cast receipt "$TX" --rpc-url "$RPC" --json | python3 -c "import sys,json;print([l for l in json.load(sys.stdin)['logs'] if l['address'].lower()=='$BRIDGE'][0]['data'])")
  WH=0x${DATA:130:64}
  CALC=$(cast keccak "$(cast concat-hex "$(cast to-uint256 $N1)" $TO "$(cast to-uint256 50000000)")")
  [ "$WH" = "$CALC" ] && pass "withdrawalHash = keccak256(nonce ‖ _to ‖ 50000000 datoshi), _to bytes as written (§4a, EVM side)" || fail "withdrawalHash $WH ≠ $CALC"
fi

if [ -n "${NEOX_ACCOUNT:-}" ]; then
  echo "== 6. Real T4 -> N3 TestNet withdrawal (keystore '$NEOX_ACCOUNT')"
  N3TO=${BRIDGE_N3_TO:?set BRIDGE_N3_TO to your own N3 TestNet address}; AMT=${BRIDGE_AMOUNT:-0.1}
  N3SEED=${N3_SEED:-http://seed1t5.neo.org:20332}
  N3HASH=0x$(cd "$WORK/cli" && node --input-type=module -e "import {wallet} from '@cityofzion/neon-core'; console.log(wallet.getScriptHashFromAddress('$N3TO'))")
  n3bal() { curl -s -m 15 -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"invokefunction\",\"params\":[\"$GAS_N3\",\"balanceOf\",[{\"type\":\"Hash160\",\"value\":\"$N3HASH\"}]]}" "$N3SEED" | python3 -c "import sys,json;print(json.load(sys.stdin)['result']['stack'][0]['value'])"; }
  NB0=$(n3bal); H0=$(curl -s -m 15 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}' "$N3SEED" | python3 -c "import sys,json;print(json.load(sys.stdin)['result'])")
  echo "    N3 TestNet $N3TO ($N3HASH) GAS before: $NB0 datoshi at height $H0 ($N3SEED)"
  OUT=$(W --to "$N3TO" --amount "$AMT" --keystore "$NEOX_ACCOUNT" --send); RC=$?
  sed 's/^/    /' <<<"$OUT"
  TX=$(grep -oE '^sent +0x[0-9a-f]{64}' <<<"$OUT" | awk '{print $2}')
  WANT=$(grep -oE '^N3 receives +[0-9]+' <<<"$OUT" | awk '{print $3}')
  if [ $RC = 0 ] && [ -n "$TX" ] && grep -q "status success" <<<"$OUT"; then
    pass "withdrawNative on T4: $TX"
    T0=$(date +%s); NB1=$NB0
    while [ $(( $(date +%s) - T0 )) -lt 900 ]; do
      sleep 15; NB1=$(n3bal 2>/dev/null || echo "$NB1")
      [ "$NB1" != "$NB0" ] && break
    done
    DT=$(( $(date +%s) - T0 ))
    if [ "$((NB1 - NB0))" = "$WANT" ]; then pass "N3 TestNet balance +$WANT datoshi after ~${DT} s (GAS arrived at the display-order _to: G73 N3 side confirmed)"
    elif [ "$NB1" = "$NB0" ]; then fail "no GAS on N3 after ${DT} s (relay slow or failed; check NeoXBridge 0x2ba94444d43c9a084a5660982a9f95f43f07422e on N3 TestNet)"
    else fail "N3 balance changed by $((NB1 - NB0)), expected $WANT"; fi
    echo "    N3 GAS after: $NB1 datoshi"
  else fail "T4 withdrawal send (rc $RC)"; fi
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL CHECKS PASSED"; else echo "RESULT: SOME CHECKS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
