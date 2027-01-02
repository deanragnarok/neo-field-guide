#!/usr/bin/env bash
# templates/n3-recurring-payment end to end: offline tests → NeoGo privnet with live fees → e2e.py, which pays with the
# real neo-go and kills or misleads the payer at the worst moments; every case checks what the recipient got.
# Local chain only, NeoGo's published test wallet only.
# Needs: Python 3.9+, neo-go CLI + module source, .NET 11 SDK (one probe contract), free ports $NEOGO_RPC_PORT (default
# 30363; P2P = port − 10000) and $PROM_PORT (20941, metrics). Usage: bash scripts/verify_recurring_payment.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"
REPO="$(cd "$(dirname "$0")/.." && pwd)"; TPL="$REPO/templates/n3-recurring-payment"
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/recurring-payment.XXXXXX")}"; mkdir -p "$WORK"
export PATH="$PATH:$HOME/go/bin" DOTNET_CLI_TELEMETRY_OPTOUT=1 PYTHONDONTWRITEBYTECODE=1 TMPDIR="$WORK"
PORT="${NEOGO_RPC_PORT:-30363}"; P2P=$((PORT - 10000)); R=http://127.0.0.1:$PORT
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # NeoGo's public test account: the payer
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
halt() { grep -Eq 'VMState:[[:space:]]+HALT' "$1"; }
trap 'stop_pids "$NODE_PID"' EXIT
cd "$WORK" || exit 1

echo "== 0. Tools"
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { fail "neo-go module source not in GOMODCACHE"; exit 1; }
curl -s -m 1 "$R" >/dev/null 2>&1 && { fail "port $PORT in use (set NEOGO_RPC_PORT)"; exit 1; }
pass "$(python3 --version) | $(neo-go --version | grep -i '^version') | work $WORK"

echo "== 1. Offline tests"
python3 "$TPL/test/test_pay.py" >"$WORK/unit.log" 2>&1 && pass "$(grep -E '^Ran' "$WORK/unit.log")" || { fail "tests"; tail -20 "$WORK/unit.log"; }

echo "== 2. NeoGo privnet"   # without MaxTimePerBlock: a block every second, also when nothing is sent (G152)
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
sed -e '/MaxTimePerBlock:/d' -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e "s#- \":30333\"#- \"127.0.0.1:$PORT\"#" -e "s#- \":20333\"#- \"127.0.0.1:$P2P\"#" -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20941}\"#" \
    "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg.yml"
neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 & NODE_PID=$!
for _ in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "node up on :$PORT" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
W=(--wallet-config "$WORK/wc.yml" --force --await)
neo-go wallet nep17 transfer -r "$R" "${W[@]}" --from "$COM" --to "$OWN" --token GAS --amount 1000 >"$WORK/fund.log" 2>&1
halt "$WORK/fund.log" || { fail "fund"; tail -5 "$WORK/fund.log"; exit 1; }
# Fees as on MainNet and TestNet (ExecFeeFactor in pico units, G65)
for c in "setExecFeeFactor 10000" "setFeePerByte 20" "setStoragePrice 1000"; do
  neo-go contract invokefunction -r "$R" "${W[@]}" -a "$COM" cc5e4edd9f5f8dba8bb65734541df7a1c081c67b $c -- "$COM:CalledByEntry" >"$WORK/policy.log" 2>&1
  halt "$WORK/policy.log" || { fail "policy $c"; tail -5 "$WORK/policy.log"; exit 1; }
done
cp -R "$REPO/scripts/probes/test-run-detect" "$WORK/probe" && ( cd "$WORK/probe" && dotnet build TwoFaced ) >"$WORK/probe.log" 2>&1
neo-go contract deploy -r "$R" "${W[@]}" -a "$OWN" -i "$WORK/probe/TwoFaced/bin/sc/TwoFaced.nef" -m "$WORK/probe/TwoFaced/bin/sc/TwoFaced.manifest.json" >"$WORK/deploy.log" 2>&1
T="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy.log" | awk '{print $2}')"
halt "$WORK/deploy.log" && [ -n "$T" ] && pass "live policy fees; probe contract 0x$T" || { fail "deploy"; tail -8 "$WORK/deploy.log" "$WORK/probe.log"; exit 1; }

echo "== 3. Payments, crashes and lost answers"
python3 "$TPL/test/e2e.py" "$R" "$WORK/wc.yml" "$OWN" "0x$T" 2>&1 | tee "$WORK/e2e.log"
grep -q 'E2E: ALL PASSED' "$WORK/e2e.log" || FAILED=1

[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED (logs: $WORK)"; exit 1; }
