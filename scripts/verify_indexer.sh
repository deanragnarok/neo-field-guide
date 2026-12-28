#!/usr/bin/env bash
# Token transfer indexer (templates/indexer-transfers) end to end on local chains:
#   0 tools → 1 unit tests
#   2 N3, NeoGo privnet (WebSocket on): GAS transfers, a FAULTed tx that raised a Transfer before failing,
#     follow mode driven by the WebSocket (`block_added`, polling only every 60 s), API, SIGKILL + transfers
#     while down + restart (catch-up, no duplicates), the two read paths (getblocknotifications vs app logs)
#     give identical rows, outflow alerts (--watch: total limit, distinct-senders limit, alert file, restart,
#     payout guard refusing while an alert is open or the indexer is dead)
#   3 Neo X, Anvil (finalized = latest − 2 with --slots-in-an-epoch 1): ERC-20 from templates/neox-foundry-erc20,
#     follow mode on eth_subscribe newHeads, only finalized blocks indexed, a node that refuses ranges > 5
#     blocks (proxy) still yields every transfer, SIGKILL + restart, a reorg below the stored tip → the
#     indexer stops (exit 3) instead of mixing chains; native GAS of watched accounts (--contract native): own
#     transfers, a contract paying out with no tx of its own, the same while the indexer is down
# Local chains only; Anvil's public unlocked dev accounts and NeoGo's public test wallet; no keys read or printed.
# Logs, databases and API dumps go to the work folder ($OUT_DIR or a temp folder).
# Needs: Node ≥ 22.13, neo-go + module source, Foundry (anvil/forge/cast), sqlite3, curl.
# Ports: $NEOGO_RPC_PORT (30333; P2P = port − 10000), $ANVIL_PORT (8545), API 18801–18806, proxy 18810.
# Usage: bash scripts/verify_indexer.sh [n3] [neox]   (default both)
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$REPO/templates/indexer-transfers"
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/indexer.XXXXXX")}"; mkdir -p "$WORK"
export PATH="$PATH:$HOME/go/bin:$HOME/.foundry/bin"
PARTS=("$@"); [ ${#PARTS[@]} -eq 0 ] && PARTS=(n3 neox)
PORT="${NEOGO_RPC_PORT:-30333}"; P2P=$((PORT - 10000)); APORT="${ANVIL_PORT:-8545}"
FAILED=0; PIDS=()
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
check() { if eval "$2"; then pass "$1"; else fail "$1 ($3)"; fi; }
cleanup() { stop_pids ${PIDS[@]+"${PIDS[@]}"}; }
trap cleanup EXIT
api() { curl -s -m 5 "http://127.0.0.1:$1$2"; }
jget() { python3 -c "import json,sys;d=json.load(sys.stdin);print(eval(sys.argv[1]))" "$@"; }
waitfor() {  # seconds, condition
  local t0=$SECONDS; while (( SECONDS - t0 < $1 )); do eval "$2" && return 0; sleep 0.25; done; return 1; }
IDX=(node "$TPL/indexer.mjs")

echo "== 0. Tools"
node -e 'require("node:sqlite")' 2>/dev/null || { echo "  ❌ Node without node:sqlite (need ≥ 22.13)"; exit 1; }
pass "node $(node --version) (node:sqlite $(node -p 'new (require("node:sqlite").DatabaseSync)(":memory:").prepare("select sqlite_version() v").get().v')) | work $WORK"

echo "== 1. Unit tests"
( cd "$TPL" && node --test test/*.test.mjs ) >"$WORK/unit.log" 2>&1
grep -q '^ℹ fail 0' "$WORK/unit.log" && pass "$(grep -E '^ℹ pass' "$WORK/unit.log" | sed 's/ℹ //') (decoders, range halving, DB)" || { fail "unit tests"; grep -B2 -A8 'not ok' "$WORK/unit.log" | head -30; }

# ------------------------------------------------------------------ N3
if [[ " ${PARTS[*]} " == *" n3 "* ]]; then
echo "== 2. N3: NeoGo privnet"
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source missing"; exit 1; }
R="http://127.0.0.1:$PORT"
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port $PORT in use (NEOGO_RPC_PORT)"; exit 1; fi
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn; COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP
GAS=0xd2a4cff31913016155e38e474a2c06d08be276cf
POLICY_ADDR=NXCS6rAgYY2ofNJiZFinQrKkffub6RYfcd   # native PolicyContract: a contract without onNEP17Payment
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e "s#- \":30333\"#- \"127.0.0.1:$PORT\"#" -e "s#- \":20333\" #- \"127.0.0.1:$P2P\" #" -e 's#- ":20001"#- "127.0.0.1:20902"#' \
    "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/neogo.yml"
neo-go node --config-file "$WORK/neogo.yml" >"$WORK/neogo.log" 2>&1 & PIDS+=($!)
waitfor 30 'curl -s -m 1 -X POST "$R" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getblockcount\",\"params\":[]}" | grep -q result' && pass "NeoGo $(basename "$MOD" | sed 's/.*@//') privnet on :$PORT (WebSocket /ws)" || { fail "node"; tail "$WORK/neogo.log"; exit 1; }
gasx() {  # log from to amount → HALT/FAULT
  neo-go wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$1" --to "$2" --token GAS --amount "$3" --force --await >"$WORK/$4.log" 2>&1
  grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$WORK/$4.log" | awk '{print $2}'; }
DB="$WORK/n3.db"
"${IDX[@]}" --chain n3 --rpc "$R" --ws "ws://127.0.0.1:$PORT/ws" --contract $GAS --from 0 --db "$DB" --port 18801 --poll 60 >"$WORK/idx-n3-1.log" 2>&1 & IPID=$!; PIDS+=($IPID)
waitfor 15 '[ "$(api 18801 /status | jget "d[\"lag\"]" 2>/dev/null)" = 0 ]' && pass "indexer caught up from block 0 ($(api 18801 /status | jget 'd["transfers"]') GAS transfers at genesis/fees), WebSocket: $(grep -c 'subscribed block_added' "$WORK/idx-n3-1.log")" || fail "initial catch-up"
check "fund owner from committee (1000 GAS)" '[ "$(gasx $COM $OWN 1000 t0)" = HALT ]' "see t0.log"
for a in 1 2 3; do gasx $OWN $COM $a t$a >/dev/null; done
T3=$SECONDS
waitfor 10 '[ "$(api 18801 "/transfers?address=$COM&limit=500" | jget "len([x for x in d if x[\"from\"]==\"$OWN\" and x[\"to\"]==\"$COM\"])")" = 3 ]' \
  && pass "3 transfers owner→committee visible in /transfers within $((SECONDS - T3)) s of the last --await (poll every 60 s → WebSocket signal)" || fail "transfers not indexed via WebSocket"
# FAULTed tx that emitted Transfer before failing (recipient contract has no onNEP17Payment)
# `wallet nep17 transfer` refuses a tx whose test run FAULTs; `contract invokefunction --force` sends it anyway
neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a $OWN --force --await $GAS transfer \
  "hash160:$OWN" "hash160:$POLICY_ADDR" 700000000 any -- "$OWN:CalledByEntry" >"$WORK/tf.log" 2>&1
FTX="$(grep -Eo '^[0-9a-f]{64}' "$WORK/tf.log" | head -1)"
if [ -n "$FTX" ]; then
  curl -s -X POST "$R" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getapplicationlog\",\"params\":[\"$FTX\"]}" >"$WORK/fault-applog.json"
  read -r FST FN <<<"$(jget 'd["result"]["executions"][0]["vmstate"]+" "+str(len([n for n in d["result"]["executions"][0]["notifications"] if n["eventname"]=="Transfer"]))' <"$WORK/fault-applog.json")"
  echo "    FAULTed tx 0x$FTX: vmstate $FST, Transfer notifications still in its app log: $FN ($(jget 'd["result"]["executions"][0]["exception"][:70]' <"$WORK/fault-applog.json"))"
  sleep 2
  check "FAULTed transfer (7 GAS to a contract without onNEP17Payment) not indexed" '[ "$FST" = FAULT ] && [ "$(api 18801 "/transfers?address=$POLICY_ADDR" | jget "len(d)")" = 0 ]' "indexed"
else fail "FAULT tx not sent ($(tail -2 "$WORK/tf.log"))"; fi
kill -9 $IPID; wait $IPID 2>/dev/null
for a in 4 5; do gasx $OWN $COM $a t$a >/dev/null; done
"${IDX[@]}" --chain n3 --rpc "$R" --ws "ws://127.0.0.1:$PORT/ws" --contract $GAS --from 0 --db "$DB" --port 18801 --poll 60 >"$WORK/idx-n3-2.log" 2>&1 & IPID=$!; PIDS+=($IPID)
waitfor 15 '[ "$(api 18801 /status | jget "d[\"lag\"]" 2>/dev/null)" = 0 ]' && pass "SIGKILL, 2 transfers while down, restart: $(head -1 "$WORK/idx-n3-2.log" | cut -c26-)" || fail "restart catch-up"
check "after restart: 5 owner→committee transfers, no duplicates" '[ "$(sqlite3 "$DB" "select count(*) from transfers where from_addr=\"$OWN\" and to_addr=\"$COM\"")" = 5 ] && [ "$(sqlite3 "$DB" "select count(*)-count(distinct tx||idx) from transfers")" = 0 ]' "$(sqlite3 "$DB" "select amount from transfers where from_addr='$OWN'")"
api 18801 "/transfers?address=$OWN&limit=3" >"$WORK/api-n3.json"; api 18801 /status >"$WORK/status-n3.json"
check "API: /transfers newest first, amounts as strings, block time" 'jget "d[0][\"block\"]>=d[-1][\"block\"] and isinstance(d[0][\"amount\"],str) and d[0][\"time\"]>1.7e9" <"$WORK/api-n3.json" | grep -q True' "$(head -c 300 "$WORK/api-n3.json")"
PAGES="$(python3 - "$OWN" <<'PYEOF'
import json, sys, urllib.request
own = sys.argv[1]
import urllib.parse
get = lambda q: json.load(urllib.request.urlopen(f"http://127.0.0.1:18801/transfers?address={own}&" + urllib.parse.urlencode(q)))
whole = [r["cursor"] for r in get({"limit": 500})]
def walk(key):
    seen, before = [], ""
    while True:
        page = get({"limit": 2, "before": before})
        if not page: return seen
        seen += [r["cursor"] for r in page]; before = page[-1][key]
print(len(whole), len(walk("cursor")), len(set(walk("cursor"))), len(walk("block")), walk("cursor") == whole)
PYEOF
)"
read -r PW PC PCU PB PEQ <<<"$PAGES"
echo "    paging 2 rows at a time: $PW rows in one call; by cursor $PC ($PCU distinct); by bare block number $PB"
check "API paging by row cursor returns every row once, in order (2 per page; a page ends inside a block)" '[ "$PEQ" = True ] && [ "$PCU" = "$PW" ] && [ "$PB" -lt "$PW" ]' "$PAGES"
kill $IPID; wait $IPID 2>/dev/null
TOP=$(sqlite3 "$DB" "select next-1 from cursor")
"${IDX[@]}" --chain n3 --rpc "$R" --contract $GAS --from 0 --to "$TOP" --read applog --db "$WORK/n3-applog.db" --quiet
Q="select block,tx,idx,from_addr,to_addr,amount from transfers where block<=$TOP order by block,tx,idx"
check "getblocknotifications path = getapplicationlog path ($(sqlite3 "$DB" "select count(*) from transfers where block<=$TOP") rows, blocks 0–$TOP)" '[ "$(sqlite3 "$DB" "$Q" | shasum)" = "$(sqlite3 "$WORK/n3-applog.db" "$Q" | shasum)" ]' "differ"
# Outflow alert (--watch): live, from the current height. A: owner's total over 10 GAS; B: more than 1 distinct
# watched sender. Then SIGKILL A, remove its alert file, restart: the window is rebuilt from the DB and fires again.
H=$(curl -s -X POST "$R" -d '{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}' | jget 'd["result"]')   # next block: nothing sent before the watch counts
AF="$WORK/alert-a.json"; rm -f "$AF"
WA=(--chain n3 --rpc "$R" --contract $GAS --from "$H" --db "$WORK/watch-a.db" --port 18803 --poll 1 --watch $OWN --alert-window 100 --alert-max-out 1000000000 --alert-file "$AF")
echo "$OWN" >"$WORK/watch-b.txt"; rm -f "$WORK/alert-b.json"
"${IDX[@]}" --chain n3 --rpc "$R" --contract $GAS --from "$H" --db "$WORK/watch-z.db" --watch $OWN --alert-window 100 --alert-max-out 1 >"$WORK/idx-watch-z.log" 2>&1; RC=$?
check "--watch without --alert-file is refused" '[ $RC = 2 ] && grep -q "needs --alert-file" "$WORK/idx-watch-z.log"' "rc $RC"
"${IDX[@]}" "${WA[@]}" >"$WORK/idx-watch-a.log" 2>&1 & WPA=$!; PIDS+=($WPA)
"${IDX[@]}" --chain n3 --rpc "$R" --contract $GAS --from "$H" --db "$WORK/watch-b.db" --port 18804 --poll 1 --watch-file "$WORK/watch-b.txt" --alert-window 100 --alert-max-senders 1 --alert-file "$WORK/alert-b.json" >"$WORK/idx-watch-b.log" 2>&1 & WPB=$!; PIDS+=($WPB)
waitfor 10 '[ "$(api 18803 /status | jget "d[\"lag\"]" 2>/dev/null)" = 0 ] && [ "$(api 18804 /status | jget "d[\"lag\"]" 2>/dev/null)" = 0 ]' || fail "watch indexers did not start"
gasx $OWN $COM 3 w1 >/dev/null; sleep 3
check "watch A: owner sent 3 GAS (+ fee burns), under the 10 GAS limit → no alert" '[ ! -e "$AF" ] && [ "$(api 18803 /status | jget "d[\"watch\"][\"firing\"]")" = False ]' "$(api 18803 /alerts)"
check "watch B: 1 watched sender, limit 1 → no alert" '[ "$(api 18804 /alerts | jget "len(d)")" = 0 ]' "$(api 18804 /alerts)"
gasx $OWN $COM 8 w2 >/dev/null
waitfor 10 '[ -e "$AF" ]' && check "watch A: +8 GAS → total over 10 GAS → alert file written, /alerts fire, stderr ALERT line ($(jget 'd["total"]' <"$AF") units, $(jget 'd["transfers"]' <"$AF") outflows incl. fee burns)" '[ "$(jget "d[\"kind\"]" <"$AF")" = fire ] && grep -q "ALERT fire" "$WORK/idx-watch-a.log" && [ "$(api 18803 /alerts | jget "d[-1][\"kind\"]")" = fire ]' "$(cat "$AF")" || fail "watch A: no alert after 11 GAS out"
GB="http://127.0.0.1:18804/status"; G1="$(node "$TPL/payout-guard.mjs" --from $OWN $GB)"; G2="$(node "$TPL/payout-guard.mjs" --from $COM $GB)"
check "payout guard: from a listed account \"$G1\", from an unlisted one \"${G2##*status: }\"" '[ "$G1" = "payouts allowed" ] && [[ "$G2" == STOPPED*"not on the watch list"* ]]' "$G1 / $G2"
: >"$WORK/watch-b.txt"; waitfor 10 '[ "$(api 18804 /status | jget "d[\"watch\"][\"stop\"]")" = True ]' && pass "watch list emptied while running → payouts stopped ($(api 18804 /status | jget 'd["watch"]["listError"]'))" || fail "empty watch list not noticed"
printf '%s\n%s  # added while running\n' "$OWN" "$COM" >"$WORK/watch-b.txt"
waitfor 10 '[ "$(api 18804 /status | jget "(d[\"watch\"][\"accounts\"], d[\"watch\"][\"stop\"])")" = "(2, False)" ]' && pass "account added to --watch-file while running → watched, payouts allowed again" || fail "watch list not read again"
gasx $COM $OWN 1 w3 >/dev/null
waitfor 10 '[ "$(api 18804 /alerts | jget "len(d)" 2>/dev/null)" = 1 ]' && check "watch B: committee sends too → 2 distinct watched senders → alert (senders $(api 18804 /alerts | jget 'd[0]["senders"]'))" '[ "$(api 18804 /alerts | jget "d[0][\"senders\"]")" = 2 ]' "$(api 18804 /alerts)" || fail "watch B: no senders alert ($(api 18804 /alerts))"
rm -f "$AF"; gasx $OWN $COM 1 w4 >/dev/null
waitfor 10 '[ -e "$AF" ]' && pass "watch A: alert file deleted while still over the limit, 1 more GAS out → file written again" || fail "watch A: file not rewritten during the drain"
GUARD="$(node "$TPL/payout-guard.mjs" http://127.0.0.1:18803/status)"; check "payout guard during the alert: $GUARD" '[[ "$GUARD" == STOPPED*"alert open"* ]]' "$GUARD"
kill -9 $WPA; wait $WPA 2>/dev/null; rm -f "$AF"
GUARD="$(node "$TPL/payout-guard.mjs" http://127.0.0.1:18803/status)"; check "payout guard with the indexer killed and the alert file deleted: still stopped" '[[ "$GUARD" == STOPPED*unreachable* ]]' "$GUARD"
"${IDX[@]}" "${WA[@]}" >"$WORK/idx-watch-a2.log" 2>&1 & WPA=$!; PIDS+=($WPA)
waitfor 10 '[ -e "$AF" ]' && pass "watch A after SIGKILL + restart: window rebuilt from the DB, alert fired again ($(grep -o 'ALERT fire.*' "$WORK/idx-watch-a2.log" | head -1))" || fail "watch A: no alert after restart"
kill $WPA $WPB 2>/dev/null; wait $WPA $WPB 2>/dev/null
kill "${PIDS[0]}" 2>/dev/null; wait "${PIDS[0]}" 2>/dev/null
fi

# ------------------------------------------------------------------ Neo X
if [[ " ${PARTS[*]} " == *" neox "* ]]; then
echo "== 3. Neo X: Anvil"
AR="http://127.0.0.1:$APORT"
if curl -s -m 1 "$AR" >/dev/null 2>&1; then echo "  ❌ port $APORT in use (ANVIL_PORT)"; exit 1; fi
DEV0=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266; DEV1=0x70997970C51812dc3A010C7d01b50e0d17dc79C8; DEV2=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
anvil --port "$APORT" --hardfork osaka --slots-in-an-epoch 1 >"$WORK/anvil.log" 2>&1 & APID=$!; PIDS+=($APID)
waitfor 15 'cast block-number --rpc-url "$AR" >/dev/null 2>&1' && pass "anvil $(anvil --version | head -1 | awk '{print $3}') on :$APORT, finalized = latest − 2" || { fail "anvil"; exit 1; }
cp -R "$REPO/templates/neox-foundry-erc20" "$WORK/erc20"
( cd "$WORK/erc20" && forge create src/MyToken.sol:MyToken --rpc-url "$AR" --unlocked --from $DEV0 --broadcast --constructor-args 1000000000000000000000 ) >"$WORK/deploy.log" 2>&1
TOK="$(grep -Eo 'Deployed to: 0x[0-9a-fA-F]{40}' "$WORK/deploy.log" | awk '{print $3}')"
[ -n "$TOK" ] && pass "MyToken → $TOK (mint 1000 to dev0)" || { fail "deploy"; tail "$WORK/deploy.log"; exit 1; }
send() { cast send "$TOK" 'transfer(address,uint256)' "$1" "$2" --rpc-url "$AR" --unlocked --from "$3" >/dev/null 2>&1; }
XDB="$WORK/neox.db"
"${IDX[@]}" --chain neox --rpc "$AR" --ws "ws://127.0.0.1:$APORT" --contract "$TOK" --from 0 --db "$XDB" --port 18802 --poll 60 >"$WORK/idx-x-1.log" 2>&1 & IPID=$!; PIDS+=($IPID)
waitfor 10 '[ "$(api 18802 /status | jget "d[\"transfers\"]" 2>/dev/null)" = 1 ]' || cast rpc anvil_mine 2 --rpc-url "$AR" >/dev/null
waitfor 10 '[ "$(api 18802 /status | jget "d[\"transfers\"]" 2>/dev/null)" = 1 ]' && pass "mint indexed (from = null)" || fail "mint not indexed ($(api 18802 /status))"
for i in 1 2 3; do send $DEV1 ${i}000 $DEV0; done
sleep 1
N_UNFIN="$(api 18802 /status | jget 'd["transfers"]')"
check "transfers in the last 2 (unfinalized) blocks not indexed yet ($N_UNFIN stored; head $(api 18802 /status | jget 'd["head"]'), latest $(cast block-number --rpc-url "$AR"))" '[ "$N_UNFIN" -lt 4 ]' "$N_UNFIN"
cast rpc anvil_mine 2 --rpc-url "$AR" >/dev/null; T3=$SECONDS
waitfor 10 '[ "$(api 18802 /status | jget "d[\"transfers\"]")" = 4 ]' && pass "after 2 more blocks all 3 transfers indexed within $((SECONDS - T3)) s (newHeads signal, poll 60 s)" || fail "not indexed after finality ($(api 18802 /status))"
kill -9 $IPID; wait $IPID 2>/dev/null
send $DEV2 5 $DEV1; cast rpc anvil_mine 20 --rpc-url "$AR" >/dev/null; send $DEV2 6 $DEV1; cast rpc anvil_mine 3 --rpc-url "$AR" >/dev/null
# restart through a proxy that refuses eth_getLogs ranges over 5 blocks (like capped providers)
node -e '
const http=require("http");const up=process.argv[1];
http.createServer(async(q,s)=>{let b="";for await(const c of q)b+=c;const j=JSON.parse(b);
 if(j.method==="eth_getLogs"){const f=j.params[0];const n=Number(f.toBlock)-Number(f.fromBlock)+1;
  if(n>5){s.writeHead(200,{"content-type":"application/json"});return s.end(JSON.stringify({jsonrpc:"2.0",id:j.id,error:{code:-32005,message:"query exceeds max block range 5"}}));}}
 const r=await fetch(up,{method:"POST",headers:{"content-type":"application/json"},body:b});s.writeHead(r.status,{"content-type":"application/json"});s.end(await r.text());
}).listen(18810,"127.0.0.1");' "$AR" & PIDS+=($!)
sleep 0.5
"${IDX[@]}" --chain neox --rpc http://127.0.0.1:18810 --contract "$TOK" --from 0 --db "$XDB" --port 18802 --poll 2 --chunk 50 >"$WORK/idx-x-2.log" 2>&1 & IPID=$!; PIDS+=($IPID)
waitfor 15 '[ "$(api 18802 /status | jget "d[\"lag\"]" 2>/dev/null)" = 0 ]' && pass "SIGKILL, 2 transfers while down, restart behind a 5-block getLogs cap: $(grep -c 'node refused' "$WORK/idx-x-2.log") refusal(s), chunk ended at $(grep -o 'chunk → [0-9]*' "$WORK/idx-x-2.log" | tail -1)" || fail "restart via capped proxy ($(api 18802 /status))"
check "6 transfers, none twice, dev2 received 5 + 6" '[ "$(sqlite3 "$XDB" "select count(*), count(distinct tx||idx) from transfers")" = "6|6" ] && [ "$(api 18802 "/transfers?address=$DEV2" | jget "sorted(int(x[\"amount\"]) for x in d)")" = "[5, 6]" ]' "$(sqlite3 "$XDB" "select count(*), count(distinct tx||idx) from transfers")"
kill $IPID; wait $IPID 2>/dev/null
# reorg below the stored tip: the indexer must refuse to continue
TIP=$(sqlite3 "$XDB" "select next-1 from cursor")
cast rpc anvil_reorg 4 '[]' --rpc-url "$AR" >"$WORK/reorg.log" 2>&1
NEWH=$(cast block "$TIP" -f hash --rpc-url "$AR"); OLDH=$(sqlite3 "$XDB" "select hash from blocks where number=$TIP")
echo "    anvil_reorg 4: block $TIP hash ${OLDH:0:12}… → ${NEWH:0:12}…"
"${IDX[@]}" --chain neox --rpc "$AR" --contract "$TOK" --from 0 --db "$XDB" --poll 2 >"$WORK/idx-x-3.log" 2>&1; RC=$?
check "after a reorg below the stored tip the indexer stops (exit $RC): $(grep -o 'hash changed.*' "$WORK/idx-x-3.log" | head -1 | cut -c1-60)…" '[ "$RC" = 3 ] && [ "$OLDH" != "$NEWH" ]' "rc $RC"
# outflow alert in a catch-up: a drain, then 300 quiet blocks, then the watcher starts (window 10 blocks)
XF=$(cast block-number --rpc-url "$AR"); send $DEV2 60 $DEV1; send $DEV2 60 $DEV1; cast rpc anvil_mine 300 --rpc-url "$AR" >/dev/null
"${IDX[@]}" --chain neox --rpc "$AR" --contract "$TOK" --from "$((XF + 1))" --db "$WORK/watch-x.db" --port 18805 --poll 1 --watch $DEV1 --alert-window 10 --alert-max-out 100 --alert-file "$WORK/alert-x.json" >"$WORK/idx-watch-x.log" 2>&1 & WPX=$!; PIDS+=($WPX)
waitfor 15 '[ "$(api 18805 /status | jget "d[\"lag\"]" 2>/dev/null)" = 0 ]' || fail "watch X did not catch up"
check "watch X: drain 300 blocks back, seen while catching up → alert file, still stopped after the window cleared" '[ -e "$WORK/alert-x.json" ] && [ "$(api 18805 /status | jget "(d[\"watch\"][\"firing\"], d[\"watch\"][\"stop\"])")" = "(False, True)" ]' "$(api 18805 /status)"
rm -f "$WORK/alert-x.json"; send $DEV2 1 $DEV1; cast rpc anvil_mine 3 --rpc-url "$AR" >/dev/null
waitfor 10 'node "$TPL/payout-guard.mjs" http://127.0.0.1:18805/status >"$WORK/guard-x.log"' && pass "a person deletes the file, window under the limit → payout guard: $(cat "$WORK/guard-x.log")" || fail "guard still blocks ($(cat "$WORK/guard-x.log"))"
kill $WPX; wait $WPX 2>/dev/null
# native GAS (--contract native): an account's own transfers, and a contract paying out (no tx of its own, no log)
cat >"$WORK/erc20/src/Payer.sol" <<'SOL'
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
contract Payer { receive() external payable {} function pay(address payable to, uint256 v) external { (bool ok,) = to.call{value: v}(""); require(ok); } }
SOL
( cd "$WORK/erc20" && forge create src/Payer.sol:Payer --rpc-url "$AR" --unlocked --from $DEV0 --broadcast ) >"$WORK/deploy-payer.log" 2>&1
PAYER="$(grep -Eo 'Deployed to: 0x[0-9a-fA-F]{40}' "$WORK/deploy-payer.log" | awk '{print $3}')"
gas() { cast send "$@" --rpc-url "$AR" --unlocked >>"$WORK/native-send.log" 2>&1; }   # cast send args
gas "$PAYER" --value 10ether --from $DEV0; cast rpc anvil_mine 3 --rpc-url "$AR" >/dev/null
NF=$(cast block finalized -f number --rpc-url "$AR"); NAF="$WORK/alert-native.json"
NAT=(--chain neox --rpc "$AR" --contract native --from "$NF" --db "$WORK/native.db" --port 18806 --poll 1 --watch "$DEV1,$PAYER" --alert-window 1000 --alert-max-out 5000000000000000000 --alert-file "$NAF")
"${IDX[@]}" --chain neox --rpc "$AR" --contract native --from 0 --db "$WORK/native-x.db" >"$WORK/idx-native-x.log" 2>&1; RC=$?; check "--contract native without --watch is refused" '[ $RC = 2 ] && grep -q "needs --watch" "$WORK/idx-native-x.log"' "$(cat "$WORK/idx-native-x.log")"
"${IDX[@]}" "${NAT[@]}" >"$WORK/idx-native-1.log" 2>&1 & WPN=$!; PIDS+=($WPN)
nlag0() { [ "$(api 18806 /status | jget 'd["lag"]==0 and d["next"]>int(sys.argv[2])' "$1" 2>/dev/null)" = True ]; }
waitfor 10 'nlag0 0' || fail "native feed did not catch up"
gas $DEV2 --value 2ether --from $DEV1; N1=$(cast block-number --rpc-url "$AR"); cast rpc anvil_mine 2 --rpc-url "$AR" >/dev/null; waitfor 10 "nlag0 $N1"
check "native: 2 GAS sent by a watched account → value and fee rows, no alert (limit 5)" '[ ! -e "$NAF" ] && [ "$(sqlite3 "$WORK/native.db" "select idx, amount=\"2000000000000000000\" from transfers order by idx" | tr "\n" " ")" = "0|1 1|0 " ]' "$(sqlite3 "$WORK/native.db" 'select * from transfers')"
gas "$PAYER" 'pay(address,uint256)' $DEV2 4000000000000000000 --from $DEV0; cast rpc anvil_mine 2 --rpc-url "$AR" >/dev/null
waitfor 10 '[ -e "$NAF" ]' && check "native: a watched contract pays out 4 GAS in someone else's tx → seen by its balance → alert ($(jget 'd["total"]+" wei, "+str(d["senders"])+" accounts"' <"$NAF"))" '[ "$(sqlite3 "$WORK/native.db" "select amount from transfers where tx like \"%:balance:%\"")" = 4000000000000000000 ]' "$(sqlite3 "$WORK/native.db" 'select * from transfers')" || fail "native: contract payout not seen"
kill -9 $WPN; wait $WPN 2>/dev/null; rm -f "$NAF"
gas "$PAYER" 'pay(address,uint256)' $DEV2 3000000000000000000 --from $DEV0; cast rpc anvil_mine 5 --rpc-url "$AR" >/dev/null
"${IDX[@]}" "${NAT[@]}" >"$WORK/idx-native-2.log" 2>&1 & WPN=$!; PIDS+=($WPN)
waitfor 10 '[ "$(sqlite3 "$WORK/native.db" "select count(*) from transfers where tx like \"%:balance:%\" and amount=\"3000000000000000000\"")" = 1 ]' && check "native: SIGKILL, 3 GAS paid out while down, restart → found from the stored balance, alert file back" '[ -e "$NAF" ]' "no file" || fail "native: payout while down not seen"
kill $WPN; wait $WPN 2>/dev/null
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK"
exit "$FAILED"
