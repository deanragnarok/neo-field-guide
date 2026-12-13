#!/usr/bin/env bash
# N3 TestNet deploy path: build the dApp template's DemoToken (templates/n3-dapp-nep17), deploy it to
# N3 TestNet T5 with the agents' TestNet wallet and call it, using only the neo-go CLI to sign.
#   0 tools + network guard (magic must be TestNet 894710606) → 1 build + unit tests → 2 expected hash
#   (calc-hash), deploy only if the contract isn't there yet (test-run first, so a FAULT is never sent) →
#   3 free test runs: reads, non-owner mint FAULT, over-balance transfer HALT + false (G30) →
#   4 real calls: mint, transfer to another address, transfer to a NeoLine address (to check by hand in the wallet),
#   each test-run first, result + Transfer event checked → 5 the same txs read back from a C# node (seed1t5)
#   → 6 costs and the wallet's GAS before/after.
# Signing: --wallet-config ~/.neo-go/wallets/n3-account.yml only (the person's own wallet config). This script never reads,
# prints or copies the wallet or the unlock file; it only checks they exist. TestNet only: it stops on any
# other network magic. Re-runs don't redeploy (same deployer + NEF + name = same hash); they cost ≈ 0.1 GAS.
# A deploy (≥ 10 GAS) is never sent on its own: when the contract is missing (first run, or the template changed),
# the script prints the estimated cost and stops (exit 3) unless DEPLOY=1 is set. Before deploying, every reachable node in
# both lists must report the contract missing (a lagging node can't trigger a second deploy), and a deploy tx is recorded
# in ~/.local/state/neo-dev-kb/ until its outcome is known: while one is pending, the script refuses to deploy again
# (a duplicate deploy FAULTs but its ≥ 10 GAS system fee is still charged).
# Needs: .NET SDK 10+ (DOTNET_ROLL_FORWARD=Major on 11, G24), neo-go ≥ 0.124.0 on PATH, python3, network.
# Usage: bash scripts/verify_testnet_deploy.sh            (stops before a deploy)
#        DEPLOY=1 bash scripts/verify_testnet_deploy.sh   (allows the deploy, ≈ 10 GAS)
#   N3_RPC: comma-separated NeoGo node list (default NSPCC rpc.t5, then COZ testnet1/testnet2), N3_RPC_CS: C# node list
#   (default seed1t5–seed3t5). The first node that answers with the TestNet magic is used; a reachable node with any other
#   magic stops the script. Reads fail over to the next node in the list (public TestNet nodes refuse connections for
#   minutes, G181); sends stay on the chosen node and are never repeated: a send whose outcome can't be read is reported
#   as unknown (exit 4), check its tx hash later instead of re-running.
#   N3_WALLET_CONFIG (default ~/.neo-go/wallets/n3-account.yml), N3_ACCOUNT (default the n3-account address).
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$REPO/templates/n3-dapp-nep17"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-testnet-deploy.XXXXXX")"
export PATH="$PATH:$HOME/go/bin" DOTNET_ROLL_FORWARD=Major DOTNET_CLI_TELEMETRY_OPTOUT=1
RLIST="${N3_RPC:-https://rpc.t5.n3.nspcc.ru:20331,https://testnet1.neo.coz.io:443,https://testnet2.neo.coz.io:443}"
RCSLIST="${N3_RPC_CS:-http://seed1t5.neo.org:20332,http://seed2t5.neo.org:20332,http://seed3t5.neo.org:20332}"
WC="${N3_WALLET_CONFIG:-$HOME/.neo-go/wallets/n3-account.yml}"
OWN="${N3_ACCOUNT:?set N3_ACCOUNT to your TestNet deployer address (and N3_WALLET_CONFIG)}"
TO=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn      # NeoGo's public test-wallet address: a second account that isn't ours
RECIPIENT2="${N3_RECIPIENT_2:-Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn}"    # second recipient (default: NeoGo's public test account)
GAS=0xd2a4cff31913016155e38e474a2c06d08be276cf
TESTNET=894710606
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
die()  { printf "  ❌ %s\n" "$1"; echo "work folder: $WORK"; exit 1; }
P() { python3 -I "$REPO/scripts/probes/n3-testnet/n3rpc.py" "$@"; }
# pick <comma list>: print the first node answering with the TestNet magic; stop on a node of another network.
pick() { local u m; for u in ${1//,/ }; do m="$(P "$u" magic)" || continue
  [ "$m" = "$TESTNET" ] || { echo "WRONG $u $m"; return 1; }; echo "$u"; return 0; done; echo "NONE"; return 1; }
# PR <n3rpc args…>: a read on the chosen node, then on the other nodes of the list if it can't be reached (G181).
PR() { local u out; for u in "$R" ${RLIST//,/ }; do out="$(P "$u" "$@")" && { echo "$out"; return 0; }
  case "$out" in "ERROR <urlopen"*|"ERROR timed out"*|"ERROR HTTP Error 5"*|"ERROR Remote end"*) continue ;; *) echo "$out"; return 1 ;; esac
  done; echo "$out"; return 1; }
