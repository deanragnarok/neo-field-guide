#!/usr/bin/env bash
# neo-mamba (Python SDK) deploy of templates/n3-python-nep17 on a throwaway single-node NeoGo privnet
# (no real funds, nothing public):
#   temp venv (neo3-boa 1.5.0 + neo-mamba 3.3.0) -> compile the template -> start the privnet from NeoGo's own
#   config -> fund the deployer from the committee (neo-go CLI) -> G82 check (stock Wallet.from_file rejects the
#   NeoGo wallet; the error text contains the NEP-2 keys, checked without printing it) -> wrong password message
#   -> scripts/probes/python-mamba/deploy_mamba.py (deploy, symbol/decimals, getOwner, mint, balanceOf)
#   -> G83 check: run the probe again; neo-mamba sends the FAULTing re-deploy and the deployer pays ~10 GAS.
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one", shipped in the neo-go module).
# No keys are created, read or printed.
# Needs: Python 3.13/3.14, neo-go CLI + module source (recipes/n3-go-contract-setup.md), free port 30333 (metrics port 20901: set PROM_PORT if taken).
# Usage: bash scripts/verify_python_mamba.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-python-mamba.XXXXXX")"
export PATH="$PATH:$HOME/go/bin"
R=http://127.0.0.1:30333
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json (deployer/owner)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet (holds NEO/GAS)
PROBE="$REPO/scripts/probes/python-mamba/deploy_mamba.py"
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
stop_node() { stop_pids "$NODE_PID"; NODE_PID=""; }
trap stop_node EXIT
cd "$WORK" || exit 1

echo "== 0. Tools"
PY=""
for c in python3.14 python3.13 python3; do
  if command -v "$c" >/dev/null && "$c" -c 'import sys; sys.exit(0 if (3,13) <= sys.version_info[:2] < (3,15) else 1)' 2>/dev/null; then PY="$c"; break; fi
done
[ -n "$PY" ] || { echo "  ❌ Need Python 3.13 or 3.14 (brew install python@3.13)"; exit 1; }
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"   # must match the neo-go binary on PATH (G100: 0.124 privnet = Huyao on at 0)
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port 30333 already in use"; exit 1; fi
$PY -m venv "$WORK/venv" && source "$WORK/venv/bin/activate"
pip install -q neo3-boa==1.5.0 neo-mamba==3.3.0 >"$WORK/pip.log" 2>&1 || { fail "pip install"; tail -5 "$WORK/pip.log"; exit 1; }
pass "$(python --version) | neo3-boa $(pip show neo3-boa | awk '/^Version/{print $2}') | neo-mamba $(pip show neo-mamba | awk '/^Version/{print $2}') | neo-go $(basename "$MOD" | sed 's/.*@//')"
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"

echo "== 1. Compile"
cp -R "$REPO/templates/n3-python-nep17" "$WORK/tpl"
( cd "$WORK/tpl" && neo3-boa compile mytoken.py --exclude-warnings method_warning ) >"$WORK/compile.log" 2>&1 && [ -f "$WORK/tpl/mytoken.nef" ] \
  && pass "mytoken.nef ($(wc -c < "$WORK/tpl/mytoken.nef" | tr -d ' ') bytes)" || { fail "compile"; tail -10 "$WORK/compile.log"; exit 1; }

echo "== 2. NeoGo privnet"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e 's#- ":30333"#- "127.0.0.1:30333"#' -e 's#- ":20333" #- "127.0.0.1:20333" #' -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20901}\"#" \
    "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg.yml"
neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 &
NODE_PID=$!
for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "node up on :30333" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
neo-go wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$COM" --to "$OWN" --token GAS --amount 1000 --force --await >"$WORK/fund.log" 2>&1
grep -q 'VMState:[[:space:]]*HALT' "$WORK/fund.log" && pass "fund deployer 1000 GAS (neo-go CLI, committee multisig)" || { fail "fund"; tail -5 "$WORK/fund.log"; }

echo "== 3. Wallet loading (G82)"
# Prints only booleans and the first words of the error, never the error text itself (it contains the NEP-2 keys).
python - "$WORK/wallet1_solo.json" <<'EOF' >"$WORK/g82.log" 2>&1
import json, sys
from neo3.wallet import wallet
p = sys.argv[1]
n = len(json.load(open(p))["accounts"])
keys = [a["key"] for a in json.load(open(p))["accounts"] if a.get("key")]
try:
    wallet.Wallet.from_file(p, passwords=["one"] * n)
    print("G82=loaded")
