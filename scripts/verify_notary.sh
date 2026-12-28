#!/usr/bin/env bash
# Notary (P2P signature collection) on a throwaway single-node NeoGo privnet (no real funds, nothing public):
#   NeoGo's own single-node config with P2PSigExtensions: true and the P2PNotary service enabled on the node
#   key -> committee designates the node key as P2PNotary (role 32) -> fund parties A (wallet2.json) and
#   B (wallet3.json) -> scripts/probes/go-notary: FEE, deposit rules, a 2-of-2 multisig treasury (A+B) spending
#   GAS through two separate notary requests, the fallback path when only A signs, withdraw before/after expiry.
# Signing uses NeoGo's public privnet test wallets shipped in the neo-go module (wallet1_solo.json "one",
# wallet2.json "two", wallet3.json "three"). No keys are created or printed.
# Needs: Go + neo-go CLI + module source (recipes/n3-go-contract-setup.md), python3, free port 30333 (metrics port 20901: set PROM_PORT if taken).
# Usage: bash scripts/verify_notary.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-notary.XXXXXX")"
export PATH="$PATH:$HOME/go/bin"
R=http://127.0.0.1:30333
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json (node key, party D)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet (holds NEO/GAS)
PA=NMUedC8TSV2rE17wGguSvPk9XcmHSaT275    # wallet2.json single-sig (party A)
PB=NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo    # wallet3.json single-sig (party B)
ROLES=49cf4e5378ffcd4dec034fd98a174c5491e395e2
NODEKEY=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2   # public key of $OWN
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
stop_node() { stop_pids "$NODE_PID"; NODE_PID=""; }
trap stop_node EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
cd "$WORK" || exit 1

echo "== 0. Tools"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"   # must match the neo-go binary on PATH (G100: 0.124 privnet = Huyao on at 0)
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port 30333 already in use"; exit 1; fi
for w in wallet1_solo wallet1 wallet2 wallet3; do cp "$MOD/.docker/wallets/$w.json" "$WORK/"; done; chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
cp -R "$REPO/scripts/probes/go-notary" "$WORK/probe"
( cd "$WORK/probe" && go build -o "$WORK/notaryprobe" . ) >"$WORK/build.log" 2>&1 && pass "$(go version | awk '{print $3}') | neo-go $(basename "$MOD" | sed 's/.*@//') | probe built" || { fail "probe build"; tail "$WORK/build.log"; exit 1; }

echo "== 1. NeoGo privnet with P2PSigExtensions + notary service"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e "s#/notary_wallet.json#$WORK/wallet1_solo.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' -e 's#P2PSigExtensions: false#P2PSigExtensions: true#' \
    -e 's#- ":30333"#- "127.0.0.1:30333"#' -e 's#- ":20333" #- "127.0.0.1:20333" #' -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20901}\"#" \
    "$MOD/config/protocol.privnet.docker.single.yml" \
  | awk '/^  [A-Za-z]/{n=0} /^  P2PNotary:/{n=1} n&&/Enabled: false/{sub("false","true")} n&&/Password:/{sub(/"pass"/,"\"one\"")} {print}' > "$WORK/cfg.yml"
grep -A4 '^  P2PNotary:' "$WORK/cfg.yml" | grep -q 'Enabled: true' && grep -A4 '^  P2PNotary:' "$WORK/cfg.yml" | grep -q 'Password: "one"' && grep -q 'P2PSigExtensions: true' "$WORK/cfg.yml" || { fail "config edit"; exit 1; }
neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 &
NODE_PID=$!
for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getversion '[]' | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print('    node',r['useragent'],'p2psigextensions',r['protocol'].get('p2psigextensions'))" 2>/dev/null \
  && pass "node up on :30333" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$COM" --force --await "$ROLES" designateAsRole 32 '[' "key:$NODEKEY" ']' -- "$COM:CalledByEntry" >"$WORK/role.log" 2>&1
[ "$(vmstate "$WORK/role.log")" = HALT ] && pass "designateAsRole(P2PNotary=32, [node key]) signed by committee" || { fail "designate"; tail -3 "$WORK/role.log"; }
for to in "$PA" "$PB" "$OWN"; do
  neo-go wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$COM" --to "$to" --token GAS --amount 100 --force --await >"$WORK/fund.log" 2>&1
  [ "$(vmstate "$WORK/fund.log")" = HALT ] || { fail "fund $to"; tail -3 "$WORK/fund.log"; }
done
pass "funded A, B, D with 100 GAS each from the committee"

echo "== 2. Notary probe"
"$WORK/notaryprobe" "$R" "$WORK" 2>&1 | tee "$WORK/probe.log" | sed 's/^/  /'
[ "${PIPESTATUS[0]}" -eq 0 ] && pass "probe: all checks passed" || fail "probe"
grep -iE "notary|fallback" "$WORK/node.log" | grep -iE "error|warn" | head -5 | cut -c1-240 | sed 's/^/    node: /'

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