gas() { python3 -c "print('%.8f' % ($1/1e8))"; }
# send <log> <cmd> <subcmd> <args…>: run a signing neo-go command, print the tx hash (first 64-hex line of the log).
# neo-go's CLI stops reading flags at the first positional argument, so the flags go right after the subcommand.
send() { local log="$1" c1="$2" c2="$3"; shift 3; neo-go "$c1" "$c2" -r "$R" --wallet-config "$WC" --force --await "$@" >"$log" 2>&1; grep -Eo '^[0-9a-f]{64}' "$log" | head -1; }
# unknown <log> <what>: a send printed a tx hash but no VM state (node gone during --await): the tx may still be included.
unknown() { local tx; tx="$(grep -Eo '^[0-9a-f]{64}' "$1" | head -1)"; [ -n "$tx" ] && ! grep -q 'VMState:' "$1" || return 1
  printf "  ❓ %s: tx 0x%s sent, outcome unknown (no VM state from %s). Don't re-run: check it on another node\n" "$2" "$tx" "$R"
  printf "     (python3 scripts/n3_contract.py check-event … or getapplicationlog) once a few blocks have passed (G181).\n"
  echo "work folder: $WORK"; exit 4; }
cd "$WORK" || exit 1

echo "== 0. Tools + network guard"
command -v neo-go >/dev/null || die "neo-go not found"
[ -f "$WC" ] || die "wallet config $WC not found (set N3_WALLET_CONFIG; recipes/n3-testnet-deploy.md §1)"
R="$(pick "$RLIST")" || die "N3_RPC: ${R#WRONG } (want TestNet $TESTNET; NONE = no node reachable): refusing to sign anything"
RCS="$(pick "$RCSLIST")" || die "N3_RPC_CS: ${RCS#WRONG } (want TestNet $TESTNET; NONE = no node reachable)"
UA="$(P "$R" useragent)"; UACS="$(P "$RCS" useragent)"; H0="$(P "$R" height)"
pass "dotnet $(dotnet --version) | neo-go $(go version -m "$(command -v neo-go)" 2>/dev/null | awk '$1=="mod"{print $3}') | $R $UA, $RCS $UACS | TestNet height $H0"
GAS0="$(PR balance "$GAS" "$OWN")"
pass "signer $OWN ($(PR hash160 "$OWN")), $(gas "$GAS0") GAS"

echo "== 1. Build + unit tests"
cp -R "$TPL" "$WORK/tpl"; rm -rf "$WORK/tpl/test" "$WORK"/tpl/contract/*/bin "$WORK"/tpl/contract/*/obj
( cd "$WORK/tpl/contract" && dotnet test DemoToken.sln -m:1 ) >"$WORK/test.log" 2>&1   # -m:1: G29
if grep -q 'nuget.g.props. already exists' "$WORK/test.log"; then   # G29's restore race, seen even with -m:1: retry once, clean
  echo "  (G29 restore race; clean retry)"; rm -rf "$WORK"/tpl/contract/*/bin "$WORK"/tpl/contract/*/obj
  ( cd "$WORK/tpl/contract" && dotnet test DemoToken.sln -m:1 ) >"$WORK/test.log" 2>&1
fi
T="$(grep -Eo 'Passed!.*Total: +[0-9]+' "$WORK/test.log" | tail -1)"
[ -n "$T" ] && pass "dotnet test: $(echo "$T" | grep -Eo 'Passed: +[0-9]+')" || { grep -E 'error|Failed' "$WORK/test.log" | head; die "dotnet test"; }
NEF="$WORK/tpl/contract/DemoToken/bin/sc/DemoToken.nef"; MAN="$WORK/tpl/contract/DemoToken/bin/sc/DemoToken.manifest.json"
pass "DemoToken.nef $(wc -c <"$NEF" | tr -d ' ') bytes, sha256 $(shasum -a 256 "$NEF" | cut -c1-16)…"