except Exception as e:
    s = str(e)
    print("G82=rejected")
    print("NAME_REQUIRED=" + str("'name' is a required property" in s))
    print("KEYS_IN_ERROR=" + str(any(k in s for k in keys)))
EOF
G82="$(grep -Eo 'G82=[a-z]+' "$WORK/g82.log")"
if [ "$G82" = G82=rejected ] && grep -q NAME_REQUIRED=True "$WORK/g82.log"; then
  pass "stock Wallet.from_file rejects the NeoGo wallet ('name' is a required property)"
  grep -q KEYS_IN_ERROR=True "$WORK/g82.log" && pass "…and the error text contains the wallet's NEP-2 keys (not printed)" || fail "G82 key leak no longer reproduces (update G82)"
elif [ "$G82" = G82=loaded ]; then echo "  ⚠️  G82 no longer reproduces: neo-mamba loads NeoGo wallets now (update G82)"
else fail "G82 check"; head -3 "$WORK/g82.log" | cut -c1-120; fi
NEO_WALLET_PASSWORD=wrong python "$PROBE" "$R" "$WORK/wallet1_solo.json" "$OWN" "$WORK/tpl/mytoken.nef" "$WORK/tpl/mytoken.manifest.json" >"$WORK/wrongpw.log" 2>&1
grep -q "wallet load failed: Wrong passphrase" "$WORK/wrongpw.log" && pass "wrong password → 'wallet load failed: Wrong passphrase…' (nothing sent)" || { fail "wrong password message"; tail -2 "$WORK/wrongpw.log"; }

echo "== 4. Deploy and calls (deploy_mamba.py)"
export NEO_WALLET_PASSWORD=one
python "$PROBE" "$R" "$WORK/wallet1_solo.json" "$OWN" "$WORK/tpl/mytoken.nef" "$WORK/tpl/mytoken.manifest.json" >"$WORK/probe1.log" 2>&1; rc=$?
sed 's/^/    /' "$WORK/probe1.log"
[ $rc -eq 0 ] && [ "$(grep -c '✅' "$WORK/probe1.log")" -ge 6 ] && pass "probe: all checks passed" || fail "probe (rc $rc)"

echo "== 5. G83: FAULTing re-deploy is sent anyway"
# Fees are read from the tx, not from the balance: on this single-node privnet the deployer's key is also the
# committee member, so its balance grows by the committee reward (0.5 GAS) every block.
python "$PROBE" "$R" "$WORK/wallet1_solo.json" "$OWN" "$WORK/tpl/mytoken.nef" "$WORK/tpl/mytoken.manifest.json" >"$WORK/probe2.log" 2>&1; rc=$?
TX="$(grep -Eo 'tx (0x)?[0-9a-f]{64}' "$WORK/probe2.log" | head -1 | grep -Eo '[0-9a-f]{64}$')"; [ -n "$TX" ] && TX="0x$TX"
[ $rc -ne 0 ] && grep -q "contract already exists" "$WORK/probe2.log" && pass "second deploy reports FAULT 'contract already exists' (probe exit $rc)" || { fail "re-deploy FAULT"; tail -3 "$WORK/probe2.log"; }
ST=""; COST=""
if [ -n "$TX" ]; then
  for i in $(seq 1 20); do ST="$(rpc getapplicationlog "[\"$TX\"]" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["executions"][0]["vmstate"])' 2>/dev/null)"; [ -n "$ST" ] && break; sleep 1; done
  COST="$(rpc getrawtransaction "[\"$TX\", true]" | python3 -c 'import json,sys; t=json.load(sys.stdin)["result"]; print((int(t["sysfee"])+int(t["netfee"]))/1e8, int(t["sysfee"])/1e8, int(t["netfee"])/1e8)' 2>/dev/null)"
fi
if [ "$ST" = FAULT ] && python3 -c "import sys; sys.exit(0 if ${COST%% *} > 10 else 1)" 2>/dev/null; then
  set -- $COST; pass "G83: the FAULT tx $TX is on chain and was charged $1 GAS (sysfee $2 + netfee $3)"
elif [ -z "$ST" ]; then echo "  ⚠️  G83 may no longer reproduce: no FAULT tx on chain (tx '$TX'; update G83)"
else fail "G83 check (state $ST, fee $COST)"; fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
