#!/usr/bin/env bash
# templates/n3-go-gas-auction end to end, no real funds:
#   1. compile + neotest unit tests (time moved forward with a later-timestamped block, G122)
#   2. throwaway single-node NeoGo privnet: deploy, start, bids sent as GAS transfers to the contract
#      (--to = the hash `contract deploy` printed, G71), refused bids (nep17 transfer won't send a FAULTing
#      transfer, G112), outbid refund credited + withdrawn, finish after the end time, owner paid exactly the top bid.
# Signing only with NeoGo's PUBLIC privnet test wallets shipped in the neo-go module (wallet1_solo "one",
# wallet2 "two", wallet3 "three", wallet4 "four"). No keys are created, read or printed.
# Needs: Go + neo-go CLI on PATH (recipes/n3-go-contract-setup.md), python3, free ports 20333/30333.
# Usage: bash scripts/verify_go_auction.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/go-auction.XXXXXX")"
SRC="$WORK/src"
export PATH="$PATH:$HOME/go/bin"
R=http://127.0.0.1:30333
OWN=NPrB7BmTMYxf9UVroJp4RQExM9tqKmsHTz   # owner / deployer (wallet4.json; NOT Nhfg…, which is the validator and collects every netfee)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # committee 1-of-1 multisig, holds the GAS
ALICE=NMUedC8TSV2rE17wGguSvPk9XcmHSaT275 # wallet2.json
BOB=NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo   # wallet3.json
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
stop_node() { stop_pids "$NODE_PID"; NODE_PID=""; }
trap stop_node EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
cd "$WORK" || exit 1
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE (go install github.com/nspcc-dev/neo-go/cli@v0.125.0 first)"; exit 1; }

echo "== 1. Compile + unit tests"
cp -R "$REPO/templates/n3-go-gas-auction" "$SRC"
( cd "$SRC" && neo-go contract compile -i auction.go -c auction.yml -o auction.nef -m auction.manifest.json ) >c.log 2>&1 \
  && pass "compile ($(wc -c < "$SRC/auction.nef" | tr -d ' ')-byte NEF)" || { fail compile; tail c.log; exit 1; }
( cd "$SRC" && go test ./tests/ -count=1 -coverprofile=cover.out ) >t.log 2>&1 \
  && pass "neotest: 4 tests, $(cd "$SRC" && go tool cover -func=cover.out | awk '/^total/{print $NF}') contract coverage" \
  || { fail "unit tests"; grep -v logger.go t.log | tail -20; }

echo "== 2. NeoGo privnet"
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "port 30333 in use"; exit 1; fi
cp "$MOD"/.docker/wallets/wallet{1_solo,1,2,3,4}.json "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > wc1.yml
printf 'Path: "%s/wallet2.json"\nPassword: "two"\n' "$WORK" > wc2.yml
printf 'Path: "%s/wallet3.json"\nPassword: "three"\n' "$WORK" > wc3.yml
printf 'Path: "%s/wallet4.json"\nPassword: "four"\n' "$WORK" > wc4.yml
wc_of() { case "$1" in "$ALICE") echo wc2.yml;; "$BOB") echo wc3.yml;; "$OWN") echo wc4.yml;; *) echo wc1.yml;; esac; }

sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e 's#- ":30333"#- "127.0.0.1:30333"#' -e 's#- ":20333" #- "127.0.0.1:20333" #' -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20901}\"#" \
    "$MOD/config/protocol.privnet.docker.single.yml" > cfg.yml
neo-go node --config-file cfg.yml >node.log 2>&1 & NODE_PID=$!
for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "node up" || { fail "node"; tail node.log; exit 1; }

gas() { neo-go wallet nep17 balance -r "$R" --token GAS -a "$1" --wallet-config "$(wc_of "$1")" 2>/dev/null | awk '/Amount/{print $3; exit}'; }
send() {  # log from to amount  -> VM state
  neo-go wallet nep17 transfer -r "$R" --wallet-config "$(wc_of "$2")" --from "$2" --to "$3" --token GAS --amount "$4" --force --await >"$1" 2>&1
  # nep17 transfer test-runs first and refuses to send a FAULTing transfer, even with --force
  if grep -q "can't make transaction: script failed (FAULT state)" "$1"; then echo REFUSED; else vmstate "$1"; fi
}
invoke() {  # log account hash method args...
  local log="$1" acct="$2"; shift 2
  neo-go contract invokefunction -r "$R" --wallet-config "$(wc_of "$acct")" -a "$acct" --force --await "$@" -- "$acct:CalledByEntry" >"$log" 2>&1
  vmstate "$log"
}
tinv() { neo-go contract testinvokefunction -r "$R" "$@"; }
gasused() { TX="$(grep -Eo '^[0-9a-f]{64}' "$1" | head -1)"; rpc getapplicationlog "[\"$TX\"]" | python3 -c "import json,sys;print(int(json.load(sys.stdin)['result']['executions'][0]['gasconsumed'])/1e8)"; }
faultmsg() { grep -q "can't make transaction" "$1" && { grep -o 'exception: .*' "$1"; return; }; TX="$(grep -Eo '^[0-9a-f]{64}' "$1" | head -1)"; rpc getapplicationlog "[\"$TX\"]" | python3 -c "import json,sys;print(json.load(sys.stdin)['result']['executions'][0]['exception'])"; }

for a in "$OWN" "$ALICE" "$BOB"; do [ "$(send f.log "$COM" "$a" 100)" = HALT ] || fail "fund $a"; done
pass "funded owner, alice, bob with 100 GAS"

