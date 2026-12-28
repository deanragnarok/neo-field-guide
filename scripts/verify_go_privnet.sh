#!/usr/bin/env bash
# Go contract + RPC iterator sessions on a throwaway single-node NeoGo privnet (no real funds, nothing public).
#   For each RPC session setting (plain | SessionBackedByMPT | SessionExpansionEnabled | both):
#   start an in-memory NeoGo node from NeoGo's own privnet config -> fund the deployer from the committee
#   -> [plain only] deploy templates/n3-go-starter, owner == deployer, mint, non-owner mint FAULTs
#   -> deploy scripts/probes/go-iterprobe, store 250 items -> read them with
#      templates/n3-rpc-iterator-client/iterate.py in session / vm / auto mode (count + duplicates, G70).
#   oracle variant: enable NeoGo's oracle service, designate the node key as Oracle (committee-signed),
#   deploy scripts/probes/go-oracle, check request-time limits (G54), then request
#   https://api.github.com/repos/nspcc-dev/neo-go filtered by $.name with gasForResponse 0.1 GAS
#   (callback runs out of gas, G72) and 1 GAS (callback stores ["neo-go"], G55), then
#   CheckWitness(request sender) inside the callback per request witness scope (G74). Needs internet.
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one", shipped in the
# neo-go module). No keys are created, read or printed.
# Needs: Go + neo-go CLI on PATH (recipes/n3-go-contract-setup.md), python3, free ports 20333/30333/20901
#   (override with RPC_PORT, P2P_PORT, PROM_PORT when another node holds them).
# Usage: bash scripts/verify_go_privnet.sh [plain mpt exp mptexp oracle]   (default: all five)
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-go-privnet.XXXXXX")"
export PATH="$PATH:$HOME/go/bin"
if [ $# -eq 0 ]; then VARIANTS=(plain mpt exp mptexp oracle); else VARIANTS=("$@"); fi
RPC_PORT=${RPC_PORT:-30333}; P2P_PORT=${P2P_PORT:-20333}; PROM_PORT=${PROM_PORT:-20901}
R=http://127.0.0.1:$RPC_PORT
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json (deployer/owner)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet (holds NEO/GAS)
ITEMS=250; PAGE=50
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
to() { perl -e 'alarm shift; exec @ARGV' "$@"; }   # macOS has no `timeout`
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
stop_node() { stop_pids "$NODE_PID"; NODE_PID=""; }
trap stop_node EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
cd "$WORK" || exit 1

echo "== 0. Tools"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE 2>/dev/null || echo "$HOME/go/pkg/mod")/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"   # NEOGO_MOD=v0.123.0 + that binary first on PATH
[ -d "$MOD" ] || MOD="$(ls -d "$(go env GOMODCACHE)"/github.com/nspcc-dev/neo-go@v* 2>/dev/null | tail -1)"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE (go install github.com/nspcc-dev/neo-go/cli@vX first)"; exit 1; }
echo "    neo-go module: $(basename "$MOD")"
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port $RPC_PORT already in use (set RPC_PORT/P2P_PORT/PROM_PORT)"; exit 1; fi
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"

echo "== 1. Compile"
cp -R "$REPO/templates/n3-go-starter" "$WORK/go" && cp -R "$REPO/scripts/probes/go-iterprobe" "$WORK/probe"
( cd "$WORK/go" && neo-go contract compile -i mycontract.go -c mycontract.yml -o "$WORK/MyContract.nef" -m "$WORK/MyContract.manifest.json" ) >"$WORK/c1.log" 2>&1 && pass "Go starter" || { fail "Go starter"; tail "$WORK/c1.log"; exit 1; }
( cd "$WORK/probe" && neo-go contract compile -i probe.go -c probe.yml -o "$WORK/probe.nef" -m "$WORK/probe.manifest.json" ) >"$WORK/c2.log" 2>&1 && pass "iterator probe" || { fail "iterator probe"; tail "$WORK/c2.log"; exit 1; }
cp -R "$REPO/scripts/probes/go-oracle" "$WORK/oracle"
( cd "$WORK/oracle" && neo-go contract compile -i oracle.go -c oracle.yml -o "$WORK/oracle.nef" -m "$WORK/oracle.manifest.json" ) >"$WORK/c3.log" 2>&1 && pass "oracle probe" || { fail "oracle probe"; tail "$WORK/c3.log"; exit 1; }

