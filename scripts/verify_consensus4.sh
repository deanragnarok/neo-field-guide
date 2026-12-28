#!/usr/bin/env bash
# Governance and dBFT on a 4-node NeoGo privnet (2026-12-07). Real transactions, all local:
#   1. 4 consensus nodes (NeoGo's docker.one…four configs, re-pointed to 127.0.0.1), standby committee = validators
#   2. multisig (3-of-4) transfer: NEO + GAS from the validators' multisig to three holders, signed by 3 wallets
#   3. candidates register (3 validator keys + a 5th public test key E), votes ≥ 20% of NEO
#   4. at the next committee refresh (every CommitteeSize = 4 blocks) E becomes a validator and node four drops out;
#      blocks keep coming with 3 of 4 validators online (dBFT M = 3)
#   5. stop node two → 2 of 4 validators online → no new blocks
#   6. start a fifth node with E's key → 3 of 4 → blocks resume
# Only NeoGo's public test wallets (.docker/wallets wallet1-4, cli/testdata/testwallet.json "testpass").
# Ports: P2P 21631-21635, RPC 31631-31635 (CONS_BASE=31630 to move them). Needs neo-go v0.125.0 CLI + module source.
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
export PATH="$PATH:$HOME/go/bin"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${CONS_BASE:-31630}"; P2PB=$((BASE - 10000))
WORK="$(mktemp -d "${TMPDIR:-/tmp}/consensus4.XXXXXX")"
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"; W="$MOD/.docker/wallets"
FAILED=0; pass() { printf "  ✅ %s\n" "$1"; }; fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
PIDS=(); cleanup() { stop_pids ${PIDS[@]+"${PIDS[@]}"}; }; trap cleanup EXIT
cd "$WORK" || exit 1
NAMES=(one two three four); PASS=(one two three four)
A=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn; B=NMUedC8TSV2rE17wGguSvPk9XcmHSaT275; C=NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo
MS=NVTiAjNgagDkTr5HTzDmQP9kPwPHN5BgVq   # validators' 3-of-4 multisig (holds the genesis NEO and GAS)
E=Nfyz4KcsgYepRJw1W5C2uKCi6QWKf7v6gG    # cli/testdata/testwallet.json: a key that isn't a standby validator
NEO=0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5
cp "$W"/wallet{1,2,3,4}.json . && cp "$MOD/cli/testdata/testwallet.json" walletE.json
for i in 1 2 3 4; do printf 'Path: "%s"\nPassword: "%s"\n' "$WORK/wallet$i.json" "${PASS[$((i-1))]}" > wc$i.yml; done
printf 'Path: "%s"\nPassword: "testpass"\n' "$WORK/walletE.json" > wcE.yml
for p in $(seq $((BASE+1)) $((BASE+5))) $(seq $((P2PB+1)) $((P2PB+5))); do lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1 && { echo "port $p busy; set CONS_BASE"; exit 1; }; done