neo-go contract deploy -r "$R" --wallet-config wc4.yml -a "$OWN" -i "$SRC/auction.nef" -m "$SRC/auction.manifest.json" --force --await >d.log 2>&1
H="$(grep -Eo 'Contract: [0-9a-f]{40}' d.log | awk '{print $2}')"
[ "$(vmstate d.log)" = HALT ] && [ -n "$H" ] && pass "deploy → 0x$H ($(gasused d.log) GAS)" || { fail deploy; tail d.log; exit 1; }
# The address to pay comes from the chain (getcontractstate), never from util convert's output (G141, SKILL.md rule).
CADDR="$(python3 "$REPO/scripts/n3_contract.py" address "$R" "0x$H")" && pass "contract address from getcontractstate: $CADDR" || { fail "n3_contract.py address"; exit 1; }
# This morning's mistake, replayed: the byte-reversed hash's address is a plain account, and the helper says so.
WRONG="$(python3 -c "import sys;sys.path.insert(0,'$REPO/scripts');import n3_contract as c;print(c.hash_to_address(c._reverse('0x$H')))")"
python3 "$REPO/scripts/n3_contract.py" is-contract "$R" "$WRONG" >/dev/null 2>bytes.err; [ $? = 1 ] && grep -q "IS the contract" bytes.err \
  && pass "byte-reversed address $WRONG refused by is-contract (points at the real one)" || fail "is-contract on the reversed address"
bidev() { python3 "$REPO/scripts/n3_contract.py" check-event "$R" "$(grep -Eo '^[0-9a-f]{64}' "$1" | head -1)" "0x$H" Bid; }
echo "    contract address $(neo-go util convert "$H" | awk '/^LE ScriptHash to Address/{print $NF}')"

[ "$(send b0.log "$ALICE" "$CADDR" 1)" = REFUSED ] && pass "bid before start refused, not sent ($(faultmsg b0.log))" || fail "bid before start"
[ "$(invoke s.log "$OWN" "$H" start 30000 100000000 10000000)" = HALT ] && pass "start(30 s, min 1 GAS, step 0.1) ($(gasused s.log) GAS)" || { fail start; tail s.log; }
[ "$(send b1.log "$ALICE" "$CADDR" 2)" = HALT ] && bidev b1.log >/dev/null && pass "alice bids 2 GAS ($(gasused b1.log) GAS; contract's own Bid event checked)" || { fail "alice bid"; tail b1.log; }
[ "$(send b2.log "$BOB" "$CADDR" 2.05)" = REFUSED ] && pass "bob 2.05 refused, not sent ($(faultmsg b2.log))" || fail "bob low bid"
[ "$(send b3.log "$BOB" "$CADDR" 2.1)" = HALT ] && bidev b3.log >/dev/null && pass "bob bids 2.1 GAS (Bid event checked)" || fail "bob bid"
REF="$(tinv "$H" refundOf "$ALICE" | python3 -c "import json,sys;print(json.load(sys.stdin)['stack'][0]['value'])")"
[ "$REF" = 200000000 ] && pass "refundOf(alice) = 2 GAS" || fail "refundOf(alice) = $REF"
A0="$(gas "$ALICE")"
[ "$(invoke w.log "$ALICE" "$H" withdraw "$ALICE")" = HALT ] && pass "alice withdraw ($(gasused w.log) GAS)" || { fail withdraw; tail w.log; }
echo "    alice GAS $A0 → $(gas "$ALICE") (minus fees)"
[ "$(invoke f0.log "$BOB" "$H" finish)" = FAULT ] && pass "finish early → FAULT ($(faultmsg f0.log))" || fail "early finish"
END="$(tinv "$H" status | python3 -c "import json,sys;print(json.load(sys.stdin)['stack'][0]['value'][0]['value'])")"
echo "    waiting for end time $END ms ..."
while :; do
  T="$(rpc getblockheader "[$(($(rpc getblockcount '[]' | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"])') - 1)), true]" | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"]["time"])')"
  [ "$T" -ge "$END" ] && break; sleep 2
done
[ "$(send bw.log "$ALICE" "$WRONG" 0.01)" = HALT ] && ! bidev bw.log 2>bw.err && grep -q "emitted no Bid" bw.err \
  && pass "0.01 GAS to the byte-reversed address: HALT (lost), and check-event flags it: no Bid from the contract" || fail "check-event on the wrong-address payment"
[ "$(send b4.log "$ALICE" "$CADDR" 5)" = REFUSED ] && pass "bid after end refused, not sent ($(faultmsg b4.log))" || fail "late bid"
O0="$(gas "$OWN")"
[ "$(invoke f1.log "$BOB" "$H" finish)" = HALT ] && pass "finish by bob ($(gasused f1.log) GAS)" || { fail finish; tail f1.log; }
O1="$(gas "$OWN")"
python3 -c "import sys;d=round(float('$O1')-float('$O0'),8);print('    owner GAS +',d);sys.exit(0 if d==2.1 else 1)" && pass "owner received 2.1 GAS" || fail "owner payout"
CB="$(tinv d2a4cff31913016155e38e474a2c06d08be276cf balanceOf "$H" | python3 -c "import json,sys;print(json.load(sys.stdin)['stack'][0]['value'])")"
[ "$CB" = 0 ] && pass "contract GAS balance 0 after withdraw + finish" || fail "contract GAS = $CB"
tinv "$H" status | python3 -c "import json,sys;print('    status', json.load(sys.stdin)['stack'][0]['value'])"
echo "work dir: $WORK"
[ $FAILED = 0 ] && echo "ALL PASSED" || echo "SOME FAILED"
exit $FAILED
