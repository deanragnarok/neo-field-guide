#!/usr/bin/env bash
# What a NEO holder does, run for real on a throwaway single-node NeoGo privnet (2026-12-07):
#   receive NEO → unclaimed GAS grows (holder share) → claim (`wallet claim` = NEO self-transfer of 0) →
#   register as candidate (register price burned) → vote → voter reward on top → failure cases (test runs) →
#   move NEO while voted (votes follow the balance) → unvote.
# Only NeoGo's public privnet wallet (wallet1_solo.json, password "one"). Ports: RPC 31533, P2P 21533 (override
# with HOLDER_RPC_PORT). Needs neo-go v0.125.0 (CLI + module source in GOMODCACHE), python3.
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
export PATH="$PATH:$HOME/go/bin"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${HOLDER_RPC_PORT:-31533}"; R="http://127.0.0.1:$PORT"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/holder-actions.XXXXXX")"
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn      # single-sig account in wallet1_solo.json (the privnet validator's key)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP      # committee multisig: holds the genesis NEO
NEO=0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5
FAILED=0; pass() { printf "  ✅ %s\n" "$1"; }; fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
cleanup() { stop_pids "${NODE_PID:-}"; }; trap cleanup EXIT
cd "$WORK" || exit 1

MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
D="$(dirname "$(find "$MOD" -name wallet1_solo.json | head -1)")"
cp "$D/wallet1_solo.json" "$D/wallet1.json" "$D/wallet2.json" .
lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && { echo "port $PORT busy; set HOLDER_RPC_PORT"; exit 1; }
P2P=$((PORT - 10000)); PROM=$((PORT - 9900))
sed -e "s#/chains/single#$WORK/chain#" -e "s#\"/wallet1_solo.json\"#\"$WORK/wallet1_solo.json\"#" -e "s#\"/wallet1.json\"#\"$WORK/wallet1.json\"#" \
    -e "s#- \":20333\"#- \"127.0.0.1:$P2P\"#" -e "s#- \":30333\"#- \"127.0.0.1:$PORT\"#" -e "s#- \":20001\"#- \"127.0.0.1:$PROM\"#" \
    -e "s#node_single:20333#127.0.0.1:$P2P#" -e "s#http://node_single:30333#$R#" "$MOD/config/protocol.privnet.docker.single.yml" > cfg.yml
printf 'Path: "%s"\nPassword: "one"\n' "$WORK/wallet1_solo.json" > wc.yml
neo-go node --config-file cfg.yml >node.log 2>&1 & NODE_PID=$!

rpc() { curl -s -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$1\",\"params\":$2}"; }
py() { python3 -c "import json,sys;d=json.load(sys.stdin);$1"; }
height() { rpc getblockcount '[]' | py 'print(d["result"])'; }
waitblocks() { local t=$(( $(height) + $1 )); while [ "$(height)" -lt "$t" ]; do sleep 0.5; done; }
H() { python3 -c "import sys;sys.path.insert(0,'$REPO/scripts');import n3_contract as c;print(c.address_to_hash('$1'))"; }
inv() {  # contract method args-json [signer-hash] -> result json
  local s=""; [ -n "${4:-}" ] && s=",[{\"account\":\"$4\",\"scopes\":\"CalledByEntry\"}]"
  rpc invokefunction "[\"$1\",\"$2\",$3$s]"; }
unclaimed() { inv $NEO unclaimedGas "[{\"type\":\"Hash160\",\"value\":\"$OH\"},{\"type\":\"Integer\",\"value\":\"$(height)\"}]" | py 'print(d["result"]["stack"][0]["value"])'; }
neobal() { inv $NEO balanceOf "[{\"type\":\"Hash160\",\"value\":\"$(H "$1")\"}]" | py 'print(d["result"]["stack"][0]["value"])'; }
vmstate() { grep -Eo 'VMState:[[:space:]]*[A-Z]+' "$1" | awk '{print $2}' | tail -1; }
txid() { grep -Eo '^[0-9a-f]{64}' "$1" | head -1; }
applog() { rpc getapplicationlog "[\"0x$(txid "$1")\"]"; }

for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "privnet up on $R" || { fail "node"; tail -5 node.log; exit 1; }
OH="$(H $OWN)"
PUB="$(rpc getnextblockvalidators '[]' | py 'print(d["result"][0]["publickey"])')"
GPB="$(inv $NEO getGasPerBlock '[]' | py 'print(d["result"]["stack"][0]["value"])')"
REG="$(inv $NEO getRegisterPrice '[]' | py 'print(d["result"]["stack"][0]["value"])')"
echo "    validator key $PUB; gas per block $GPB; register price $REG datoshi"

