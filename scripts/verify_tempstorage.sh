#!/usr/bin/env bash
# Huyao TemporaryStorage + System.Storage.FindWithStart from a contract, on a neo-cli Neo 3.11.x privnet.
#   Uses the neo-cli build cached by scripts/verify_neo311.sh (run that once first) and compiles
#   scripts/probes/go-tempstorage with the installed neo-go (v0.125.0); the probe's go.mod pins the released
#   v0.124.0 pkg/interop, which has the tempstorage/FindWithStart wrappers (G88). neo-go is also the RPC client.
#   NEOGO_MOD=v0.123.0 picks an older module's wallet (put the matching binary first on PATH).
#   Chain "on"  (HF_Huyao at 0): fees by TTL vs permanent storage, read/expiry/cleanup, renew, delete,
#                cross-contract reads, limits, FindWithStart forward/backward/local.
#   Chain "off" (HF_Huyao at 100000000, the rules before Huyao): what a Huyao contract does there.
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one"). No keys are
# created, read or printed.
# Usage: bash scripts/verify_tempstorage.sh [on off]   (default: both)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/tempstor.XXXXXX")"
CACHE="${NEO311_CACHE:-${TMPDIR:-/tmp}/neo311-cache}"
export PATH="$PATH:$HOME/go/bin" DOTNET_ROLL_FORWARD=Major DOTNET_CLI_TELEMETRY_OPTOUT=1
if [ $# -eq 0 ]; then VARIANTS=(on off); else VARIANTS=("$@"); fi
RPC_PORT="${RPC_PORT:-10332}"; R=http://127.0.0.1:$RPC_PORT   # P2P: RPC_PORT - 1
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet
PUB=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2
GASH=0xd2a4cff31913016155e38e474a2c06d08be276cf
POLICY=0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b
TSH=0x93463501fc72d6a55ba38ead9c8b1ae91b15c2bb
DAY=86400000
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$1\",\"params\":$2}"; }
jr() { python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print($1)"; }
stop_node() {  # neo-cli --background ignores SIGTERM (G86), so escalate to SIGKILL
  [ -z "$NODE_PID" ] && return
  kill "$NODE_PID" 2>/dev/null
  for _ in 1 2 3 4 5; do kill -0 "$NODE_PID" 2>/dev/null || break; sleep 1; done
  kill -9 "$NODE_PID" 2>/dev/null; wait "$NODE_PID" 2>/dev/null; NODE_PID=""
}
trap stop_node EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
txof() { grep -Eo '^Sent invocation transaction [0-9a-f]{64}|^Transaction: [0-9a-f]{64}|[0-9a-f]{64}$' "$1" | grep -Eo '[0-9a-f]{64}' | head -1; }
cd "$WORK" || exit 1

echo "== 0. Tools"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
[ -f "$CACHE/v311/cli/neo-cli.dll" ] || { echo "  ❌ no neo-cli 3.11 build in $CACHE: run scripts/verify_neo311.sh once first"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/.docker/wallets/wallet1_solo.json" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port $RPC_PORT already in use (set RPC_PORT)"; exit 1; fi
cp "$MOD/.docker/wallets/wallet1_solo.json" "$WORK/wallet.json" && chmod u+w "$WORK/wallet.json"
printf 'Path: "%s/wallet.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
pass "neo-cli $(cat "$CACHE/v311/plugins-ok"); neo-go $(basename "$MOD" | sed 's/.*@//') as compiler and client"

echo "== 1. Compile the probe twice (TempProbe, TempProbe2)"
# The Huyao wrappers come from the probe's go.mod, which pins the released v0.124.0 pkg/interop (G88 resolved;
# until 2026-12-03 it pinned a master pseudo-version, because v0.123.0's interop had no wrappers).
cp -R "$REPO/scripts/probes/go-tempstorage" "$WORK/probe"
sed 's/name: "TempProbe"/name: "TempProbe2"/' "$WORK/probe/tempprobe.yml" > "$WORK/probe/tempprobe2.yml"
for n in 1 2; do
  y=tempprobe.yml; [ $n = 2 ] && y=tempprobe2.yml
  ( cd "$WORK/probe" && neo-go contract compile -i tempprobe.go -c "$y" -o "$WORK/p$n.nef" -m "$WORK/p$n.manifest.json" ) >"$WORK/compile$n.log" 2>&1 \
    || { fail "compile $n"; cat "$WORK/compile$n.log"; exit 1; }
done
pass "compiled with interop $(grep -Eo 'interop v[^ ]+' "$WORK/probe/go.mod") ($(wc -c <"$WORK/p1.nef" | tr -d ' ') byte NEF)"
# Negative check: with the interop version that matches neo-go v0.123.0 there is no tempstorage package.
cp -R "$WORK/probe" "$WORK/probe-old"
( cd "$WORK/probe-old" && GOFLAGS=-mod=mod go get github.com/nspcc-dev/neo-go/pkg/interop@v0.0.0-20260827144453-45263cbaf873 >/dev/null 2>&1
  neo-go contract compile -i tempprobe.go -c tempprobe.yml -o "$WORK/old.nef" -m "$WORK/old.json" ) >"$WORK/compile-old.log" 2>&1 \
  && fail "compiled against the v0.123.0 interop (expected: no tempstorage package)" \
  || pass "with the v0.123.0 interop it fails: $(grep -Eo 'could not import .*' "$WORK/compile-old.log" | head -1 | cut -c1-140)"

mknode() {  # variant huyao-height
  local d="$WORK/node-$1"
  cp -R "$CACHE/v311/cli" "$d"
  python3 - "$d" "$RPC_PORT" <<'PY'
import json,sys
p=sys.argv[1]+"/Plugins/RpcServer/RpcServer.json"; c=json.load(open(p))
s=c["PluginConfiguration"]["Servers"][0]; s.update({"Port":int(sys.argv[2]),"SessionEnabled":True,"MaxGasInvoke":200,"MaxFee":20})
c["PluginConfiguration"]["Servers"]=[s]; json.dump(c,open(p,"w"),indent=1)
p=sys.argv[1]+"/Plugins/ApplicationLogs/ApplicationLogs.json"; c=json.load(open(p))
c["PluginConfiguration"]["Path"]=sys.argv[1]+"/AppLogs_{0}"; json.dump(c,open(p,"w"),indent=1)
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
                   "HF_Faun": 0, "HF_Gorgon": 0, "HF_Huyao": $2 },
    "InitialGasDistribution": 5200000000000000, "ValidatorsCount": 1,
    "StandbyCommittee": [ "$PUB" ], "SeedList": []
  }
}
EOF
}
start_node() {
  ( cd "$WORK/node-$1" && exec dotnet neo-cli.dll --background </dev/null ) >"$WORK/node-$1.log" 2>&1 &
  NODE_PID=$!
  for _ in $(seq 1 60); do
    h="$(rpc getblockcount '[]' | jr 'r' 2>/dev/null)"
    [ -n "$h" ] && [ "$h" -ge 3 ] && return 0
    kill -0 "$NODE_PID" 2>/dev/null || return 1
    sleep 1
  done
  return 1
}
gas_of() {  # txhash -> "sysfee netfee gasconsumed vmstate exception"
  local t
  for _ in $(seq 1 20); do
    t="$(rpc getapplicationlog "[\"$1\"]")"
    echo "$t" | grep -q '"executions"' && break; sleep 1
  done
  python3 -c "
import json,sys
a=json.loads(sys.argv[1])['result']['executions'][0]; t=json.loads(sys.argv[2])['result']
print('%.8f %.8f %.8f %s %s' % (int(t['sysfee'])/1e8, int(t['netfee'])/1e8, int(a['gasconsumed'])/1e8, a['vmstate'], (a.get('exception') or '').replace(' ','_')[:140]))" "$t" "$(rpc getrawtransaction "[\"$1\",true]")"
}
testinv() {  # hash method args... -> "state gasconsumed stack-json exception"
  neo-go contract testinvokefunction -r "$R" "$@" 2>&1 | python3 -c "
import json,sys,base64
raw=sys.stdin.read()
if raw.startswith('Warning: FAULT VM state returned from the RPC node: '):  # neo-go prints no JSON on FAULT
    print('FAULT 0 [] '+raw.split(': ',2)[2].strip().replace(chr(10),' ').replace(' ','_')[:160]); sys.exit()
try: r=json.loads(raw[raw.index('{'):])
except Exception: print('ERROR 0 [] '+raw.strip().replace(chr(10),' ')[:200]); sys.exit()
def v(i):
    t=i.get('type'); x=i.get('value')
    if t=='ByteString' or t=='Buffer': return base64.b64decode(x).decode('latin1')
    if t=='Integer': return int(x)
    if t=='Array': return [v(j) for j in x]
    if t=='Any': return None
    return x
print(r['state'], int(r['gasconsumed'])/1e8, json.dumps([v(i) for i in r['stack']]), (r.get('exception') or '').replace(' ','_')[:160])"
}
send() {  # logname hash method args... -> sends as OWN, CalledByEntry; prints gas_of
  local log="$WORK/$1.log"; shift
  local h="$1" m="$2"; shift 2
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --await "$h" "$m" "$@" -- "$OWN:CalledByEntry" >"$log" 2>&1
  local tx; tx="$(txof "$log")"
  if [ -z "$tx" ]; then echo "0 0 0 NOTSENT $(tr '\n' ' ' <"$log" | cut -c1-200)"; return; fi
  gas_of "$tx"
}
expect() {  # label actual-substring-or-regex text
  if echo "$3" | grep -Eq -- "$2"; then pass "$1: $(echo "$3" | cut -c1-170)"; else fail "$1: expected /$2/, got: $(echo "$3" | cut -c1-220)"; fi
}
deploy() {  # n -> sets HN
  neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$WORK/p$1.nef" -m "$WORK/p$1.manifest.json" --force --await >"$WORK/deploy$1.log" 2>&1
  [ "$(vmstate "$WORK/deploy$1.log")" = HALT ] || return 1
  grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy$1.log" | awk '{print "0x"$2}'
}
fund() {
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$COM" --force --await "$GASH" transfer "$COM" "$OWN" 100000000000 any -- "$COM:CalledByEntry" >"$WORK/fund.log" 2>&1
  [ "$(vmstate "$WORK/fund.log")" = HALT ]
}
now_ms() { testinv "$H1" now | python3 -c 'import sys,json;print(json.loads(sys.stdin.read().split(" ",2)[2].rsplit(" ",1)[0])[0])'; }
# Hex helpers: keys are passed as bytes. Same key length everywhere so the execution part of the fee is equal.
V100="$(python3 -c 'print("ab"*100)')"   # 100-byte value