mkcfg() {  # name, extra RPC settings ("Key: value" pairs separated by ';'), added after SessionEnabled
  sed -e "s#/chains/single#$WORK/chain-$1#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
      -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
      -e "s#- \":30333\"#- \"127.0.0.1:$RPC_PORT\"#" -e "s#- \":20333\" #- \"127.0.0.1:$P2P_PORT\" #" -e "s#- \":20001\"#- \"127.0.0.1:$PROM_PORT\"#" \
      "$MOD/config/protocol.privnet.docker.single.yml" \
  | awk -v extra="$2" '{print} /^    SessionEnabled: true/ {n=split(extra,a,";"); for(i=1;i<=n;i++) print "    " a[i]}' > "$WORK/cfg-$1.yml"
}
deploy() {  # nef manifest log -> prints contract hash
  neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$1" -m "$2" --force --await >"$3" 2>&1
  [ "$(vmstate "$3")" = HALT ] && grep -Eo 'Contract: [0-9a-f]{40}' "$3" | awk '{print $2}'
}
invoke() {  # log account hash method args...   (signer scope: $SCOPE, default CalledByEntry)
  local log="$1" acct="$2"; shift 2
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$acct" --force --await "$@" -- "$acct:${SCOPE:-CalledByEntry}" >"$log" 2>&1
  vmstate "$log"
}

for V in "${VARIANTS[@]}"; do
  case "$V" in
    plain)  mkcfg plain  "SessionPoolSize: 20" ;;
    mpt)    mkcfg mpt    "SessionBackedByMPT: true" ;;
    exp)    mkcfg exp    "SessionExpansionEnabled: true" ;;
    mptexp) mkcfg mptexp "SessionBackedByMPT: true;SessionExpansionEnabled: true" ;;
    oracle) mkcfg oracle "SessionPoolSize: 20"
            awk '/^  Oracle:/{o=1} o&&/Enabled: false/{sub("false","true");o=0} {print}' "$WORK/cfg-oracle.yml" > "$WORK/cfg-oracle.tmp" && mv "$WORK/cfg-oracle.tmp" "$WORK/cfg-oracle.yml" ;;
    *) echo "unknown variant $V"; exit 1 ;;
  esac
  echo "== 2. Node: $V ($(grep -E 'Session(BackedByMPT|ExpansionEnabled|PoolSize)' "$WORK/cfg-$V.yml" | xargs))"
  neo-go node --config-file "$WORK/cfg-$V.yml" >"$WORK/node-$V.log" 2>&1 &
  NODE_PID=$!
  for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
  rpc getversion '[]' | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print('    node',r['useragent'],'msperblock',r['protocol']['msperblock'],'hardforks',[h['name'] for h in r['protocol'].get('hardforks',[])])" 2>/dev/null \
    && pass "node up" || { fail "node did not start"; tail -20 "$WORK/node-$V.log"; stop_node; continue; }

  neo-go wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$COM" --to "$OWN" --token GAS --amount 1000 --force --await >"$WORK/fund-$V.log" 2>&1
  [ "$(vmstate "$WORK/fund-$V.log")" = HALT ] && pass "fund deployer 1000 GAS from committee" || { fail "fund"; tail -5 "$WORK/fund-$V.log"; }

  if [ "$V" = plain ]; then
    H="$(deploy "$WORK/MyContract.nef" "$WORK/MyContract.manifest.json" "$WORK/d1.log")"
    if [ -n "$H" ]; then
      pass "deploy Go starter → 0x$H"
      OWNER_HEX="$(neo-go contract testinvokefunction -r "$R" "$H" owner | python3 -c "import json,sys,base64;s=json.load(sys.stdin)['stack'][0];print(s['type'],base64.b64decode(s['value']).hex())")"
      OWN_HEX="$(python3 -c "