mkcfg() {  # n name wallet password -> cfg$n.yml (seeds: the four nodes)
  local n=$1 src="$MOD/config/protocol.privnet.docker.$2.yml"
  sed -e "s#/chains/$2#$WORK/chain$n#" -e "s#\"/wallet[0-9].json\"#\"$WORK/$3\"#g" -e "s#Password: \"[a-z]*\"#Password: \"$4\"#g" \
      -e "s#node_one:20333#127.0.0.1:$((P2PB+1))#; s#node_two:20334#127.0.0.1:$((P2PB+2))#; s#node_three:20335#127.0.0.1:$((P2PB+3))#; s#node_four:20336#127.0.0.1:$((P2PB+4))#" \
      -e "s#http://node_one:30333#http://127.0.0.1:$((BASE+1))#; s#http://node_two:30334#http://127.0.0.1:$((BASE+2))#; s#http://node_three:30335#http://127.0.0.1:$((BASE+3))#; s#http://node_four:30336#http://127.0.0.1:$((BASE+4))#" \
      -e "s#- \":2033[3-6]\"#- \"127.0.0.1:$((P2PB+n))\"#" -e "s#- \":3033[3-6]\"#- \"127.0.0.1:$((BASE+n))\"#" \
      -e '/MaxTimePerBlock:/d' -e '/Prometheus:/,/Addresses/ s/Enabled: true/Enabled: false/' "$src" > cfg$n.yml
}
start() { neo-go node --config-file "cfg$1.yml" >"node$1.log" 2>&1 & PIDS[$1]=$!; }
R() { echo "http://127.0.0.1:$((BASE+$1))"; }
rpc() { curl -s -m 5 -X POST "$(R "$1")" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$2\",\"params\":$3}"; }
py() { python3 -c "import json,sys;d=json.load(sys.stdin);$1"; }
height() { rpc "${2:-1}" getblockcount '[]' | py 'print(d["result"])' 2>/dev/null || echo 0; }
waitheight() { local t=$1 n=${2:-1} i; for i in $(seq 1 ${3:-120}); do [ "$(height x $n)" -ge "$t" ] 2>/dev/null && return 0; sleep 0.5; done; return 1; }
height() { rpc "${2:-1}" getblockcount '[]' | python3 -c "import json,sys;print(json.load(sys.stdin)['result'])" 2>/dev/null || echo 0; }
validators() { rpc "${1:-1}" getnextblockvalidators '[]' | py 'print(" ".join(sorted(v["publickey"][:10] for v in d["result"])))'; }
committee() { rpc "${1:-1}" getcommittee '[]' | py 'print(" ".join(sorted(k[:10] for k in d["result"])))'; }
pubkey() { python3 -c "import json,base64;w=json.load(open('$1'));a=[x for x in w['accounts'] if len(x['contract']['parameters'])==1][0];print(base64.b64decode(a['contract']['script'])[2:35].hex())"; }
vmstate() { grep -Eo 'VMState:[[:space:]]*[A-Z]+' "$1" | awk '{print $2}' | tail -1; }

echo "== 1. Four consensus nodes"
mkcfg 1 one wallet1.json one; mkcfg 2 two wallet2.json two; mkcfg 3 three wallet3.json three; mkcfg 4 four wallet4.json four
for n in 1 2 3 4; do start $n; done
waitheight 5 1 120 && pass "4 nodes up, height $(height x 1) (all four validators online)" || { fail "chain didn't start"; tail -5 node1.log; exit 1; }
PA=$(pubkey wallet1.json); PB=$(pubkey wallet2.json); PC=$(pubkey wallet3.json); PD=$(pubkey wallet4.json); PE=$(pubkey walletE.json)
V0="$(validators)"; C0="$(committee)"
echo "    keys: A ${PA:0:10} B ${PB:0:10} C ${PC:0:10} D ${PD:0:10} E ${PE:0:10}"
echo "    validators: $V0 | committee: $C0"
[ "$V0" = "$(echo ${PA:0:10} ${PB:0:10} ${PC:0:10} ${PD:0:10} | tr ' ' '\n' | sort | tr '\n' ' ' | sed 's/ $//')" ] && pass "next validators = the 4 standby keys (no candidates yet)" || fail "standby validators: $V0"

echo "== 2. Multisig transfer (3 of 4 signatures)"
R1="$(R 1)"
neo-go wallet nep17 multitransfer -r "$R1" --wallet-config wc1.yml --from $MS --force --out tx.json \
  NEO:$A:10000000 NEO:$B:10000000 NEO:$C:10000000 GAS:$A:2000 GAS:$B:2000 GAS:$C:2000 GAS:$E:2000 >mt.log 2>&1
neo-go wallet sign --wallet-config wc2.yml -a $MS --in tx.json --out tx.json >s2.log 2>&1
neo-go wallet sign --wallet-config wc3.yml -a $MS --in tx.json --out tx.json -r "$R1" --await >s3.log 2>&1
[ "$(vmstate s3.log)" = HALT ] && pass "one tx: 10M NEO to A, B, C + 2000 GAS to A, B, C, E; built by wallet1, co-signed by wallet2 and wallet3 (sent with the 3rd signature)" \
  || { fail "multisig transfer"; tail -3 mt.log s2.log s3.log; exit 1; }

