#!/usr/bin/env bash
# Oracle "build me X" practice task: templates/n3-csharp-oracle-pricefeed on Neo-Express.
#   build (devpack 3.10.2) -> unit tests -> throwaway chain -> oracle enable -> deploy (G58 fallback)
#   -> parsePrice cases -> owner-only request, one pending request at a time
#   -> responses: "12.345" string, 12.34 number, 12 integer, -1, filter with no match
#   -> retry after RetryAfterBlocks, late answer to the old request ignored (StaleResponse)
#   -> StdLib.jsonDeserialize("[12.34]") FAULTs (G77)
# Neo-Express never fetches the URL: each answer comes from a local JSON file (`neoxp oracle response`).
# No keys are read or printed. Needs .NET SDK (DOTNET_ROLL_FORWARD=Major without a .NET 10 runtime, G24), python3, curl.
# Usage: bash scripts/verify_oracle_pricefeed.sh   (~2 min after NuGet)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neoxp-pricefeed.XXXXXX")"
cd "$WORK" || exit 1
URL='https://api.binance.com/api/v3/ticker/price?symbol=NEOUSDT'
NEOXP=(dotnet tool run neoxp --)
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
echo "== 0. Tools + build"
command -v dotnet >/dev/null || { echo "  ❌ dotnet not found"; exit 1; }
if ! dotnet --list-runtimes | grep -q "Microsoft.NETCore.App 10\."; then export DOTNET_ROLL_FORWARD=Major; echo "  ⚠️  no .NET 10 runtime → DOTNET_ROLL_FORWARD=Major (G24)"; fi
dotnet new tool-manifest >/dev/null 2>&1; dotnet tool install Neo.Express >"$WORK/tool.log" 2>&1 || { fail "install Neo.Express"; tail -5 "$WORK/tool.log"; exit 1; }
echo "    $(dotnet tool list | grep -i neo.express | awk '{print "Neo.Express", $2}')"
cp -R "$REPO/templates/n3-csharp-oracle-pricefeed" "$WORK/proj"
( cd "$WORK/proj" && dotnet build -m:1 ) >"$WORK/build.log" 2>&1 && [ -f "$WORK/proj/bin/sc/PriceFeed.nef" ] && pass "dotnet build" || { fail "build (log: $WORK/build.log)"; grep error "$WORK/build.log" | head -5; exit 1; }
NEF="$WORK/proj/bin/sc/PriceFeed.nef"
( cd "$WORK/proj/PriceFeed.UnitTests" && dotnet test -m:1 ) >"$WORK/test.log" 2>&1 && pass "unit tests: $(grep -oE 'Passed: +[0-9]+' "$WORK/test.log" | tr -s ' ') (Neo.SmartContract.Testing, callback called as the Oracle)" || { fail "unit tests (log: $WORK/test.log)"; grep -E 'Failed |error' "$WORK/test.log" | head -8; }
echo "== 1. Chain"
CHAIN="$WORK/chain.neo-express"
"${NEOXP[@]}" create -o "$CHAIN" -f >/dev/null 2>&1 || { echo create failed; exit 1; }
"${NEOXP[@]}" run -i "$CHAIN" -s 1 >"$WORK/node.log" 2>&1 &
NODE_PID=$!
trap '"${NEOXP[@]}" stop -i "$CHAIN" >/dev/null 2>&1; kill $NODE_PID 2>/dev/null' EXIT
RPC="http://127.0.0.1:$(python3 -c "import json;print(json.load(open('$CHAIN'))['consensus-nodes'][0]['rpc-port'])")"
rpc() { curl -s -m 5 -X POST "$RPC" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
for i in $(seq 1 60); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
for w in alice bob; do "${NEOXP[@]}" wallet create $w -i "$CHAIN" >/dev/null; "${NEOXP[@]}" transfer 1000 gas genesis $w -i "$CHAIN" >/dev/null; done
"${NEOXP[@]}" oracle enable genesis -i "$CHAIN" >/dev/null; sleep 2
txhashes() { grep -Eo '0x[0-9a-f]{64}' "$1"; }
applog() {  # tx -> "VMSTATE gas exception | events"
  local out; for i in $(seq 1 20); do out="$(rpc getapplicationlog "[\"$1\"]")"; echo "$out" | grep -q '"executions"' && break; sleep 1; done
  echo "$out" | python3 -c "
import json,sys,base64
e=json.load(sys.stdin)['result']['executions'][0]
ev=[]
for n in e['notifications']:
  vals=[]
  for x in n['state']['value']:
    v=x.get('value')
    if x['type']=='ByteString': v=base64.b64decode(v).hex()
    vals.append(v)
  ev.append(n['eventname']+'('+','.join(map(str,vals))+')')
print(e['vmstate'],int(e['gasconsumed'])/1e8,e.get('exception'),'|',' '.join(ev))" 2>/dev/null || echo "NOT-FOUND"
}
"${NEOXP[@]}" contract deploy "$NEF" alice -i "$CHAIN" >"$WORK/d.log" 2>&1; sleep 2
P="$("${NEOXP[@]}" contract list -i "$CHAIN" 2>/dev/null | grep '^PriceFeed' | grep -Eo '0x[0-9a-f]{40}')"
if [ -z "$P" ]; then
  echo "  ⚠️  deploy tx: $(applog "$(txhashes "$WORK/d.log" | tail -1)")"
  echo "  ⚠️  no PriceFeed after 'contract deploy' (G58), retrying via ContractManagement.deploy --gas 1"
  MAN_ARG="$(python3 -c 'import json,sys;print(json.dumps({"type":"String","value":open(sys.argv[1]).read()}))' "${NEF%.nef}.manifest.json")"
  "${NEOXP[@]}" contract run 0xfffdc93764dbaddd97c48f252a53ea4643faa3fd deploy "file://$NEF" "$MAN_ARG" -a alice --gas 1 -i "$CHAIN" >"$WORK/d2.log" 2>&1; sleep 2
  echo "     fallback tx: $(applog "$(txhashes "$WORK/d2.log" | tail -1)")"
  P="$("${NEOXP[@]}" contract list -i "$CHAIN" 2>/dev/null | grep '^PriceFeed' | grep -Eo '0x[0-9a-f]{40}')"
fi
[ -n "$P" ] && pass "deploy PriceFeed $P" || { fail "deploy"; cat "$WORK/d.log"; exit 1; }
call() { local who="$1" tag="$2"; shift 2; "${NEOXP[@]}" contract run "$P" "$@" -a "$who" -i "$CHAIN" >"$WORK/$tag.log" 2>&1; applog "$(txhashes "$WORK/$tag.log" | tail -1)"; }
respond() { local tag="$1" body="$2"; printf '%s' "$body" > "$WORK/$tag.json"; "${NEOXP[@]}" oracle response "$URL" "$WORK/$tag.json" -i "$CHAIN" >"$WORK/$tag.log" 2>&1; for h in $(txhashes "$WORK/$tag.log"); do echo "      resp $h: $(applog $h)"; done; }
blocks() { rpc getblockcount '[]' | python3 -c "import json,sys;print(json.load(sys.stdin)['result'])"; }
state() { rpc invokefunction "[\"$P\",\"state\",[]]" | python3 -c "
import json,sys
s=json.load(sys.stdin)['result']['stack'][0]['value']
print(' '.join(str(x.get('value')) for x in s))"; }
fld() { state | awk "{print \$$1}"; }   # 1 price 2 updated 3 decimals 4 lastCode 5 pending 6 pendingAt
waitblocks() { local B n=0; B=$(blocks); while [ $(( $(blocks) - B )) -lt "$1" ] && [ $n -lt 60 ]; do sleep 1; n=$((n+1)); done; }
expect() { local label="$1" want="$2" got="$3"; [ "$got" = "$want" ] && pass "$label = $got" || fail "$label: want $want, got $got"; }

echo "== parsePrice (read-only invokefunction)"
for c in '["12.34500000"]|1234500000' '[12.34]|1234000000' '[12]|1200000000' '[\n  "0.123456789"\n]|12345678' '[]|-1' '["-1"]|-1' '[1,2]|-1' '[1e3]|-1' '["1.2.3"]|-1'; do
  in="${c%|*}"; want="${c##*|}"; js="$(python3 -c "import json,sys;print(json.dumps(sys.argv[1].replace(chr(92)+'n',chr(10))))" "$in")"
  got="$(rpc invokefunction "[\"$P\",\"parsePrice\",[{\"type\":\"String\",\"value\":$js},{\"type\":\"Integer\",\"value\":\"8\"}]]" | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print(r['stack'][0]['value'] if r['state']=='HALT' else 'FAULT '+str(r.get('exception')))")"
  expect "parsePrice($in)" "$want" "$got"
done

echo "== access + pending"
r="$(call bob bob requestPrice)"; case "$r" in FAULT*"not owner"*) pass "non-owner request FAULTs";; *) fail "non-owner request: $r";; esac
r="$(call alice rq1 requestPrice)"; echo "    request: $r"; case "$r" in HALT*Requested*) pass "owner request (nonce 1)";; *) fail "owner request";; esac
r="$(call alice rq1b requestPrice)"; case "$r" in FAULT*"request pending"*) pass "request while pending FAULTs";; *) fail "request while pending: $r";; esac

