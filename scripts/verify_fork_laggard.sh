#!/usr/bin/env bash
# What does an N3 node that wasn't upgraded do after a hardfork? One neo-cli 3.11.x node (v3.11.6 by default) produces blocks across
# HF_Huyao (height $FORK); a neo-cli 3.10.2 node, which doesn't know the fork, follows it over P2P.
# Compared before and after the fork: height, block hashes, a GAS transfer's result on each node, balances, strLen.
# Local chain only. Signs with NeoGo's public privnet test wallet (wallet1_solo.json); no keys created or printed.
# Needs: the two neo-cli builds made by scripts/verify_neo311.sh (NEO311_CACHE, run that first), .NET, neo-go, python3.
# Ports: PORT (default 21342, RPC of the producer), +1 its P2P, +2 / +3 the follower.   Usage: bash scripts/verify_fork_laggard.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/laggard.XXXXXX")}"; mkdir -p "$WORK"
CACHE="${NEO311_CACHE:-${TMPDIR:-/tmp}/neo311-cache}"; FORK="${FORK:-25}"; PORT="${PORT:-21342}"
export PATH="$PATH:$HOME/go/bin" DOTNET_ROLL_FORWARD=Major DOTNET_CLI_TELEMETRY_OPTOUT=1
NEW="http://127.0.0.1:$PORT"; OLD="http://127.0.0.1:$((PORT + 2))"
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn; COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP; DST=NXCS6rAgYY2ofNJiZFinQrKkffub6RYfcd
PUB=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2
GASH=0xd2a4cff31913016155e38e474a2c06d08be276cf; STDLIB=0xacce6fd80d44e1796aa0c2c625e9e4e0ce39efc0
FAILED=0; PIDS=()
pass() { printf "  ✅ %s\n" "$1"; }; fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
cleanup() { stop_pids ${PIDS[@]+"${PIDS[@]}"}; }   # neo-cli --background ignores SIGTERM
trap cleanup EXIT
rpc() { curl -s -m 5 "$1" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\",\"params\":$3}"; }
js() { python3 -c 'import json,sys
try: print(eval(sys.argv[1], {"r": json.load(sys.stdin)["result"]}))
except Exception as e: print("ERR")' "$1"; }
height() { rpc "$1" getblockcount '[]' | js 'r-1'; }
waitfor() { local t0=$SECONDS; while (( SECONDS - t0 < $1 )); do eval "$2" && return 0; sleep 0.3; done; return 1; }
atleast() { local h; h="$(height "$1")"; [[ "$h" =~ ^[0-9]+$ ]] && [ "$h" -ge "$2" ]; }

echo "== 0. Builds"
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
for b in v310 v311; do [ -f "$CACHE/$b/cli/neo-cli.dll" ] || { echo "  ❌ $CACHE/$b missing: run scripts/verify_neo311.sh first"; exit 1; }; echo "    $b: $(cat "$CACHE/$b/plugins-ok")"; done
NEWV="$(grep -Eo "Neo [0-9.]+" "$CACHE/v311/plugins-ok" | tail -1 | cut -d" " -f2)"   # for the labels
for p in 0 1 2 3; do nc -z 127.0.0.1 $((PORT + p)) 2>/dev/null && { echo "  ❌ port $((PORT + p)) in use (set PORT)"; exit 1; }; done
cp "$MOD/.docker/wallets/wallet1_solo.json" "$WORK/wallet.json" && chmod u+w "$WORK/wallet.json"
printf 'Path: "%s/wallet.json"\nPassword: "one"\n' "$WORK" >"$WORK/wc.yml"

node() {  # name build rpc-port p2p-port active-wallet seeds extra-fork
  local d="$WORK/$1"; rm -rf "$d"; cp -R "$CACHE/$2/cli" "$d"
  python3 - "$d" "$3" "$4" "$5" "$6" "$7" "$WORK/wallet.json" "$PUB" <<'PY'
import json, sys
d, rpc, p2p, active, seeds, fork, wallet, pub = sys.argv[1:]
p = d + "/Plugins/RpcServer/RpcServer.json"; c = json.load(open(p)); s = c["PluginConfiguration"]["Servers"][0]
s.update({"Port": int(rpc), "BindAddress": "127.0.0.1", "MaxGasInvoke": 200, "MaxFee": 20}); c["PluginConfiguration"]["Servers"] = [s]; json.dump(c, open(p, "w"))
p = d + "/Plugins/ApplicationLogs/ApplicationLogs.json"; c = json.load(open(p)); c["PluginConfiguration"]["Path"] = d + "/AppLogs_{0}"; json.dump(c, open(p, "w"))
forks = {"HF_" + n: 0 for n in "Aspidochelone Basilisk Cockatrice Domovoi Echidna Faun Gorgon".split()}
if fork: forks["HF_Huyao"] = int(fork)
json.dump({"ApplicationConfiguration": {"Logger": {"Path": "Logs", "ConsoleOutput": True, "Active": True},
  "Storage": {"Engine": "MemoryStore", "Path": "Data_{0}"},
  "P2P": {"Port": int(p2p), "EnableCompression": True, "MinDesiredConnections": 1, "MaxConnections": 10, "MaxKnownHashes": 1000, "MaxConnectionsPerAddress": 3},
  "UnlockWallet": {"Path": wallet, "Password": "one", "IsActive": active == "yes"},
  "Contracts": {"NeoNameService": "0x50ac1c37690cc2cfc594472833cf57505d5f46de"}, "Plugins": {"DownloadUrl": "https://127.0.0.1:1/none"}},
 "ProtocolConfiguration": {"Network": 56799, "AddressVersion": 53, "MillisecondsPerBlock": 1000, "MaxTransactionsPerBlock": 512,
  "MemoryPoolMaxTransactions": 50000, "MaxTraceableBlocks": 2102400, "Hardforks": forks, "InitialGasDistribution": 5200000000000000,
  "ValidatorsCount": 1, "StandbyCommittee": [pub], "SeedList": [x for x in seeds.split(",") if x]}}, open(d + "/config.json", "w"), indent=1)
PY
  [ "$5" = yes ] || rm -rf "$d/Plugins/DBFTPlugin"
  ( cd "$d" && exec dotnet neo-cli.dll --background </dev/null ) >"$WORK/$1.log" 2>&1 & PIDS+=($!)
}
echo "== 1. Nodes"
node new v311 "$PORT" $((PORT + 1)) yes "" "$FORK"
waitfor 60 'atleast "$NEW" 1' || { fail "producer did not start"; tail -20 "$WORK/new.log"; exit 1; }
node old v310 $((PORT + 2)) $((PORT + 3)) no "127.0.0.1:$((PORT + 1))" ""
waitfor 60 'atleast "$OLD" 1' || { fail "follower did not sync"; tail -20 "$WORK/old.log"; exit 1; }
for u in "$NEW" "$OLD"; do echo "    $u $(rpc "$u" getversion '[]' | js 'r["useragent"], [h["name"]+"@"+str(h["blockheight"]) for h in r["protocol"]["hardforks"]][-1]')"; done

send() {  # name: 1 GAS transfer, fees estimated by the producer; prints the txid
  neo-go contract invokefunction -r "$NEW" --wallet-config "$WORK/wc.yml" -a "$1" --force --await "$GASH" transfer "$1" "$2" "$3" any -- "$1:CalledByEntry" >"$WORK/$4.log" 2>&1
  grep -Eo '[0-9a-f]{64}' "$WORK/$4.log" | head -1; }
applog() { rpc "$1" getapplicationlog "[\"$2\"]" | js '(lambda e: e["vmstate"]+" gas="+str(e["gasconsumed"])+" "+str(e.get("exception") or ""))(r["executions"][0])'; }
bal() { rpc "$1" invokefunction "[\"$GASH\",\"balanceOf\",[{\"type\":\"Hash160\",\"value\":\"$2\"}]]" | js 'r["stack"][0]["value"]'; }
strlen() { rpc "$1" invokefunction "[\"$STDLIB\",\"strLen\",[{\"type\":\"String\",\"value\":\"e\\u0301\"}]]" | js 'r["stack"][0]["value"]+" at "+r["gasconsumed"]'; }
dsth() { rpc "$NEW" validateaddress "[\"$1\"]" >/dev/null; neo-go util convert "$1" 2>/dev/null | awk '/LE ScriptHash/{print $NF}' | head -1; }
compare() {  # label txid
  local h; h="$(height "$NEW")"; waitfor 10 "atleast '$OLD' $h"
  echo "    $1: heights new $(height "$NEW") / old $(height "$OLD"); block $h same hash: $([ "$(rpc "$NEW" getblockhash "[$h]" | js r)" = "$(rpc "$OLD" getblockhash "[$h]" | js r)" ] && echo yes || echo no)"
  NL="$(applog "$NEW" "$2")"; OL="$(applog "$OLD" "$2")"
  echo "      transfer 0x$2"; echo "        $NEWV: $NL"; echo "        3.10.2: $OL"
  NB="$(bal "$NEW" "$OWNH")"; OB="$(bal "$OLD" "$OWNH")"; echo "      sender's GAS balance: $NEWV $NB / 3.10.2 $OB"
  echo "      strLen(e + U+0301): $NEWV $(strlen "$NEW") / 3.10.2 $(strlen "$OLD")"
}
OWNH="0x$(python3 - "$OWN" <<'PY'
import sys
a="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"; n=0
for c in sys.argv[1]: n=n*58+a.index(c)
print(n.to_bytes(25,"big")[1:21][::-1].hex())
PY
)"
echo "== 2. Before the fork (Huyao at $FORK)"
F="$(send "$COM" "$OWN" 100000000000 fund)"; waitfor 10 '[[ "$(applog "$NEW" "$F")" == HALT* ]]' && pass "sender funded" || { fail "fund"; cat "$WORK/fund.log"; exit 1; }
T1="$(send "$OWN" "$COM" 100000000 before)"; compare before "$T1"
[ "$(height "$NEW")" -lt "$FORK" ] || { fail "the fork height passed too early (raise FORK)"; exit 1; }
[[ "$NL" == HALT* && "$NL" == "$OL" && "$NB" = "$OB" ]] && pass "same result, gas and balance on both nodes" || fail "nodes differ before the fork"
echo "== 3. After the fork"
waitfor $((FORK + 30)) "atleast '$NEW' $((FORK + 2))" || fail "fork height not reached"
T2="$(send "$OWN" "$COM" 100000000 after)"; compare after "$T2"
[[ "$NL" == HALT* && "$OL" == FAULT* ]] && pass "same tx, same block hash: $NEWV says HALT, 3.10.2 says FAULT" || fail "expected HALT / FAULT"
[ "$NB" != "$OB" ] && pass "balances differ" || fail "balances equal"
# The other direction: the old node kept the sender's GAS, so a transfer of more than the sender really has goes through there.
events() { rpc "$1" getapplicationlog "[\"$2\"]" | js 'str(r["executions"][0]["vmstate"])+" "+str(len([n for n in r["executions"][0]["notifications"] if n["eventname"]=="Transfer"]))+" Transfer event(s), returned "+str(r["executions"][0]["stack"][0]["value"] if r["executions"][0]["stack"] else None)'; }
neo-go contract invokefunction -r "$NEW" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --await --sysgas 0.2 "$GASH" transfer "$OWN" "$COM" "$NB" any -- "$OWN:CalledByEntry" >"$WORK/fake.log" 2>&1
T3="$(grep -Eo '[0-9a-f]{64}' "$WORK/fake.log" | head -1)"; waitfor 10 '[ "$(events "$OLD" "$T3")" != ERR ]'
NE="$(events "$NEW" "$T3")"; OE="$(events "$OLD" "$T3")"
echo "    transfer of $NB (more than the sender has after the fee), 0x$T3"; echo "        $NEWV: $NE"; echo "        3.10.2: $OE"
[[ "$NE" == *" 0 Transfer"*"returned False" && "$OE" == "HALT 1 Transfer"*"returned True" ]] && pass "a deposit that never happened shows as HALT, true, with a Transfer event on 3.10.2" || fail "expected no transfer on $NEWV and one on 3.10.2"
H1="$(height "$OLD")"; waitfor 15 "atleast '$OLD' $((H1 + 3))" && pass "3.10.2 keeps following: $H1 → $(height "$OLD")" || fail "3.10.2 stopped at $H1 (new at $(height "$NEW"))"
W="$(grep -ciE 'warn|error|fail|exception' "$WORK/old.log")"; [ "$W" = 0 ] && pass "nothing in the 3.10.2 log says so" || { fail "3.10.2 log has $W warning line(s)"; grep -iE 'warn|error|fail|exception' "$WORK/old.log" | tail -5 | cut -c1-200; }
echo "    sendrawtransaction to 3.10.2 of a tx priced by $NEWV:"
neo-go contract invokefunction -r "$NEW" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --out "$WORK/raw.json" "$GASH" transfer "$OWN" "$COM" 100000000 any -- "$OWN:CalledByEntry" >"$WORK/raw.log" 2>&1
SENT="$([ -f "$WORK/raw.json" ] && neo-go wallet sign --wallet-config "$WORK/wc.yml" -a "$OWN" --in "$WORK/raw.json" -r "$OLD" 2>&1 | tail -2 | cut -c1-300)"
[[ "$SENT" == *InsufficientFunds* ]] && pass "refused: $SENT" || fail "expected InsufficientFunds: $SENT"
echo; [ "$FAILED" = 0 ] && echo "RESULT: ALL STEPS PASSED" || echo "RESULT: SOME STEPS FAILED"; echo "Work folder: $WORK"; exit $FAILED