echo "== 1. Receive NEO, unclaimed GAS grows"
neo-go wallet nep17 transfer -r "$R" --wallet-config wc.yml --from "$COM" --to "$OWN" --token GAS --amount 2000 --force --await >g.log 2>&1
neo-go wallet nep17 transfer -r "$R" --wallet-config wc.yml --from "$COM" --to "$OWN" --token NEO --amount 1000000 --force --await >n.log 2>&1
[ "$(vmstate g.log)" = HALT ] && [ "$(vmstate n.log)" = HALT ] && [ "$(neobal $OWN)" = 1000000 ] && pass "holder got 2000 GAS + 1,000,000 NEO (1% of supply)" || fail "funding"
U0="$(unclaimed)"; H0="$(height)"; waitblocks 10; U1="$(unclaimed)"; H1="$(height)"
python3 - "$U0" "$U1" "$H0" "$H1" "$GPB" <<'PY' && pass "unclaimed GAS grows only by the holder share: ≈ 10% × gas/block × 1% of NEO per block" || fail "holder-share rate"
import sys; u0,u1,h0,h1,g=map(int,sys.argv[1:]); per=(u1-u0)/(h1-h0); exp=g*10//100*1_000_000//100_000_000
print(f"    unclaimed {u0} → {u1} over {h1-h0} blocks = {per:.0f} datoshi/block; expected {exp}")
sys.exit(0 if abs(per-exp) <= exp*0.02 else 1)
PY

echo "== 2. Claim"
neo-go wallet claim -r "$R" --wallet-config wc.yml -a "$OWN" --force --await >c.log 2>&1
CL="$(applog c.log | py 'e=d["result"]["executions"][0]; g=[n for n in e["notifications"] if n["contract"]=="0xd2a4cff31913016155e38e474a2c06d08be276cf" and n["state"]["value"][0]["type"]=="Any"]; print(e["vmstate"], g[0]["state"]["value"][2]["value"] if g else "none", [n["eventname"]+"@"+n["contract"][:6] for n in e["notifications"]])')"
echo "    claim tx: $CL"
grep -q "^HALT [0-9]" <<<"$CL" && pass "wallet claim = NEO self-transfer: GAS Transfer(null → holder) minted the unclaimed GAS" || fail "claim"
U2="$(unclaimed)"; [ "$U2" -lt "$U1" ] && pass "unclaimed after claim: $U2 (counts from the claim block again)" || fail "unclaimed after claim $U2"
S="$(neo-go contract invokefunction -r "$R" --wallet-config wc.yml -a "$OWN" --force --await $NEO transfer "$OWN" "$OWN" 0 nil -- "$OWN:CalledByEntry" >z.log 2>&1; applog z.log | py 'e=d["result"]["executions"][0]; print(e["vmstate"], [(n["eventname"], n["contract"][:6], n["state"]["value"][2]["value"]) for n in e["notifications"]])')"
echo "    NEO.transfer(holder, holder, 0): $S"
grep -q "HALT.*'Transfer', '0xd2a4'" <<<"$S" && pass "a 0-NEO self-transfer claims too (same GAS Transfer from null)" || fail "0-NEO claim"

echo "== 3. Register as candidate, vote"
neo-go wallet candidate register -r "$R" --wallet-config wc.yml -a "$OWN" --force --await >r.log 2>&1
SYS="$(applog r.log | py 'print(d["result"]["executions"][0]["gasconsumed"])')"
CANDS="$(inv $NEO getCandidates '[]' | py 'import base64;print([base64.b64decode(c["value"][0]["value"]).hex() for c in d["result"]["stack"][0]["value"]])')"
[ "$(vmstate r.log)" = HALT ] && grep -q "$PUB" <<<"$CANDS" && pass "registerCandidate (signed by the key's own account): candidate listed; sysfee $SYS datoshi (register price $REG is burned inside it)" || { fail "register"; tail -3 r.log; }
EV="$(applog r.log | py 'e=d["result"]["executions"][0];print([(n["contract"][:6], n["eventname"], (n["state"]["value"][2].get("value") if n["eventname"]=="Transfer" else "")) for n in e["notifications"]])')"
echo "    register tx events: $EV"
grep -q "('0xd2a4', 'Transfer', '$REG'), ('0xef40', 'CandidateStateChanged', ''), ('0xd2a4', 'Transfer', '$REG')" <<<"$EV" \
  && pass "neo-go 'candidate register' (post-Echidna path): GAS.transfer(holder → NEO contract, exactly the register price, data = public key), burned by NEO, CandidateStateChanged; sysfee only $SYS datoshi" || fail "register events"