echo "== 3. Candidates and votes"
for x in 1:$A 2:$B 3:$C E:$E; do i=${x%%:*}; a=${x#*:}
  neo-go wallet candidate register -r "$R1" --wallet-config wc$i.yml -a "$a" --force --await >reg$i.log 2>&1
  [ "$(vmstate reg$i.log)" = HALT ] || fail "register $i"; done
NC="$(rpc 1 getcandidates '[]' | py 'print(len(d["result"]))')"
[ "$NC" = 4 ] && pass "4 candidates registered (A, B, C, E; D isn't a candidate)" || fail "candidates: $NC"
neo-go wallet candidate vote -r "$R1" --wallet-config wc1.yml -a $A -c "$PE" --force --await >v1.log 2>&1
neo-go wallet candidate vote -r "$R1" --wallet-config wc2.yml -a $B -c "$PE" --force --await >v2.log 2>&1
neo-go wallet candidate vote -r "$R1" --wallet-config wc3.yml -a $C -c "$PA" --force --await >v3.log 2>&1
[ "$(vmstate v1.log)$(vmstate v2.log)$(vmstate v3.log)" = HALTHALTHALT ] && pass "votes: A and B → E (20M), C → A (10M): 30% of NEO voted (≥ 20% needed)" || fail "votes"
rpc 1 getcandidates '[]' | py 'print("    candidates:", sorted((c["publickey"][:10], int(c["votes"])) for c in d["result"]))'

echo "== 4. Committee refresh: E in, D out"
H=$(height x 1); T=$(( (H / 4 + 2) * 4 ))
waitheight "$T" 1 120
V1="$(validators)"; C1="$(committee)"
echo "    height $(height x 1): validators $V1 | committee $C1"
grep -q "${PE:0:10}" <<<"$V1" && ! grep -q "${PD:0:10}" <<<"$V1" && pass "next validators now include E and not D (recomputed at a multiple of CommitteeSize = 4 blocks)" || fail "validator set didn't change"
grep -q "${PE:0:10}" <<<"$C1" && ! grep -q "${PD:0:10}" <<<"$C1" && pass "committee = the 4 candidates, by votes (D, not a candidate, left the committee too)" || fail "committee: $C1"
H2=$(height x 1); waitheight $((H2 + 5)) 1 60 && pass "blocks keep coming with 3 of 4 validators online (A, B, C; E has no node yet): dBFT needs M = 3" || fail "chain stalled with 3 of 4"

echo "== 5. Stop node two (B): 2 of 4 validators online"
stop_pids "${PIDS[2]}"
sleep 3; H3=$(height x 1); sleep 15; H4=$(height x 1)
[ "$H4" -le "$((H3 + 1))" ] && pass "no new blocks for 15 s ($H3 → $H4): fewer than M = 3 validators can't commit" || fail "chain moved without quorum: $H3 → $H4"

echo "== 6. Start a fifth node with E's key: 3 of 4 again"
mkcfg 5 four walletE.json testpass
sed -i '' -e "s#$WORK/chain4#$WORK/chain5#" -e "s#127.0.0.1:$((P2PB+4))\"#127.0.0.1:$((P2PB+5))\"#" -e "s#- \"127.0.0.1:$((BASE+4))\"#- \"127.0.0.1:$((BASE+5))\"#" cfg5.yml
start 5
waitheight $((H4 + 5)) 1 120 && pass "blocks resume once E's node is up: $H4 → $(height x 1)" || { fail "chain didn't resume"; tail -5 node5.log; }
grep -qi "approving block\|sending PrepareRequest\|sending Commit\|commit" node5.log && pass "node five (E) takes part in consensus (its log has dBFT messages)" || echo "    (node5 log has no dBFT lines; check node5.log)"
echo; [ "$FAILED" = 0 ] && echo "RESULT: ALL STEPS PASSED" || echo "RESULT: SOME STEPS FAILED"
echo "work dir: $WORK"
exit "$FAILED"