case_() {  # tag body want_price want_code
  local tag="$1" body="$2" wp="$3" wc="$4"
  r="$(call alice "rq-$tag" requestPrice)"; case "$r" in HALT*) ;; *) fail "request ($tag): $r"; return;; esac
  respond "$tag" "$body"
  expect "$tag: price" "$wp" "$(fld 1)"; expect "$tag: lastCode" "$wc" "$(fld 4)"; expect "$tag: pending cleared" 0 "$(fld 5)"
}
echo "== responses"
respond s1 '{"symbol":"NEOUSDT","price":"12.34500000"}'
expect "string price" 1234500000 "$(fld 1)"; expect "pending cleared" 0 "$(fld 5)"
case_ num  '{"symbol":"NEOUSDT","price":12.34}' 1234000000 0
case_ int  '{"symbol":"NEOUSDT","price":12}'    1200000000 0
case_ neg  '{"symbol":"NEOUSDT","price":"-1"}'  1200000000 256
echo "== filter matches nothing → Neo-Express sends no response; retry"
r="$(call alice rqA requestPrice)"; NA="$(fld 5)"; echo "    request A: nonce $NA"
respond none '{"symbol":"NEOUSDT"}'
if [ -z "$(txhashes "$WORK/none.log")" ]; then pass "neoxp sends no response when the filter matches nothing ($(grep -Eo "Property '[a-z]+' does not exist on JObject|No oracle response transactions submitted" "$WORK/none.log" | head -1))"; else fail "none: a response was sent"; fi
expect "request A still pending" "$NA" "$(fld 5)"
r="$(call alice rqA2 requestPrice)"; case "$r" in FAULT*"request pending"*) pass "immediate retry FAULTs";; *) fail "immediate retry: $r";; esac
waitblocks 6
r="$(call alice rqB requestPrice)"; NB="$(fld 5)"; case "$r" in HALT*) pass "retry after RetryAfterBlocks (nonce $NB)";; *) fail "retry: $r";; esac
echo "    outstanding: $("${NEOXP[@]}" oracle requests -i "$CHAIN" 2>&1 | grep -c 'request #') requests"
respond s2 '{"symbol":"NEOUSDT","price":"7.5"}'
LOGS="$(for h in $(txhashes "$WORK/s2.log"); do applog $h; done)"
echo "$LOGS" | grep -q "StaleResponse($NA)" && pass "late answer to nonce $NA ignored (StaleResponse)" || fail "stale not detected"
echo "$LOGS" | grep -q "PriceUpdated($NB,750000000" && pass "answer to nonce $NB stored (7.5)" || fail "retry answer not stored"
echo "== direct callback by a user"
r="$(call alice dc onOracleResponse x 1 0 '["1"]')"; case "$r" in FAULT*"only oracle"*) pass "direct callback FAULTs (only oracle)";; *) fail "direct callback: $r";; esac

echo "== StdLib.jsonDeserialize on a JSON number with a fraction (G77)"
for v in '[12.34]' '["12.34"]' '[12]'; do
  js="$(python3 -c "import json,sys;print(json.dumps(sys.argv[1]))" "$v")"
  out="$(rpc invokefunction "[\"0xacce6fd80d44e1796aa0c2c625e9e4e0ce39efc0\",\"jsonDeserialize\",[{\"type\":\"ByteArray\",\"value\":\"$(printf '%s' "$v" | base64)\"}]]" | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print(r['state'], r.get('exception') or r['stack'][0]['value'][0]['type'])")"
  echo "    jsonDeserialize($v): $out"
  case "$v" in '[12.34]') case "$out" in FAULT*Decimal*) pass "[12.34] → FAULT 'Decimal value is not allowed'";; *) fail "[12.34] did not FAULT";; esac;; esac
done
echo "work dir: $WORK"
echo; [ $FAILED = 0 ] && echo "RESULT: ALL CHECKS PASSED" || echo "RESULT: SOME CHECKS FAILED"
exit $FAILED