W2="$(python3 -c "import json;print(json.load(open('wallet2.json'))['accounts'][0]['address'])")"; W2H="$(H "$W2")"
W2PUB="$(python3 -c "import json,base64;print(base64.b64decode(json.load(open('wallet2.json'))['accounts'][0]['contract']['script'])[2:35].hex())")"
OLD="$(inv $NEO registerCandidate "[{\"type\":\"PublicKey\",\"value\":\"$W2PUB\"}]" "$W2H" | py 'r=d["result"];print(r["state"], r["gasconsumed"], r.get("exception"))')"
echo "    test run of the old registerCandidate(pubkey) signed by that key's account: $OLD"
python3 -c "import sys;s='$OLD'.split();sys.exit(0 if int(s[1])>=int('$REG') else 1)" \
  && pass "the older registerCandidate method charges the register price as GAS consumed (system fee), not as a GAS transfer" || fail "registerCandidate method"
neo-go wallet candidate vote -r "$R" --wallet-config wc.yml -a "$OWN" -c "$PUB" --force --await >v.log 2>&1
AS="$(inv $NEO getAccountState "[{\"type\":\"Hash160\",\"value\":\"$OH\"}]" | py 'import base64;v=d["result"]["stack"][0]["value"];print(v[0]["value"], base64.b64decode(v[2]["value"]).hex() if v[2].get("value") else None)')"
VOTES="$(inv $NEO getCandidateVote "[{\"type\":\"PublicKey\",\"value\":\"$PUB\"}]" | py 'print(d["result"]["stack"][0]["value"])')"
[ "$(vmstate v.log)" = HALT ] && grep -q "$PUB" <<<"$AS" && [ "$VOTES" = 1000000 ] && pass "vote: account state voteTo = candidate, candidate votes = 1,000,000 (the whole balance, NEO stays in the wallet)" || fail "vote ($AS, $VOTES)"

echo "== 4. Voter reward"
waitblocks 2; U3="$(unclaimed)"; H3="$(height)"; waitblocks 10; U4="$(unclaimed)"; H4="$(height)"
python3 - "$U3" "$U4" "$H3" "$H4" "$GPB" <<'PY' && pass "with the vote, unclaimed grows much faster than the 1% holder share (voter reward of a committee member's voters)" || fail "voter reward"
import sys; u3,u4,h3,h4,g=map(int,sys.argv[1:]); per=(u4-u3)/(h4-h3); holder=g*10//100*1_000_000//100_000_000
print(f"    unclaimed {u3} → {u4} over {h4-h3} blocks = {per:.0f} datoshi/block (holder share alone {holder}; ratio {per/holder:.1f}×)")
sys.exit(0 if per > holder * 5 else 1)
PY

echo "== 5. What fails (test runs, nothing sent)"
BAD="$W2PUB"   # a valid key that isn't a candidate
r1="$(inv $NEO vote "[{\"type\":\"Hash160\",\"value\":\"$OH\"},{\"type\":\"PublicKey\",\"value\":\"$BAD\"}]" "$OH" | py 'r=d["result"];print(r["state"], r["stack"][0]["value"] if r["stack"] else r.get("exception"))')"
[ "$r1" = "HALT False" ] && pass "vote for a key that isn't a candidate → HALT false (no FAULT: check the result, G30)" || fail "non-candidate vote: $r1"
r2="$(inv $NEO vote "[{\"type\":\"Hash160\",\"value\":\"$OH\"},{\"type\":\"PublicKey\",\"value\":\"$PUB\"}]" | py 'r=d["result"];print(r["state"], r["stack"][0]["value"] if r["stack"] else r.get("exception"))')"
[ "$r2" = "HALT False" ] && pass "vote without the holder's witness → HALT false" || fail "no-witness vote: $r2"
r3="$(inv $NEO vote "[{\"type\":\"Hash160\",\"value\":\"$W2H\"},{\"type\":\"PublicKey\",\"value\":\"$PUB\"}]" "$W2H" | py 'r=d["result"];print(r["state"], r["stack"][0]["value"] if r["stack"] else r.get("exception"))')"
[ "$r3" = "HALT False" ] && pass "vote from an account that never held NEO → HALT false" || fail "no-NEO vote: $r3"

echo "== 6. Move NEO while voted, then unvote"
neo-go wallet nep17 transfer -r "$R" --wallet-config wc.yml --from "$OWN" --to "$COM" --token NEO --amount 400000 --force --await >m.log 2>&1
VOTES="$(inv $NEO getCandidateVote "[{\"type\":\"PublicKey\",\"value\":\"$PUB\"}]" | py 'print(d["result"]["stack"][0]["value"])')"
[ "$(vmstate m.log)" = HALT ] && [ "$VOTES" = 600000 ] && pass "sent 400,000 NEO away while voted: no unvote needed, candidate votes follow the balance (600,000)" || fail "votes after move: $VOTES"
neo-go wallet candidate vote -r "$R" --wallet-config wc.yml -a "$OWN" --force --await >u.log 2>&1
AS="$(inv $NEO getAccountState "[{\"type\":\"Hash160\",\"value\":\"$OH\"}]" | py 'v=d["result"]["stack"][0]["value"];print(v[2].get("value"))')"
VOTES="$(inv $NEO getCandidateVote "[{\"type\":\"PublicKey\",\"value\":\"$PUB\"}]" | py 'print(d["result"]["stack"][0]["value"])')"
[ "$(vmstate u.log)" = HALT ] && [ "$AS" = None ] && [ "$VOTES" = 0 ] && pass "unvote (vote with no candidate): voteTo null, candidate votes 0" || fail "unvote ($AS, $VOTES)"

echo
[ "$FAILED" = 0 ] && echo "RESULT: ALL STEPS PASSED" || echo "RESULT: SOME STEPS FAILED"
echo "work dir: $WORK"
exit "$FAILED"
