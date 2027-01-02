#!/usr/bin/env bash
# Neo Oracle Gateway from a Neo X contract (src/WindConsumer.sol): live wind from Open-Meteo through the N3 oracle.
#   fork               (default, free) fork tests on Neo X T4 (or FORK_URL): the on-chain serializer matches the N3
#                      ExecutionManager's serializeCall; requestWind with quote() succeeds and bridges one withdrawal;
#                      a wrong value is refused; a Gateway call with maxMessageFee above MessageBridge.sendingFee
#                      reverts ExactFeeRequired (G206).
#   deploy             deploy WindConsumer to T4 from NEOX_ACCOUNT (Foundry keystore; --password-file
#                      ~/.foundry/password-files/<name> if it exists). ≈ 2.13 M gas (≈ 0.085 GAS at 40 gwei).
#   request <consumer> check the relay (scripts/check_bridge_relay.sh), then requestWind with exactly quote():
#                      1.045 GAS on T4 on 2026-12-18 (0.5 + 0.5 + bridge fee 0.01 + message fee 0.035) + ≈ 275k gas.
#   status <consumer> [requestId]  pending request, the Gateway answer on Neo X, what the consumer settled.
# Never MainNet: the send modes refuse any chain id but T4 (12227332).
# Needs Foundry (forge, cast) + git + python3. Usage: bash run.sh [fork|deploy|request|status] ...
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/../../.." && pwd)"
T4=${T4_RPC:-https://testnet.rpc.banelabs.org}
N3=${N3_RPC:-https://rpc.t5.n3.nspcc.ru:20331}
GATEWAY=0xce6138E61e5727a318D0DebEaD99Aff24B929131
URL=${GW_URL:-'https://api.open-meteo.com/v1/forecast?latitude=50.8&longitude=-1.1&current=wind_speed_10m,wind_direction_10m&wind_speed_unit=kn'}
FILTER=${GW_FILTER:-"\$.current['wind_speed_10m','wind_direction_10m']"}
MODE=${1:-fork}

setup() {
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/oracle-gw-t4.XXXXXX")"
  cp -R "$HERE/src" "$HERE/test" "$HERE/foundry.toml" "$WORK/" && cd "$WORK" || exit 1
  git init -q && forge install foundry-rs/forge-std@v1.17.0 >install.log 2>&1 \
    && forge install AxLabs/neo-serializer-evm@e1938f3 >>install.log 2>&1 || { echo "forge install failed"; tail -3 install.log; exit 1; }
}
keystore() {
  [ -n "${NEOX_ACCOUNT:-}" ] || { echo "set NEOX_ACCOUNT=<Foundry keystore name>"; exit 1; }
  KS=(--account "$NEOX_ACCOUNT"); PF=${NEOX_PASSWORD_FILE:-$HOME/.foundry/password-files/$NEOX_ACCOUNT}
  [ -f "$PF" ] && KS+=(--password-file "$PF")
  [ "$(cast chain-id -r "$T4")" = 12227332 ] || { echo "refusing: $T4 is not Neo X T4"; exit 1; }
}
n3serialized() {  # the N3 ExecutionManager's own serializeCall for the same request (read-only invokefunction)
  python3 - "$N3" "$URL" "$FILTER" <<'PY'
import json, sys, urllib.request, base64
rpc, url, flt = sys.argv[1:4]
p = [{"type": "Hash160", "value": "0x5a0a0f188f2582ad60c1970267df30ec5428100d"}, {"type": "String", "value": "requestOracleData"},
     {"type": "Integer", "value": "15"}, {"type": "Array", "value": [{"type": "String", "value": url},
     {"type": "String", "value": flt}, {"type": "String", "value": "onOracleResponse"}]}]
req = urllib.request.Request(rpc, json.dumps({"jsonrpc": "2.0", "id": 1, "method": "invokefunction",
      "params": ["0x1c8a07253c148555bb22cfd514ef7f8777b0dfea", "serializeCall", p]}).encode(), {"Content-Type": "application/json", "User-Agent": "neo-kb-probe/1.0"})
print("0x" + base64.b64decode(json.load(urllib.request.urlopen(req, timeout=20))["result"]["stack"][0]["value"]).hex())
PY
}

case "$MODE" in
  fork)
    echo "forge: $(forge --version | head -1)"; SER=$(n3serialized) || exit 1; setup
    if FORK_URL=${FORK_URL:-$T4} GW_URL="$URL" GW_FILTER="$FILTER" N3_SERIALIZED="$SER" forge test -vv >test.log 2>&1; then
      grep -E '^\[PASS\]|quote total|bridge fee|message fee|Suite result' test.log; echo PASS; rm -rf "$WORK"
    else tail -30 test.log; echo "FAIL (logs in $WORK)"; exit 1; fi ;;
  deploy)
    keystore; setup
    forge create src/WindConsumer.sol:WindConsumer --broadcast "${KS[@]}" -r "$T4" --priority-gas-price 20gwei --gas-price 60gwei ;;
  request)
    C=${2:?consumer address}; keystore
    bash "$REPO/scripts/check_bridge_relay.sh" testnet || { echo "relay not in sync: not sending (G197)"; exit 2; }
    Q=$(cast call "$C" "quote()(uint256,uint256,uint256)" -r "$T4" | head -1 | awk '{print $1}')
    echo "quote: $(cast from-wei "$Q") GAS"
    cast send "$C" "requestWind(string,string)" "$URL" "$FILTER" --value "$Q" --priority-gas-price 20gwei --gas-price 60gwei \
      "${KS[@]}" -r "$T4" ;;
  status)
    C=${2:?consumer address}; ID=${3:-$(cast call "$C" "pendingId()(uint256)" -r "$T4" | awk '{print $1}')}
    echo "consumer pending: $(cast call "$C" "pending()(bool)" -r "$T4"), id $ID, requestedAt $(cast call "$C" "requestedAt()(uint256)" -r "$T4" | awk '{print $1}')"
    echo "Gateway getOracleResult($ID) on Neo X:"; cast call $GATEWAY "getOracleResult(uint256)(string,uint256,bool)" "$ID" -r "$T4"
    echo "consumer last: code $(cast call "$C" "lastCode()(uint256)" -r "$T4" | awk '{print $1}') result $(cast call "$C" "lastResult()(string)" -r "$T4")" ;;
  *) echo "usage: $0 [fork|deploy|request <consumer>|status <consumer> [id]]"; exit 1 ;;
esac
