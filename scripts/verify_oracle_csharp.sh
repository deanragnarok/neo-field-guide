#!/usr/bin/env bash
# The real C# OracleService plugin fetching real URLs, on single-node neo-cli privnets.
#   Reuses the neo-cli builds cached by scripts/verify_neo311.sh (run that once first) and adds the
#   OracleService plugin to each:
#     v310     neo-cli v3.10.2 (Neo 3.10.2): what MainNet/TestNet oracle nodes run today
#     v311-on  verify_neo311.sh's v311 build (Neo 3.11.6), HF_Huyao at 0
#   Each chain: committee designates the node key as Oracle (role 8), deploy scripts/probes/go-oracle2,
#   then requests whose answers the callback stores per tag:
#     filter output format (string, integer, object, no match), 404, text/html, private host,
#     relative redirect, a bad filter next to a good one for the same URL (neo-node #1104),
#     gasForResponse 0.1 GAS at genesis policy (G72) and again at MainNet policy (pico 10000, FeePerByte 20).
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one"), as in
# verify_neo311.sh. No keys are created, read or printed.
# Network: the oracle node fetches api.github.com, httpbin.org and example.com (a few GETs per chain).
# Usage: bash scripts/verify_oracle_csharp.sh [v310 v311-on]   (default: both)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/oraclecs.XXXXXX")"
CACHE="${NEO311_CACHE:-${TMPDIR:-/tmp}/neo311-cache}"
export PATH="$PATH:$HOME/go/bin" DOTNET_ROLL_FORWARD=Major DOTNET_CLI_TELEMETRY_OPTOUT=1
if [ $# -eq 0 ]; then VARIANTS=(v310 v311-on); else VARIANTS=("$@"); fi
RPC_PORT="${RPC_PORT:-10332}"; R=http://127.0.0.1:$RPC_PORT   # P2P: RPC_PORT - 1
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet
PUB=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2
POLICY=0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b
GASH=0xd2a4cff31913016155e38e474a2c06d08be276cf
ROLES=0x49cf4e5378ffcd4dec034fd98a174c5491e395e2
ORA=0xfe924b7cfe89ddd271abaf7210a80a7e11178758
GH=https://api.github.com/repos/nspcc-dev/neo-go
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$1\",\"params\":$2}"; }
stop_node() {  # neo-cli --background ignores SIGTERM (G86)
  [ -z "$NODE_PID" ] && return
  kill "$NODE_PID" 2>/dev/null
  for _ in 1 2 3 4 5; do kill -0 "$NODE_PID" 2>/dev/null || break; sleep 1; done
  kill -9 "$NODE_PID" 2>/dev/null; wait "$NODE_PID" 2>/dev/null; NODE_PID=""
}
trap stop_node EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
txof() { grep -Eo '^Sent invocation transaction [0-9a-f]{64}|^Transaction: [0-9a-f]{64}|[0-9a-f]{64}$' "$1" | grep -Eo '[0-9a-f]{64}' | head -1; }
height() { rpc getblockcount '[]' | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"])'; }
cd "$WORK" || exit 1

echo "== 0. Tools and builds"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"   # NEOGO_MOD=v0.123.0 + that binary first on PATH for the old client
[ -f "$MOD/.docker/wallets/wallet1_solo.json" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port $RPC_PORT already in use (set RPC_PORT)"; exit 1; fi
cp "$MOD/.docker/wallets/wallet1_solo.json" "$WORK/wallet.json" && chmod u+w "$WORK/wallet.json"
printf 'Path: "%s/wallet.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
build_oracle() {  # build-name
  local out="$CACHE/$1" src="$CACHE/src-$1"
  [ -f "$out/cli/neo-cli.dll" ] && [ -f "$out/plugins-ok" ] || { echo "  ❌ no cached $1 build: run 'bash scripts/verify_neo311.sh' once first"; return 1; }
  if [ ! -f "$out/oracle-ok" ]; then
    dotnet build "$src/plugins/OracleService" -c Release -o "$out/b-OracleService" >"$out/oracle-build.log" 2>&1 || { tail -20 "$out/oracle-build.log"; return 1; }
    echo "OracleService $(git -C "$src" log -1 --format='%h %cs' -- plugins/OracleService)" >"$out/oracle-ok"
  fi
  echo "    $1: $(cat "$out/plugins-ok"); $(cat "$out/oracle-ok")"
}
build_oracle v310 && build_oracle v311 && pass "OracleService plugin built for both neo-cli builds" || { fail "builds"; exit 1; }
cp -R "$REPO/scripts/probes/go-oracle2" "$WORK/probe"
( cd "$WORK/probe" && neo-go contract compile -i oracle2.go -c oracle2.yml -o "$WORK/p.nef" -m "$WORK/p.manifest.json" ) >"$WORK/compile.log" 2>&1 \
  && pass "probe compiled ($(wc -c <"$WORK/p.nef" | tr -d ' ') byte NEF)" || { fail "compile"; tail "$WORK/compile.log"; exit 1; }

# Finds the response tx for each request tx: request tx -> OracleRequest(Id) notification -> block scan for the
# tx whose OracleResponse attribute has that Id -> its fees, vmstate, code and result.
cat >"$WORK/resp.py" <<'PY'
import json,sys,base64,urllib.request
R=sys.argv[1]; start=int(sys.argv[2]); reqtx=sys.argv[3]
def rpc(m,p):
    d=json.dumps({"jsonrpc":"2.0","id":1,"method":m,"params":p}).encode()
    return json.load(urllib.request.urlopen(urllib.request.Request(R,d,{"content-type":"application/json"}),timeout=5))["result"]
ids=[int(n["state"]["value"][0]["value"]) for n in rpc("getapplicationlog",[reqtx])["executions"][0]["notifications"] if n["eventname"]=="OracleRequest"]
top=rpc("getblockcount",[])
for h in range(start,top):
    for t in rpc("getblock",[h,True])["tx"]:
        for a in t["attributes"]:
            if a["type"]=="OracleResponse" and a["id"] in ids:
                e=rpc("getapplicationlog",[t["hash"]])["executions"][0]
                print(json.dumps({"id":a["id"],"block":h,"code":a["code"],"result":base64.b64decode(a["result"]).decode(errors="replace"),
                  "sysfee":int(t["sysfee"])/1e8,"netfee":int(t["netfee"])/1e8,"gas":int(e["gasconsumed"])/1e8,"vm":e["vmstate"],
                  "exc":e.get("exception"),"size":t["size"],"vub":t["validuntilblock"]}))
PY

mknode() {  # variant build huyao-height
  local d="$WORK/node-$1"
  cp -R "$CACHE/$2/cli" "$d"
  mkdir -p "$d/Plugins/OracleService"
  # The plugin's own DLL + its NuGet deps (Neo.FileStorage.API, gRPC, protobuf) that neo-cli doesn't already ship.
  # Skip DLLs neo-cli already has anywhere in its tree: a second RpcServer.dll in this folder would be loaded as a
  # second plugin instance and crash the node on startup ("Failed to bind to address ...: address already in use").
  for f in "$CACHE/$2/b-OracleService/"*.dll; do
    [ -n "$(find "$d" -name "$(basename "$f")" -print -quit)" ] || cp "$f" "$d/Plugins/OracleService/"
  done
  echo "    plugin folder: $(ls "$d/Plugins/OracleService" | tr '\n' ' ')"
  cp "$CACHE/$2/b-OracleService/OracleService.json" "$d/Plugins/OracleService/"
  python3 - "$d" "$RPC_PORT" <<'PY'
import json,sys
p=sys.argv[1]+"/Plugins/RpcServer/RpcServer.json"; c=json.load(open(p))
s=c["PluginConfiguration"]["Servers"][0]; s.update({"Port":int(sys.argv[2]),"SessionEnabled":True,"MaxGasInvoke":200,"MaxFee":20})
c["PluginConfiguration"]["Servers"]=[s]; json.dump(c,open(p,"w"),indent=1)
p=sys.argv[1]+"/Plugins/ApplicationLogs/ApplicationLogs.json"; c=json.load(open(p))
c["PluginConfiguration"]["Path"]=sys.argv[1]+"/AppLogs_{0}"; json.dump(c,open(p,"w"),indent=1)
p=sys.argv[1]+"/Plugins/OracleService/OracleService.json"; c=json.load(open(p))
# AutoStart: start with the wallet neo-cli unlocks (UnlockWallet). Nodes stays empty: one oracle, its own signature is enough.
c["PluginConfiguration"]["AutoStart"]=True; json.dump(c,open(p,"w"),indent=1)
print("    OracleService.json:", json.dumps(c["PluginConfiguration"]))
PY
  cat >"$d/config.json" <<EOF
{
  "ApplicationConfiguration": {
    "Logger": { "Path": "Logs", "ConsoleOutput": true, "Active": true },
    "Storage": { "Engine": "MemoryStore", "Path": "Data_{0}" },
    "P2P": { "Port": $((RPC_PORT - 1)), "EnableCompression": true, "MinDesiredConnections": 0, "MaxConnections": 10, "MaxKnownHashes": 1000, "MaxConnectionsPerAddress": 3 },
    "UnlockWallet": { "Path": "$WORK/wallet.json", "Password": "one", "IsActive": true },
    "Contracts": { "NeoNameService": "0x50ac1c37690cc2cfc594472833cf57505d5f46de" },
    "Plugins": { "DownloadUrl": "https://127.0.0.1:1/none" }
  },
  "ProtocolConfiguration": {
    "Network": 56753, "AddressVersion": 53, "MillisecondsPerBlock": 1000,
    "MaxTransactionsPerBlock": 512, "MemoryPoolMaxTransactions": 50000, "MaxTraceableBlocks": 2102400,
    "Hardforks": { "HF_Aspidochelone": 0, "HF_Basilisk": 0, "HF_Cockatrice": 0, "HF_Domovoi": 0, "HF_Echidna": 0,
                   "HF_Faun": 0, "HF_Gorgon": 0, "HF_Huyao": $3 },
    "InitialGasDistribution": 5200000000000000, "ValidatorsCount": 1,
    "StandbyCommittee": [ "$PUB" ], "SeedList": []
  }
}
EOF
}
start_node() {  # variant
  ( cd "$WORK/node-$1" && exec dotnet neo-cli.dll --background </dev/null ) >"$WORK/node-$1.log" 2>&1 &
  NODE_PID=$!
  for _ in $(seq 1 60); do
    h="$(height 2>/dev/null)"
    [ -n "$h" ] && [ "$h" -ge 3 ] && return 0
    kill -0 "$NODE_PID" 2>/dev/null || return 1
    sleep 1
  done
  return 1
}
invoke() {  # log account hash method args...   -> vmstate
  local log="$1" acc="$2"; shift 2
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$acc" --force --await "$@" -- "$acc:CalledByEntry" >"$log" 2>&1
  vmstate "$log"
}
get_tag() {  # tag -> "code<TAB>result" or "none"
  neo-go contract testinvokefunction -r "$R" "$P" get "string:$1" 2>/dev/null | python3 -c "
import json,sys,base64
v=json.load(sys.stdin)['stack'][0]['value']
if v[0]['type']=='Any': print('none'); sys.exit()
c=int.from_bytes(base64.b64decode(v[0]['value']),'little') if v[0]['type']=='ByteString' else int(v[0]['value'])
r=base64.b64decode(v[1]['value']).decode(errors='replace') if v[1]['type']=='ByteString' else ''
print('0x%02x\t%s' % (c, r))"
}
wait_tag() {  # tag -> waits up to 40 s
  local g=none
  for _ in $(seq 1 40); do g="$(get_tag "$1")"; [ "$g" != none ] && break; sleep 1; done
  printf '%s' "$g"
}
check() {  # label tag want-code want-result-or-*
  local got code res
  got="$(wait_tag "$2")"
  if [ "$got" = none ]; then fail "$1: no callback within 40 s"; echo "$V|$2|none" >>"$WORK/results"; return; fi
  code="${got%%$'\t'*}"; res="${got#*$'\t'}"
  echo "$V|$2|$code|$res" >>"$WORK/results"
  if [ "$code" = "$3" ] && { [ "$4" = '*' ] || [ "$res" = "$4" ]; }; then pass "$1 → code $code, result '$(printf '%s' "$res" | cut -c1-80)'"
  else fail "$1 → code $code, result '$(printf '%s' "$res" | cut -c1-80)' (expected $3 '$4')"; fi
}

run_variant() {  # variant build huyao
  V="$1"
  echo "== 1. Chain $V ($(cat "$CACHE/$2/plugins-ok"), HF_Huyao=$3)"
  mknode "$V" "$2" "$3"
  start_node "$V" && pass "node up" || { fail "node did not start"; tail -30 "$WORK/node-$V.log"; return; }
  grep -i "oracle" "$WORK/node-$V.log" | head -3 | sed 's/^/    log: /'
  [ "$(invoke "$WORK/fund-$V.log" "$COM" "$GASH" transfer "$COM" "$OWN" 100000000000 any)" = HALT ] && pass "fund deployer 1000 GAS" || { fail "fund"; tail -5 "$WORK/fund-$V.log"; return; }
  [ "$(invoke "$WORK/role-$V.log" "$COM" "$ROLES" designateAsRole 8 '[' "key:$PUB" ']')" = HALT ] && pass "committee designateAsRole(Oracle=8, [node key])" || { fail "designate"; tail -5 "$WORK/role-$V.log"; return; }
  neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$WORK/p.nef" -m "$WORK/p.manifest.json" --force --await >"$WORK/deploy-$V.log" 2>&1
  P="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy-$V.log" | awk '{print $2}')"
  [ -n "$P" ] && [ "$(vmstate "$WORK/deploy-$V.log")" = HALT ] && pass "deploy probe ($P)" || { fail "deploy"; tail -5 "$WORK/deploy-$V.log"; return; }
  # The plugin starts on the first block after it sees itself designated (AutoStart is checked in Committing).
  for _ in $(seq 1 15); do grep -q "Oracle started" "$WORK/node-$V.log" && break; sleep 1; done
  grep -q "Oracle started" "$WORK/node-$V.log" && pass "plugin log: 'Oracle started'" || echo "    (no 'Oracle started' line in the node log)"
  local START; START="$(height)"

  # All requests first (1 GAS for the response each), then collect: same-URL requests are answered together.
  ONE=100000000
  req() { local tag="$1"; shift; [ "$(invoke "$WORK/req-$V-$tag.log" "$OWN" "$P" request "$@" "string:$tag" $ONE)" = HALT ] || { fail "request $tag not accepted"; tail -3 "$WORK/req-$V-$tag.log"; }; }
  req name    "string:$GH" 'string:$.name'
  req id      "string:$GH" 'string:$.id'
  req license "string:$GH" 'string:$.license'
  req nomatch "string:$GH" 'string:$.no_such_field'
  req notfound "string:https://api.github.com/repos/nspcc-dev/no-such-repo-xyz" 'string:$.name'
  req html    "string:https://example.com/" 'string:'
  req private "string:https://127.0.0.1:1/x.json" 'string:'
  req relredir "string:https://httpbin.org/relative-redirect/1" 'string:$.url'
  req absredir "string:https://httpbin.org/absolute-redirect/1" 'string:$.url'
  [ "$(invoke "$WORK/req-$V-pair.log" "$OWN" "$P" requestPair "string:https://api.github.com/repos/neo-project/neo-node" 'string:name' string:pairbad 'string:$.name' string:pairgood $ONE)" = HALT ] || fail "requestPair not accepted"
  check "\$.name (string)"            name     0x00 '["neo-go"]'
  check "\$.id (integer)"             id       0x00 '*'
  check "\$.license (object)"         license  0x00 '*'
  check "\$.no_such_field"            nomatch  0x00 '[]'
  check "404 URL"                     notfound 0x14 ''
  check "text/html page"              html     0x1f ''
  check "private host 127.0.0.1"      private  0x18 ''
  check "absolute https redirect"     absredir 0x00 '["https://httpbin.org/get"]'
  if [ "$2" = v310 ]; then
    check "relative redirect (3.10.2: Location not resolved)" relredir 0x16 ''
    check "bad filter 'name' (first of a pair)"               pairbad  0xff ''
    check "good filter next to it, same URL (#1104 on 3.10.2)" pairgood 0xff ''
  else
    check "relative redirect (master resolves it)"            relredir 0x00 '["https://httpbin.org/get"]'
    check "bad filter 'name' (first of a pair)"               pairbad  0xff ''
    check "good filter next to it, same URL (#1104 fixed)"     pairgood 0x00 '["neo-node"]'
  fi
  python3 "$WORK/resp.py" "$R" "$START" "$(txof "$WORK/req-$V-name.log")" >"$WORK/resp-$V-name.json"
  echo "    response tx for 'name': $(cat "$WORK/resp-$V-name.json")"
  echo "$V|resp1gas|$(cat "$WORK/resp-$V-name.json")" >>"$WORK/results"

  # G72: the response tx's netfee comes out of gasForResponse (sysfee = gasForResponse - netfee). This probe's
  # callback is cheap (two small Puts, ~0.049 GAS at genesis fees), so 0.1 GAS still HALTs here; a callback that
  # stores more (the go-oracle probe, ~100 bytes) FAULTs at genesis policy (verify_go_privnet.sh oracle).
  local S2; S2="$(height)"
  [ "$(invoke "$WORK/req-$V-min.log" "$OWN" "$P" request "string:$GH" 'string:$.name' string:min 10000000)" = HALT ] || fail "min request"
  check "0.1 GAS at genesis policy" min 0x00 '["neo-go"]'
  python3 "$WORK/resp.py" "$R" "$S2" "$(txof "$WORK/req-$V-min.log")" >"$WORK/resp-$V-min.json"
  echo "$V|min-genesis|$(cat "$WORK/resp-$V-min.json")" >>"$WORK/results"
  if python3 -c "import json,sys;d=json.load(open('$WORK/resp-$V-min.json'));sys.exit(0 if round((d['sysfee']+d['netfee'])*1e8)==10000000 else 1)" 2>/dev/null; then
    pass "G72 on the C# plugin: $(python3 -c "import json;d=json.load(open('$WORK/resp-$V-min.json'));print('response sysfee',d['sysfee'],'+ netfee',d['netfee'],'= 0.1; callback used',d['gas'])")"
  else fail "G72: response fees don't add up to gasForResponse: $(cat "$WORK/resp-$V-min.json")"; fi

  # Same at MainNet policy: pico ExecFeeFactor 10000 (= MainNet's factor 1; setExecFeeFactor takes pico after
  # Faun, G65, so the old "factor / 30" gave pico 1) and FeePerByte 20. Read pico back to be sure.
  pico() { neo-go contract testinvokefunction -r "$R" "$POLICY" getExecPicoFeeFactor | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["stack"][0]["value"] if d.get("state")=="HALT" else "n/a")'; }
  local P0; P0="$(pico)"
  [ "$(invoke "$WORK/pol1-$V.log" "$COM" "$POLICY" setExecFeeFactor 10000)" = HALT ] && [ "$(invoke "$WORK/pol2-$V.log" "$COM" "$POLICY" setFeePerByte 20)" = HALT ] \
    && pass "committee: setExecFeeFactor 10000, FeePerByte 1000 → 20" || { fail "policy change"; tail -3 "$WORK/pol1-$V.log" "$WORK/pol2-$V.log"; }
  local P1; P1="$(pico)"
  [ "$P1" = 10000 ] && pass "getExecPicoFeeFactor $P0 → $P1 (MainNet value, G65)" || fail "getExecPicoFeeFactor reads $P1 after setting 10000 (G65)"
  local S3; S3="$(height)"
  [ "$(invoke "$WORK/req-$V-min2.log" "$OWN" "$P" request "string:$GH" 'string:$.name' string:min2 10000000)" = HALT ] || fail "min2 request"
  check "0.1 GAS at MainNet policy" min2 0x00 '["neo-go"]'
  python3 "$WORK/resp.py" "$R" "$S3" "$(txof "$WORK/req-$V-min2.log")" >"$WORK/resp-$V-min2.json"
  echo "    response tx: $(cat "$WORK/resp-$V-min2.json")"
  # Netfee from n3-services.md §1 (1 oracle node, MainNet policy): 0.00070375 for ["neo-go"] on 3.10.2.
  # Huyao (v311-on) changes the verification price, so only 3.10.2 is checked against the table.
  if [ "$2" = v310 ]; then
    python3 -c "import json,sys;d=json.load(open('$WORK/resp-$V-min2.json'));sys.exit(0 if round(d['netfee']*1e8)==70375 else 1)" 2>/dev/null \
      && pass "response netfee 0.00070375 at MainNet policy (n3-services.md §1 formula)" || fail "response netfee is not 0.00070375 at MainNet policy"
  fi
  echo "$V|min-mainnet|$(cat "$WORK/resp-$V-min2.json")" >>"$WORK/results"
  grep -E "Process oracle request (start|end)|Built response tx|Filter '" "$WORK/node-$V.log" | head -4 | cut -c1-300 | sed 's/^/    log: /'
  stop_node
}

for V in "${VARIANTS[@]}"; do
  case "$V" in
    v310)    run_variant v310 v310 0 ;;
    v311-on) run_variant v311-on v311 0 ;;
    *) echo "unknown variant $V"; exit 1 ;;
  esac
done

echo "== 2. Results"
sed 's/^/  /' "$WORK/results"
echo "  work dir: $WORK"
[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