run_on() {
  echo "== 2. Chain with HF_Huyao at 0 (Neo $(cat "$CACHE/v311/plugins-ok" | grep -Eo 'Neo [0-9.]+'))"
  mknode on 0
  start_node on && pass "node up" || { fail "node did not start"; tail -30 "$WORK/node-on.log"; return; }
  fund && pass "fund deployer from committee" || { fail "fund"; tail -5 "$WORK/fund.log"; return; }
  H1="$(deploy 1)" && pass "deploy TempProbe ($H1, $(gas_of "$(txof "$WORK/deploy1.log")" | awk '{print "sysfee",$1}'))" || { fail "deploy 1"; tail -5 "$WORK/deploy1.log"; return; }
  H2="$(deploy 2)" && pass "deploy TempProbe2 ($H2)" || { fail "deploy 2"; tail -5 "$WORK/deploy2.log"; return; }
  local sp ttl; sp="$(testinv "$POLICY" getStoragePrice)"; ttl="$(testinv "$POLICY" getTemporaryStorageMaxTTL)"
  echo "    Policy: storagePrice $(echo "$sp" | cut -d' ' -f3), execFeeFactor $(testinv "$POLICY" getExecFeeFactor | cut -d' ' -f3), temporaryStorageMaxTTL $(echo "$ttl" | cut -d' ' -f3) ms"

  echo "== 3. Fees: 4-byte key + 100-byte value, permanent vs temporary by TTL (new records)"
  {
    echo "perm $(send f-perm "$H1" putPerm bytes:70303030 "bytes:$V100")"
    echo "temp-1min $(send f-t1 "$H1" putTemp bytes:74303031 "bytes:$V100" 60000)"
    echo "temp-1day $(send f-t2 "$H1" putTemp bytes:74303032 "bytes:$V100" $DAY)"
    echo "temp-30d $(send f-t3 "$H1" putTemp bytes:74303033 "bytes:$V100" $((30*DAY)))"
    echo "temp-73d $(send f-t4 "$H1" putTemp bytes:74303034 "bytes:$V100" $((73*DAY)))"
    echo "temp-182d $(send f-t5 "$H1" putTemp bytes:74303035 "bytes:$V100" $((DAY*365/2)))"
    echo "temp-365d $(send f-t6 "$H1" putTemp bytes:74303036 "bytes:$V100" $((365*DAY)))"
    echo "temp-1min-again $(send f-t7 "$H1" putTemp bytes:74303031 "bytes:$V100" 60000)"
    echo "temp-1min-1byte $(send f-t8 "$H1" putTemp bytes:74303038 bytes:01 60000)"
    echo "perm-1byte $(send f-p8 "$H1" putPerm bytes:70303038 bytes:01)"
  } > "$WORK/fees"
  awk '{printf "    %-17s sysfee %s netfee %s gasconsumed %s %s %s\n",$1,$2,$3,$4,$5,$6}' "$WORK/fees"
  grep -v HALT "$WORK/fees" >/dev/null && fail "some fee txs did not HALT" || pass "all 10 fee txs HALT"

  echo "== 4. Reads, isolation, cross-contract"
  expect "getTemp(t001) live" '^HALT .* \["(\\u00ab){100}"\]' "$(testinv "$H1" getTemp bytes:74303031)"
  local exp1; exp1="$(testinv "$H1" getExp bytes:74303031)"
  expect "getExp(t001) = validTill (ms timestamp)" '^HALT .* \[[0-9]{13}\]' "$exp1"
  expect "TempProbe2.getTemp(t001): other contract's key not visible" '^HALT .* \[null\]' "$(testinv "$H2" getTemp bytes:74303031)"
  expect "TempProbe2.getOther(TempProbe, t001): readable by hash" '^HALT .* \["(\\u00ab){100}"\]' "$(testinv "$H2" getOther "hash160:${H1#0x}" bytes:74303031)"
  expect "getTemp(missing) = null" '^HALT .* \[null\]' "$(testinv "$H1" getTemp bytes:7a7a7a7a)"
  expect "getExp(missing) = 0" '^HALT .* \[0\]' "$(testinv "$H1" getExp bytes:7a7a7a7a)"
  expect "getOther(non-contract hash) FAULT" '^FAULT .*not_found' "$(testinv "$H1" getOther hash160:0000000000000000000000000000000000000001 bytes:74303031)"
  expect "listTemp(t) lists 7 live keys" '^HALT .* \[\["001", "002", "003", "004", "005", "006", "008"\]\]' "$(testinv "$H1" listTemp bytes:74)"

  echo "== 5. Expiry, renew, delete"
  local r; r="$(send e-put "$H1" putTemp bytes:78303031 bytes:01 3000)"; expect "putTemp(x001, ttl 3 s)" '^[0-9.]+ [0-9.]+ [0-9.]+ HALT' "$r"
  r="$(send e-put2 "$H1" putTemp bytes:78303032 bytes:02 3000)"; expect "putTemp(x002, ttl 3 s)" 'HALT' "$r"
  r="$(send r-ok "$H1" renew bytes:78303032 $DAY)"; expect "renew(x002, 1 day) before expiry" 'HALT' "$r"
  local t0; t0="$(now_ms)"
  for _ in $(seq 1 15); do [ "$(now_ms)" -gt $((t0 + 4000)) ] && break; sleep 1; done
  expect "getTemp(x001) after expiry = null" '^HALT .* \[null\]' "$(testinv "$H1" getTemp bytes:78303031)"
  expect "getExp(x001) after expiry = 0" '^HALT .* \[0\]' "$(testinv "$H1" getExp bytes:78303031)"
  expect "getTemp(x002) renewed, still live" '^HALT .* \["\\u0002"\]' "$(testinv "$H1" getTemp bytes:78303032)"
  expect "listTemp(x) only the renewed key" '^HALT .* \[\["002"\]\]' "$(testinv "$H1" listTemp bytes:78)"
  r="$(send r-exp "$H1" renew bytes:78303031 $DAY)"; expect "renew(expired x001) FAULT (already purged by PostPersist, so \"not found\")" 'FAULT .*(expired|not_found)' "$r"
  r="$(send r-miss "$H1" renew bytes:7a7a7a7a $DAY)"; expect "renew(missing) FAULT" 'FAULT .*not_found' "$r"
  r="$(send r-again "$H1" renew bytes:78303032 $((2*DAY)))"; echo "    renew(x002, 1 day → 2 days) $r"
  r="$(send d-del "$H1" del bytes:78303032)"; expect "del(x002)" 'HALT' "$r"
  expect "getTemp(x002) after del = null" '^HALT .* \[null\]' "$(testinv "$H1" getTemp bytes:78303032)"
  r="$(send d-miss "$H1" del bytes:7a7a7a7a)"; expect "del(missing) is a no-op" 'HALT' "$r"
  # Cleanup in PostPersist: the native's own records (prefix 0x01 + contract id) for x001 should be gone.
  local nid; nid="$(rpc getnativecontracts '[]' | jr '[c["id"] for c in r if c["manifest"]["name"]=="TemporaryStorage"][0]')"
  local cid; cid="$(rpc getcontractstate "[\"$H1\"]" | jr 'r["id"]')"
  local pfx; pfx="$(python3 -c "import base64,struct;print(base64.b64encode(b'\x01'+struct.pack('<i',$cid)).decode())")"
  local fs; fs="$(rpc findstorage "[$nid,\"$pfx\"]")"
  echo "    findstorage with an integer start (3.10 style) on this neo-node master: $(rpc findstorage "[$nid,\"$pfx\",0]" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("error"))' | cut -c1-160)"
  echo "    TemporaryStorage native id $nid; findstorage(prefix 01+id($cid)) keys: $(echo "$fs" | python3 -c 'import json,sys,base64
r=json.load(sys.stdin).get("result") or {}
print(sorted(base64.b64decode(i["key"])[5:].decode("latin1") for i in r.get("results",[])))' 2>/dev/null || echo "$fs" | cut -c1-200)"
  echo "$fs" | python3 -c 'import json,sys,base64
r=json.load(sys.stdin)["result"]["results"]; ks=[base64.b64decode(i["key"])[5:] for i in r]
sys.exit(0 if b"x001" not in ks and b"x002" not in ks and b"t001" in ks else 1)' \
    && pass "expired x001 removed from the native's storage by PostPersist (deleted x002 gone too)" || fail "cleanup: x001/x002 still in native storage or t001 missing"

  echo "== 6. Limits (test invokes)"
  local now; now="$(now_ms)"; local maxttl; maxttl="$(echo "$ttl" | python3 -c 'import sys,json;print(json.loads(sys.stdin.read().split(" ",2)[2].rsplit(" ",1)[0])[0])')"
  expect "validTill in the past FAULT" '^FAULT .*already_expired' "$(testinv "$H1" putTempAt bytes:79303031 bytes:01 $((now - 60000)))"
  expect "validTill > now + MaxTTL FAULT" '^FAULT .*exceeds_max_limit' "$(testinv "$H1" putTempAt bytes:79303031 bytes:01 $((now + maxttl + 60000)))"
  expect "ttl = MaxTTL - 1 min HALT" '^HALT' "$(testinv "$H1" putTemp bytes:79303031 bytes:01 $((maxttl - 60000)))"
  expect "ttl 0 (validTill = now) HALT" '^HALT' "$(testinv "$H1" putTemp bytes:79303031 bytes:01 0)"
  local big; big="$(python3 -c 'print("00"*65535)')"
  expect "65535-byte value HALT (same limit as Storage.Put)" '^HALT' "$(testinv "$H1" putTemp bytes:79303032 "bytes:$big" 60000)"
  expect "65 byte key FAULT (MaxStorageKeySize 64)" '^FAULT' "$(testinv "$H1" putTemp "bytes:$(python3 -c 'print("41"*65)')" bytes:01 60000)"

  echo "== 7. System.Storage.FindWithStart / Local.FindWithStart"
  r="$(send fill "$H1" fill bytes:6b 6)"; expect "fill k\\x00..k\\x05 (permanent)" 'HALT' "$r"
  expect "scan(k, start 03) forward = 03,04,05" '^HALT .* \[\["\\u0003", "\\u0004", "\\u0005"\]\]' "$(testinv "$H1" scan bytes:6b bytes:03 false)"
  expect "scan(k, start 03) backwards = 03,02,01,00" '^HALT .* \[\["\\u0003", "\\u0002", "\\u0001", "\\u0000"\]\]' "$(testinv "$H1" scan bytes:6b bytes:03 true)"
  expect "scan(k, start empty) = all 6" '^HALT .* \[\["\\u0000", "\\u0001", "\\u0002", "\\u0003", "\\u0004", "\\u0005"\]\]' "$(testinv "$H1" scan bytes:6b bytes: false)"
  expect "scan(k, start 0303) = 04,05 (start is a key, not an index)" '^HALT .* \[\["\\u0004", "\\u0005"\]\]' "$(testinv "$H1" scan bytes:6b bytes:0303 false)"
  expect "scanLocal(k, start 04) = 04,05" '^HALT .* \[\["\\u0004", "\\u0005"\]\]' "$(testinv "$H1" scanLocal bytes:6b bytes:04)"
  echo "    scan forward gas $(testinv "$H1" scan bytes:6b bytes:03 false | cut -d' ' -f2) vs listTemp(t) gas $(testinv "$H1" listTemp bytes:74 | cut -d' ' -f2)"

  echo "== 7b. Fees again at MainNet policy (committee: setExecFeeFactor 10000 = pico, G65; setStoragePrice 1000)"
  local c
  for c in "setExecFeeFactor 10000" "setStoragePrice 1000"; do
    neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$COM" --force --await "$POLICY" $c -- "$COM:CalledByEntry" >"$WORK/pol.log" 2>&1
    [ "$(vmstate "$WORK/pol.log")" = HALT ] || { fail "committee $c"; tail -3 "$WORK/pol.log"; return; }
  done
  echo "    now: execPicoFeeFactor $(testinv "$POLICY" getExecPicoFeeFactor | cut -d' ' -f3), storagePrice $(testinv "$POLICY" getStoragePrice | cut -d' ' -f3)"
  {
    echo "mn-perm $(send m-perm "$H1" putPerm bytes:71303030 "bytes:$V100")"
    echo "mn-temp-1day $(send m-t1 "$H1" putTemp bytes:75303031 "bytes:$V100" $DAY)"
    echo "mn-temp-365d $(send m-t2 "$H1" putTemp bytes:75303032 "bytes:$V100" $((365*DAY)))"
    echo "mn-perm-1byte $(send m-p8 "$H1" putPerm bytes:71303038 bytes:01)"
    echo "mn-temp-1byte $(send m-t8 "$H1" putTemp bytes:75303038 bytes:01 $DAY)"
    echo "mn-getTemp(test) - - $(testinv "$H1" getTemp bytes:75303031 | cut -d' ' -f2,1)"
  } > "$WORK/fees-mn"
  awk '{printf "    %-17s sysfee %s netfee %s gasconsumed %s %s\n",$1,$2,$3,$4,$5}' "$WORK/fees-mn"
  [ "$(grep -c HALT "$WORK/fees-mn")" = 6 ] && pass "MainNet-policy fee txs HALT" || fail "MainNet-policy fee txs"
  stop_node
}

run_off() {
  echo "== 8. Same Neo 3.11 node, HF_Huyao at 100000000 (the rules before Huyao)"
  mknode off 100000000
  start_node off && pass "node up" || { fail "node did not start"; tail -30 "$WORK/node-off.log"; return; }
  fund && pass "fund" || { fail "fund"; return; }
  local natives; natives="$(rpc getnativecontracts '[]' | jr 'len(r)')"
  echo "    getnativecontracts: $natives natives"
  if H1="$(deploy 1)"; then
    pass "deploy of the Huyao probe is accepted ($H1): tokens/syscalls aren't checked at deploy"
    expect "now() works" '^HALT' "$(testinv "$H1" now)"
    expect "putTemp FAULTs (no TemporaryStorage before Huyao)" '^FAULT' "$(testinv "$H1" putTemp bytes:74303031 bytes:01 60000)"
    expect "scan (FindWithStart) FAULTs before Huyao" '^FAULT' "$(testinv "$H1" scan bytes:6b bytes:03 false)"
    local r; r="$(send off-put "$H1" putTemp bytes:74303031 bytes:01 60000)"; echo "    sent putTemp anyway: $r"
  else
    pass "deploy refused before Huyao: $(grep -iE 'error|exception|fault' "$WORK/deploy1.log" | head -2 | tr '\n' ' ' | cut -c1-200)"
  fi
  stop_node
}

for V in "${VARIANTS[@]}"; do
  case "$V" in on) run_on ;; off) run_off ;; *) echo "unknown variant $V"; exit 1 ;; esac
done
echo "  work dir: $WORK"
[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