echo "== 2. Deploy (only if missing)"
# calc-hash: the help says -i, but only --in works (neo-go 0.124.0).
H="0x$(neo-go contract calc-hash -s "$OWN" --in "$NEF" -m "$MAN" | awk '/Contract hash/{print $3}')"
[ ${#H} -eq 42 ] || die "calc-hash"
NEFSUM="$(python3 -c 'import sys;print(int.from_bytes(open(sys.argv[1],"rb").read()[-4:],"little"))' "$NEF")"
PENDING="${XDG_STATE_HOME:-$HOME/.local/state}/neo-dev-kb/testnet-deploy-pending-${H#0x}"
if [ -f "$PENDING" ]; then   # an earlier deploy's outcome wasn't known: settle it before anything else
  PTX="$(cat "$PENDING")"; PL=""
  for u in ${RLIST//,/ } ${RCSLIST//,/ }; do PL="$(P "$u" applog "$PTX")" && break; PL=""; done
  [ -n "$PL" ] || die "earlier deploy tx $PTX ($PENDING) has no result on any node yet: not deploying again. Check it later; delete the file only once it has expired (ValidUntilBlock passed) without being included"
  pass "earlier deploy tx $PTX settled: ${PL%% *}"; rm -f "$PENDING"
fi
ST="$(PR state "$H")"
if [ "$ST" = "absent" ]; then
  for u in ${RLIST//,/ } ${RCSLIST//,/ }; do   # every reachable node must agree it's missing
    s2="$(P "$u" state "$H")" || continue
    [ "$s2" = absent ] || die "$u already has $H ($s2) while $R says absent: a node is behind; not deploying. Re-run in a minute"
  done
  D="$(PR testdeploy "$NEF" "$MAN" "$OWN")"
  [ "${D%% *}" = "HALT" ] || die "deploy test run: $D (nothing sent)"
  pass "deploy test run HALT, gasconsumed $(gas "$(echo "$D" | cut -d' ' -f2)") GAS (same on $UACS: $(P "$RCS" testdeploy "$NEF" "$MAN" "$OWN" | cut -d' ' -f1-2))"
  if [ "${DEPLOY:-0}" != 1 ]; then
    echo "  ⏸  $H is not on TestNet: a deploy is needed. Estimated cost: $(gas "$(echo "$D" | cut -d' ' -f2)") GAS system fee"
    echo "     (includes the minimum deployment fee) + about 0.001 GAS network fee, from $OWN."
    echo "     Nothing was sent. To deploy, re-run with DEPLOY=1."
    exit 3
  fi
  mkdir -p "$(dirname "$PENDING")"
  TXD="$(send "$WORK/deploy.log" contract deploy -a "$OWN" -i "$NEF" -m "$MAN")"
  [ -n "$TXD" ] && echo "0x$TXD" >"$PENDING"   # removed below once the outcome is known
  unknown "$WORK/deploy.log" deploy; grep -q 'VMState:[[:space:]]*HALT' "$WORK/deploy.log" || { tail -8 "$WORK/deploy.log"; die "deploy"; }
  rm -f "$PENDING"
  grep -q "Contract: ${H#0x}" "$WORK/deploy.log" || fail "deploy printed another hash than calc-hash"
  pass "deployed $H, tx 0x$TXD (sysfee + netfee, block: $(PR tx "$TXD"))"
  echo "DEPLOY_TX=0x$TXD" >>"$WORK/result.env"
else
  [ "$(echo "$ST" | cut -d' ' -f2)" = "$NEFSUM" ] && pass "already deployed: $H (id, checksum, name: $ST); not redeploying" \
    || die "$H exists with another NEF checksum ($ST vs $NEFSUM)"
fi
echo "CONTRACT=$H" >>"$WORK/result.env"

echo "== 3. Free test runs (nothing sent)"
S="$(PR test "$H" symbol -)"; DEC="$(PR test "$H" decimals -)"; OW="$(PR test "$H" getOwner -)"
echo "$S" | grep -q '"value":"REVNTw=="' && echo "$DEC" | grep -q '"value":"8"' && pass "symbol DEMO, decimals 8" || fail "reads: $S / $DEC"
OWNB64="$(python3 -c 'import sys,base64;print(base64.b64encode(bytes.fromhex(sys.argv[1][2:])[::-1]).decode())' "$(P "$R" hash160 "$OWN")")"
echo "$OW" | grep -q "\"value\":\"$OWNB64\"" && pass "getOwner = deployer (stack bytes $OWNB64, G12/G71)" || fail "getOwner: $OW"
M="$(PR test "$H" mint "$TO" "h:$TO" i:100)"
echo "$M" | grep -q '^FAULT .*No Authorization' && pass "mint signed by another account: FAULT 'No Authorization!' (test run only)" || fail "non-owner mint: $M"
BAL="$(PR balance "$H" "$OWN")"
OV="$(PR test "$H" transfer "$OWN" "h:$OWN" "h:$TO" "i:$((BAL + 1))" n)"
echo "$OV" | grep -q '^HALT .*"type":"Boolean","value":false' && pass "transfer of balance+1: HALT with false (G30; a wallet's abortOnFail would stop it)" || fail "over-balance: $OV"

echo "== 4. Real calls (each test-run first)"
# step <name> <expect-stack-regex> <method> <args for n3rpc test…> -- <args for neo-go invokefunction…>
step() {
  local name="$1" want="$2" method="$3"; shift 3
  local targs=() gargs=(); while [ "$1" != "--" ]; do targs+=("$1"); shift; done; shift; gargs=("$@")
  local t; t="$(PR test "$H" "$method" "$OWN" "${targs[@]}")"
  echo "$t" | grep -Eq "^HALT [0-9]+ $want" || { fail "$name: test run $t (not sent)"; return 1; }
  local tx; tx="$(send "$WORK/$method-$name.log" contract invokefunction -a "$OWN" "${H#0x}" "$method" "${gargs[@]}" -- "$OWN:CalledByEntry")"
  unknown "$WORK/$method-$name.log" "$name"; grep -q 'VMState:[[:space:]]*HALT' "$WORK/$method-$name.log" || { tail -6 "$WORK/$method-$name.log"; fail "$name: sent, not HALT"; return 1; }
  local log; log="$(PR applog "$tx")"
  case "$method" in transfer) echo "$log" | grep -q '"value":true' || { fail "$name: transfer returned $log"; return 1; } ;; esac
  echo "$log" | grep -q "\[\"$H\",\"Transfer\"\]" || { fail "$name: no Transfer event ($log)"; return 1; }
  pass "$name: tx 0x$tx, HALT$( [ "$method" = transfer ] && echo ', returned true'), Transfer event (sysfee + netfee, block: $(PR tx "$tx"))"
  echo "TX_$name=0x$tx" >>"$WORK/result.env"; LAST_TX="$tx"
}
B0="$BAL"; BT0="$(PR balance "$H" "$TO")"; BD0="$(PR balance "$H" "$RECIPIENT2")"
step mint '\[\{"type":"Any"\}\]' mint "h:$OWN" i:100000000000 -- "$OWN" 100000000000
step transfer '\[\{"type":"Boolean","value":true\}\]' transfer "h:$OWN" "h:$TO" i:150000000 n -- "$OWN" "$TO" 150000000 nil
step to_recipient2 '\[\{"type":"Boolean","value":true\}\]' transfer "h:$OWN" "h:$RECIPIENT2" i:1000000000 n -- "$OWN" "$RECIPIENT2" 1000000000 nil
B1="$(PR balance "$H" "$OWN")"; BT1="$(PR balance "$H" "$TO")"; BD1="$(PR balance "$H" "$RECIPIENT2")"
[ $((B1 - B0)) -eq $((100000000000 - 150000000 - 1000000000)) ] && [ $((BT1 - BT0)) -eq 150000000 ] && [ $((BD1 - BD0)) -eq 1000000000 ] \
  && pass "balances: owner +988.5, $TO +1.5, recipient 2 +10 DEMO (now $(gas "$B1") / $(gas "$BT1") / $(gas "$BD1"))" \
  || fail "balances: owner ${B0}→${B1}, to ${BT0}→${BT1}, recipient 2 ${BD0}→${BD1}"

echo "== 5. Same txs on a C# node ($RCS)"
for kv in $(cat "$WORK/result.env"); do
  case "$kv" in CONTRACT=*) continue ;; esac
  tx="${kv#*=}"; P "$RCS" waittx "$tx" 60 >/dev/null || { fail "${kv%%=*} not on $RCS after 60 s"; continue; }
  a="$(PR applog "$tx")"; b="$(P "$RCS" applog "$tx")"
  [ "$a" = "$b" ] && pass "${kv%%=*}: same vmstate, gas, stack and events on both nodes ($(echo "$a" | cut -d' ' -f1-2))" || fail "${kv%%=*}: NeoGo '$a' vs C# '$b'"
done
CS="$(P "$RCS" state "$H")"; [ "$CS" = "$(PR state "$H")" ] && pass "getcontractstate matches ($CS)" || fail "contract state differs: $CS"

echo "== 6. Cost"
GAS1="$(PR balance "$GAS" "$OWN")"
pass "n3-account GAS $(gas "$GAS0") → $(gas "$GAS1") (spent $(gas $((GAS0 - GAS1)))); TestNet height $(PR height)"
sed 's/^/  /' "$WORK/result.env"
rm -rf "$WORK/tpl"
[ "$FAILED" = 0 ] && echo "TESTNET DEPLOY: ALL PASSED" || { echo "TESTNET DEPLOY: SOME CHECKS FAILED (logs in $WORK)"; exit 1; }