A='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';n=0
for c in '$OWN': n=n*58+A.index(c)
print(n.to_bytes(25,'big')[1:21].hex())")"
      [ "$OWNER_HEX" = "Buffer $OWN_HEX" ] && pass "owner() == deployer (G53; returned as $OWNER_HEX → Buffer, G62)" || fail "owner() = $OWNER_HEX, expected Buffer $OWN_HEX"
      B0="$(neo-go contract testinvokefunction -r "$R" "$H" balanceOf "$COM" | python3 -c "import json,sys;s=json.load(sys.stdin)['stack'][0];print(s['type'],s['value'])")"
      [ "$B0" = "Integer 0" ] && pass "balanceOf(unknown) = Integer 0 (G51 nil check)" || fail "balanceOf(unknown) = $B0"
      [ "$(invoke "$WORK/m1.log" "$OWN" "$H" mint "$COM" 10)" = HALT ] && pass "mint 10 by owner → HALT" || fail "mint by owner"
      B1="$(neo-go contract testinvokefunction -r "$R" "$H" balanceOf "$COM" | python3 -c "import json,sys;s=json.load(sys.stdin)['stack'][0];print(s['type'],s['value'])")"
      [ "$B1" = "Integer 10" ] && pass "balanceOf = 10" || fail "balanceOf after mint = $B1"
      [ "$(invoke "$WORK/m2.log" "$COM" "$H" mint "$COM" 10)" = FAULT ] && pass "mint by non-owner → FAULT ($(grep -o -m1 '"only owner"' "$WORK/m2.log" | head -1))" || fail "non-owner mint did not FAULT"
      for t in d1 m1; do
        TX="$(grep -Eo '^[0-9a-f]{64}' "$WORK/$t.log" | head -1)"
        rpc getapplicationlog "[\"$TX\"]" | python3 -c "import json,sys;e=json.load(sys.stdin)['result']['executions'][0];print('    gas $t (genesis policy, ExecFeeFactor 30):',int(e['gasconsumed'])/1e8)"
      done
    else fail "deploy Go starter"; tail -5 "$WORK/d1.log"; fi
  fi

  if [ "$V" = oracle ]; then
    ORA=fe924b7cfe89ddd271abaf7210a80a7e11178758; ROLES=49cf4e5378ffcd4dec034fd98a174c5491e395e2
    NODEKEY=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2   # public key of $OWN (StandbyCommittee in the config)
    [ "$(invoke "$WORK/role.log" "$COM" "$ROLES" designateAsRole 8 '[' "key:$NODEKEY" ']')" = HALT ] && pass "designateAsRole(Oracle=8, [node key]) signed by committee" || { fail "designate"; tail -3 "$WORK/role.log"; }
    O="$(deploy "$WORK/oracle.nef" "$WORK/oracle.manifest.json" "$WORK/do.log")"
    [ -n "$O" ] && pass "deploy oracle probe → 0x$O" || { fail "deploy oracle probe"; tail -5 "$WORK/do.log"; stop_node; continue; }
    URL=https://api.github.com/repos/nspcc-dev/neo-go
    echo "    oracle price: $(neo-go contract testinvokefunction -r "$R" $ORA getPrice | python3 -c "import json,sys;print(int(json.load(sys.stdin)['stack'][0]['value'])/1e8,'GAS')")"
    expect_fault() {  # label expected-text method args...
      local label="$1" want="$2"; shift 2
      local out; out="$(neo-go contract testinvokefunction -r "$R" "$O" "$@" 2>&1)"   # not piped into grep -q: SIGPIPE + pipefail
      if printf '%s' "$out" | grep -q "$want"; then pass "$label → FAULT '$want' (G54)"; else fail "$label did not FAULT with '$want'"; fi
    }
    expect_fault "gasForResponse 0.09999999 GAS" "not enough gas for response" request "string:$URL" 'string:$.name' 9999999
    expect_fault "callback name '_cb'" "disallowed callback method" requestWithCallback "string:$URL" string:_cb
    expect_fault "URL of 257 bytes" "some of the arguments are invalid" request "string:https://example.com/$(printf 'a%.0s' $(seq 1 237))" 'string:$.x' 10000000
    expect_fault "callback called by a user" "only oracle" onOracleResponse string:x string:y 0 bytes:00
    last() { neo-go contract testinvokefunction -r "$R" "$O" last | python3 -c "
import json,sys,base64;v=json.load(sys.stdin)['stack'][0]['value']
print(None if v[1]['type']=='Any' else base64.b64decode(v[1]['value']).decode())"; }
    # 1) minimum gasForResponse: the response tx pays its network fee out of it, the callback stores ~100 bytes → FAULT
    [ "$(invoke "$WORK/or1.log" "$OWN" "$O" request "string:$URL" 'string:$.name' 10000000)" = HALT ] && pass "request with gasForResponse 0.1 GAS → HALT" || fail "request 1"
    for i in $(seq 1 30); do grep -q "GAS limit exceeded" "$WORK/node-$V.log" && break; sleep 1; done
    RTX="$(grep "contract invocation failed" "$WORK/node-$V.log" | grep "GAS limit exceeded" | grep -Eo '"tx": "[0-9a-f]{64}"' | grep -Eo '[0-9a-f]{64}' | tail -1)"
    if [ -n "$RTX" ]; then
      rpc getrawtransaction "[\"$RTX\",true]" | python3 -c "
import json,sys,base64;t=json.load(sys.stdin)['result'];a=[x for x in t['attributes'] if x['type']=='OracleResponse'][0]
print('    response tx', '$RTX'[:16]+'…', 'sysfee', int(t['sysfee'])/1e8, '+ netfee', int(t['netfee'])/1e8, '=', (int(t['sysfee'])+int(t['netfee']))/1e8, 'GAS | code', a['code'], '| result', base64.b64decode(a['result']).decode())"
      [ "$(last)" = None ] && pass "0.1 GAS: response tx FAULTs (GAS limit exceeded), callback never stored anything (G72)" || fail "callback unexpectedly stored a result"
    else fail "no FAULTed response tx seen within 30 s (oracle couldn't fetch? see $WORK/node-$V.log)"; fi
    # 2) 1 GAS: callback runs
    [ "$(invoke "$WORK/or2.log" "$OWN" "$O" request "string:$URL" 'string:$.name' 100000000)" = HALT ] && pass "request with gasForResponse 1 GAS → HALT" || fail "request 2"
    GOT=None; for i in $(seq 1 30); do GOT="$(last)"; [ "$GOT" != None ] && break; sleep 1; done
    [ "$GOT" = '["neo-go"]' ] && pass "callback stored result '$GOT' after ~${i}s (JSONPath output as a JSON array, G55)" || fail "callback result = $GOT"
    # 3) CheckWitness(request sender) inside the callback, by the request tx's signer scope (G74)
    witness() { neo-go contract testinvokefunction -r "$R" "$O" last | python3 -c "
import json,sys,base64;w=json.load(sys.stdin)['stack'][0]['value'][4]
print(int.from_bytes(base64.b64decode(w['value']),'little') if w['type']=='ByteString' else w.get('value'))"; }
    W0="$(witness)"; [ "$W0" = 0 ] && pass "CalledByEntry request: CheckWitness(sender) in callback = false" || fail "CalledByEntry: witness = $W0"
    GASH=0xd2a4cff31913016155e38e474a2c06d08be276cf
    for sc in "Global:1" "CustomContracts:0x$O:1" "CustomContracts:$GASH:0" "None:0"; do
      want="${sc##*:}"; scope="${sc%:*}"
      SCOPE="$scope" invoke "$WORK/or-w.log" "$OWN" "$O" request "string:$URL" 'string:$.name' 100000000 >/dev/null
      # request() deletes the stored witness, so wait until the callback writes a new one
      GOTW=None; for i in $(seq 1 30); do sleep 1; GOTW="$(witness)"; [ "$GOTW" != None ] && break; done
      label="$scope"; [ "$scope" = "CustomContracts:$GASH" ] && label="CustomContracts:GAS (not the probe)"
      [ "$GOTW" = "$want" ] && pass "$label request: CheckWitness(sender) in callback = $([ "$want" = 1 ] && echo true || echo false)" || fail "$label: witness = $GOTW, expected $want"
    done
    stop_node; continue
  fi

  P="$(deploy "$WORK/probe.nef" "$WORK/probe.manifest.json" "$WORK/dp-$V.log")"
  if [ -z "$P" ]; then fail "deploy probe"; tail -5 "$WORK/dp-$V.log"; stop_node; continue; fi
  [ "$(invoke "$WORK/fill-$V.log" "$OWN" "$P" fill $ITEMS)" = HALT ] && pass "probe 0x$P: $ITEMS items stored" || fail "fill"
  FIRST="$(rpc invokefunction "[\"0x$P\",\"items\",[]]" | python3 -c "
import json,sys;r=json.load(sys.stdin)['result'];s=r['stack'][0] if r.get('stack') else {}
print('session' if r.get('session') else 'no-session', s.get('type'), 'id' if s.get('id') else 'no-id', 'inline', len(s.get('iterator') or []), 'truncated', s.get('truncated'))")"
  echo "    invokefunction items → $FIRST"
  for mode in session vm auto; do
    to 60 python3 "$REPO/templates/n3-rpc-iterator-client/iterate.py" "$R" "0x$P" items --mode "$mode" --page $PAGE >"$WORK/it-$V-$mode.out" 2>"$WORK/it-$V-$mode.err"; rc=$?
    RES="$(python3 -c "
import json,sys
ls=[l for l in open('$WORK/it-$V-$mode.out').read().splitlines() if l.startswith('[')]
v=[x['value'] for x in json.loads(ls[-1])] if ls else []
print(len(v), len(set(v)))" 2>/dev/null)"
    set -- $RES
    if [ $rc = 0 ] && [ "${1:-0}" = $ITEMS ] && [ "${2:-0}" = $ITEMS ]; then pass "iterate --mode $mode: $1 items, $2 distinct"
    else fail "iterate --mode $mode: exit $rc, items ${1:-?}, distinct ${2:-?} ($(tail -1 "$WORK/it-$V-$mode.err" | cut -c1-160))"; fi
  done
  stop_node
done

echo
echo "work dir: $WORK"
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
exit "$FAILED"
