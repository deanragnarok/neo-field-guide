#!/usr/bin/env bash
# How `neo-go wallet nep17 multitransfer` reads its recipients, on a throwaway single-node NeoGo privnet.
#   1. each recipient its own argument            -> one tx, HALT
#   2. all recipients in ONE quoted argument (space-joined, as "$LIST")   -> "invalid amount: invalid decimal format"
#   3. the same, newline-joined (e.g. $(cat list.txt) inside quotes)      -> same error
#   4. a flag after the recipients (--force at the end)                   -> the flag is read as a recipient
#   5. a single recipient in a quoted variable                            -> works (why it looks fine with one)
#   6. an unquoted variable in bash (split into words)                     -> works
#   7. the same unquoted variable in zsh (no word splitting)               -> the decimal error; a zsh array works
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one", shipped in the neo-go module).
# No keys are created, read or printed. Needs neo-go + its module source in GOMODCACHE, python3, free ports.
# Usage: bash scripts/probes/neogo-multitransfer/run.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/../../node_guard.sh"   # stop_pids; warns about forgotten nodes
export PATH="$PATH:$HOME/go/bin"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-go-mt.XXXXXX")"
RPC_PORT=${RPC_PORT:-30333}; P2P_PORT=${P2P_PORT:-20333}; PROM_PORT=${PROM_PORT:-20901}
R=http://127.0.0.1:$RPC_PORT
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in wallet1_solo.json (holds GAS)
A=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn; B=NVTiAjNgagDkTr5HTzDmQP9kPwPHN5BgVq
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
trap 'stop_pids "$NODE_PID"' EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "neo-go module source not found at $MOD"; exit 1; }
echo "neo-go: $(go version -m "$(command -v neo-go)" | awk '$1=="mod"&&$2~/neo-go$/{print $3}')"
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e "s#- \":30333\"#- \"127.0.0.1:$RPC_PORT\"#" -e "s#- \":20333\" #- \"127.0.0.1:$P2P_PORT\" #" -e "s#- \":20001\"#- \"127.0.0.1:$PROM_PORT\"#" \
    "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg.yml"
neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 & NODE_PID=$!
for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "privnet up" || { fail "node did not start"; tail "$WORK/node.log"; exit 1; }
mt() { local log=$1; shift; neo-go wallet nep17 multitransfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$COM" "$@" >"$log" 2>&1; }

echo "== 1. separate arguments"
mt "$WORK/1.log" --force --await GAS:$A:1 GAS:$B:1.5
[ "$(vmstate "$WORK/1.log")" = HALT ] && pass "GAS:A:1 GAS:B:1.5 as two arguments → HALT" || { fail "separate args"; tail -3 "$WORK/1.log"; }

echo "== 2. one quoted argument, space-joined"
LIST="GAS:$A:1 GAS:$B:1"
mt "$WORK/2.log" --force --await "$LIST"
grep -q "invalid decimal format" "$WORK/2.log" && pass "\"\$LIST\" → $(tail -1 "$WORK/2.log")" || { fail "expected decimal error"; tail -3 "$WORK/2.log"; }

echo "== 3. one quoted argument, newline-joined"
LIST="$(printf 'GAS:%s:1\nGAS:%s:1' $A $B)"
mt "$WORK/3.log" --force --await "$LIST"
grep -q "invalid decimal format" "$WORK/3.log" && pass "newline-joined → $(tail -1 "$WORK/3.log")" || { fail "expected decimal error"; tail -3 "$WORK/3.log"; }

echo "== 4. flag after the recipients"
mt "$WORK/4.log" GAS:$A:1 GAS:$B:1 --force
if grep -q "send format must be" "$WORK/4.log"; then pass "trailing --force → $(tail -1 "$WORK/4.log")"
else echo "    output: $(tail -2 "$WORK/4.log" | tr '\n' ' ')"; grep -q HALT "$WORK/4.log" && fail "trailing flag was accepted" || pass "trailing flag rejected (see output)"; fi

echo "== 5. one recipient in a quoted variable"
ONE="GAS:$A:1"
mt "$WORK/5.log" --force --await "$ONE"
[ "$(vmstate "$WORK/5.log")" = HALT ] && pass "\"\$ONE\" with one recipient → HALT" || { fail "single quoted"; tail -3 "$WORK/5.log"; }

echo "== 6. unquoted variable (word splitting)"
LIST="GAS:$A:1 GAS:$B:1"
# shellcheck disable=SC2086
mt "$WORK/6.log" --force --await $LIST
[ "$(vmstate "$WORK/6.log")" = HALT ] && pass "\$LIST unquoted (bash splits it) → HALT" || { fail "unquoted"; tail -3 "$WORK/6.log"; }

echo "== 7. unquoted variable in zsh (zsh doesn't split it; macOS's default shell)"
if command -v zsh >/dev/null; then
  zsh -c 'LIST="GAS:'$A':1 GAS:'$B':1"; neo-go wallet nep17 multitransfer -r '$R' --wallet-config '$WORK'/wc.yml --from '$COM' --force $LIST' >"$WORK/7.log" 2>&1
  grep -q "invalid decimal format" "$WORK/7.log" && pass "zsh \$LIST unquoted → $(tail -1 "$WORK/7.log")" || { fail "zsh case"; tail -3 "$WORK/7.log"; }
  zsh -c 'LIST=(GAS:'$A':1 GAS:'$B':1); neo-go wallet nep17 multitransfer -r '$R' --wallet-config '$WORK'/wc.yml --from '$COM' --force --await "${LIST[@]}"' >"$WORK/8.log" 2>&1
  [ "$(vmstate "$WORK/8.log")" = HALT ] && pass "zsh array \"\${LIST[@]}\" → HALT" || { fail "zsh array"; tail -3 "$WORK/8.log"; }
else echo "    (zsh not installed, skipped)"; fi

[ $FAILED = 0 ] && echo "PASS" || { echo "FAIL (logs in $WORK)"; exit 1; }
