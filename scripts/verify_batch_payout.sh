#!/usr/bin/env bash
# G187 receiver side: can one receiver contract stop a batch payout to everyone, and what does
# try/catch or a pull (withdraw) design change? Runs on Neo-Express (C# node, devpack 3.11.3).
#   build Batcher + HostileReceiver (scripts/probes/batch-payout) -> throwaway Neo-Express chain
#   -> alice deploys both, funds Batcher 10 GAS -> batch_probe.py: test runs for each receiver mode
#   (accept / THROW / ASSERT / ABORT / out of GAS) x (push, push with try/catch, pull)
#   -> on chain: a wrapped batch with a THROWing receiver, then credit + one user withdraws
#   -> the same NEFs and test runs on a NeoGo privnet (public test wallet), compared with the C# node.
# No keys are read or printed: Neo-Express signs with its own throwaway wallets.
# Needs: .NET SDK (DOTNET_ROLL_FORWARD=Major without a .NET 10 runtime, G24), python3; for step 5
# neo-go + its module source (recipes/n3-go-contract-setup.md) and free ports 31334/21334 (GO_RPC_PORT, GO_P2P_PORT).
# Usage: bash scripts/verify_batch_payout.sh
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/batch-payout.XXXXXX")"
CHAIN="$WORK/chain.neo-express"
GAS=0xd2a4cff31913016155e38e474a2c06d08be276cf
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
step() { local label="$1" log="$2"; shift 2; if "$@" >"$log" 2>&1; then pass "$label"; return 0; fi; fail "$label (log: $log)"; tail -8 "$log" | sed 's/^/      /'; return 1; }
cd "$WORK" || exit 1
echo "work: $WORK"

echo "== 0. Tools"
command -v dotnet >/dev/null || { echo "  ❌ dotnet not found"; exit 1; }
if ! dotnet --list-runtimes | grep -q "Microsoft.NETCore.App 10\."; then export DOTNET_ROLL_FORWARD=Major; echo "  ⚠️  no .NET 10 runtime → DOTNET_ROLL_FORWARD=Major (G24)"; fi
step "tool manifest" "$WORK/t1.log" dotnet new tool-manifest
step "install Neo.Express" "$WORK/t2.log" dotnet tool install Neo.Express
NEOXP=(dotnet tool run neoxp --)
echo "    $(dotnet tool list | grep -i neo.express | awk '{print "Neo.Express", $2}')"

echo "== 1. Build"
cp -R "$REPO/scripts/probes/batch-payout" "$WORK/probe"
for p in Batcher HostileReceiver; do
  ( cd "$WORK/probe/$p" && dotnet build -m:1 ) >"$WORK/build-$p.log" 2>&1 && [ -f "$WORK/probe/$p/bin/sc/$p.nef" ] \
    && pass "build $p" || { fail "build $p (log: $WORK/build-$p.log)"; grep -E ' error ' "$WORK/build-$p.log" | head -5; exit 1; }
done

echo "== 2. Chain"
step "neoxp create" "$WORK/c1.log" "${NEOXP[@]}" create -o "$CHAIN" -f
"${NEOXP[@]}" run -i "$CHAIN" -s 1 >"$WORK/node.log" 2>&1 &
NODE_PID=$!
trap '"${NEOXP[@]}" stop -i "$CHAIN" >/dev/null 2>&1; kill $NODE_PID 2>/dev/null' EXIT
RPC="http://127.0.0.1:$(python3 -c "import json;print(json.load(open('$CHAIN'))['consensus-nodes'][0]['rpc-port'])")"
rpc() { curl -s -m 5 -X POST "$RPC" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
for i in $(seq 1 60); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getversion '[]' | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print('    node',r['useragent'])" 2>/dev/null && pass "node up ($RPC)" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
for w in alice bob carol; do step "wallet $w" "$WORK/w-$w.log" "${NEOXP[@]}" wallet create $w -i "$CHAIN"; done
step "fund alice 1000 GAS" "$WORK/f1.log" "${NEOXP[@]}" transfer 1000 gas genesis alice -i "$CHAIN"
addr() { python3 -c "import json,sys;c=json.load(open('$CHAIN'));print([a['script-hash'] for w in c['wallets'] if w['name']==sys.argv[1] for a in w['accounts']][0])" "$1"; }
ALICE=$(addr alice); BOB=$(addr bob); CAROL=$(addr carol)
h160() { python3 -c "import sys;sys.path.insert(0,'$REPO/scripts');from n3_contract import address_to_hash;print(address_to_hash(sys.argv[1]))" "$1"; }
BOBH=$(h160 "$BOB"); CAROLH=$(h160 "$CAROL")
echo "    alice $ALICE  bob $BOB ($BOBH)  carol $CAROL ($CAROLH)"

sleep 3
for p in Batcher HostileReceiver; do
  step "deploy $p" "$WORK/d-$p.log" "${NEOXP[@]}" contract deploy "$WORK/probe/$p/bin/sc/$p.nef" alice -i "$CHAIN"
  sleep 2
done
sleep 2
hash_of() { "${NEOXP[@]}" contract list -i "$CHAIN" 2>/dev/null | grep "^$1 " | grep -Eo '0x[0-9a-f]{40}'; }
B=$(hash_of Batcher); R=$(hash_of HostileReceiver)
[ -n "$B" ] && [ -n "$R" ] && pass "Batcher $B, HostileReceiver $R" || { fail "contracts not found"; exit 1; }
# `neoxp transfer` takes wallet names only, so pay the contract through GAS.transfer.
# In a neoxp invoke file a plain "0x…" string is a ByteArray in written order (byte-reversed vs the
# script hash); "#0x…", "#Name" or "@wallet" are Hash160 (G189). Show the trap first: 1 GAS to "0x…".
REV=0x$(python3 -c "import sys;print(bytes.fromhex(sys.argv[1][2:])[::-1].hex())" "$B")
cat > "$WORK/fund-wrong.neo-invoke.json" <<EOF
[{"contract": "$GAS", "operation": "transfer", "args": ["@alice", "$B", 100000000, null]}]
EOF
step "G189: alice sends 1 GAS to \"$B\" (plain 0x string)" "$WORK/f1w.log" "${NEOXP[@]}" contract invoke "$WORK/fund-wrong.neo-invoke.json" alice -i "$CHAIN"
cat > "$WORK/fund.neo-invoke.json" <<EOF
[{"contract": "$GAS", "operation": "transfer", "args": ["@alice", "#$B", 1000000000, null]}]
EOF
step "alice sends Batcher 10 GAS (\"#$B\")" "$WORK/f2.log" "${NEOXP[@]}" contract invoke "$WORK/fund.neo-invoke.json" alice -i "$CHAIN"
sleep 2
balq() { rpc invokefunction "[\"$GAS\",\"balanceOf\",[{\"type\":\"Hash160\",\"value\":\"$1\"}]]" | python3 -c "import json,sys;print(int(json.load(sys.stdin)['result']['stack'][0]['value'])/1e8)"; }
BW=$(balq "$B"); RW=$(balq "$REV")
[ "$BW" = "10.0" ] && [ "$RW" = "1.0" ] && pass "G189: Batcher holds 10 GAS; the plain-0x transfer went to the byte-reversed $REV (1 GAS, nobody's key)" \
  || fail "G189: Batcher $BW GAS, reversed hash $RW GAS (expected 10 and 1)"
sleep 2

echo "== 3. Test runs (batch_probe.py, nothing sent)"
python3 "$REPO/scripts/probes/batch-payout/batch_probe.py" "$RPC" "$B" "$R" "$ALICE" "$BOB" "$CAROL" >"$WORK/probe.out" 2>&1
PROBE_RC=$?
sed '$d' "$WORK/probe.out" | sed 's/^/    /'
tail -1 "$WORK/probe.out" > "$WORK/probe.json"
[ $PROBE_RC -eq 0 ] && pass "probe finished" || { fail "probe exit $PROBE_RC"; exit 1; }
# What the KB's G187 text says; each line checks one claim against the probe's results.
python3 - "$WORK/probe.json" <<'EOF' || FAILED=1
import json, sys
rows = {(r["mode"], r["kind"]): r for r in json.load(open(sys.argv[1]))}
ok = True
def check(label, cond):
    global ok; ok &= bool(cond); print(("  ✅ " if cond else "  ❌ ") + label)
check("accepting receiver: push pays all three", rows["accept", "push"]["vmstate"] == "HALT" and rows["accept", "push"]["delta"]["user2"] == 1)
for m in ("THROW", "ASSERT", "ABORT", "out of GAS"):
    check(f"{m} receiver: push batch FAULTs, nobody is paid", rows[m, "push"]["vmstate"] == "FAULT")
# A THROW in onNEP17Payment called by native GAS can't be caught either: the engine turns an
# exception that ends a context a native contract called into VMUnhandledException.
for m in ("THROW", "ASSERT", "ABORT", "out of GAS"):
    check(f"{m} receiver: try/catch doesn't help, the whole batch FAULTs", rows[m, "wrapped"]["vmstate"] == "FAULT")
for m in ("accept", "THROW", "ASSERT", "ABORT", "out of GAS"):
    r = rows[m, "pull"]
    check(f"{m} receiver: pull (credit + each user withdraws) pays user1 and user2",
          r["vmstate"] == "HALT" and r["delta"]["user1"] == 1 and r["delta"]["user2"] == 1)
sys.exit(0 if ok else 1)
EOF

echo "== 4. On chain (sent): a wrapped batch with a THROWing receiver, then the pull path"
bal() { rpc invokefunction "[\"$GAS\",\"balanceOf\",[{\"type\":\"Hash160\",\"value\":\"$1\"}]]" | python3 -c "import json,sys;print(int(json.load(sys.stdin)['result']['stack'][0]['value'])/1e8)"; }
txhash() { grep -Eo '0x[0-9a-f]{64}' "$1" | tail -1; }
applog() { local out; for i in $(seq 1 20); do out="$(rpc getapplicationlog "[\"$1\"]")"; echo "$out" | grep -q '"executions"' && break; sleep 1; done
  echo "$out" | python3 -c "import json,sys;e=json.load(sys.stdin)['result']['executions'][0];print(e['vmstate'],[n['eventname'] for n in e['notifications']],e.get('exception'))"; }
send() {  # label log account json
  printf '%s\n' "$4" > "$WORK/$2.neo-invoke.json"
  "${NEOXP[@]}" contract invoke "$WORK/$2.neo-invoke.json" "$3" -i "$CHAIN" >"$WORK/$2.log" 2>&1; sleep 2
  local a; a="$(applog "$(txhash "$WORK/$2.log")")"; echo "    $1: $a"; echo "$a" > "$WORK/$2.applog"
}
step "fund bob 1 GAS for fees" "$WORK/fb.log" "${NEOXP[@]}" transfer 1 gas alice bob -i "$CHAIN"; sleep 2
send "setMode 1 (alice)" s1 alice "[{\"contract\": \"#$R\", \"operation\": \"setMode\", \"args\": [1]}]"
B0=$(bal "$B")
send "payAllWrapped([bob, receiver, carol], 1 GAS) (alice)" s2 alice "[{\"contract\": \"#$B\", \"operation\": \"payAllWrapped\", \"args\": [[\"@bob\", \"#$R\", \"@carol\"], 100000000]}]"
B1=$(bal "$B"); C1=$(bal "$CAROLH")
grep -q '^FAULT .*receiver throws' "$WORK/s2.applog" && [ "$B0" = "$B1" ] && [ "$C1" = "0.0" ] \
  && pass "on chain: the wrapped batch FAULTed (\"receiver throws\"); batcher still $B1 GAS, carol 0" || fail "wrapped batch: $(cat "$WORK/s2.applog"), batcher $B0 → $B1, carol $C1"
send "credit([bob, receiver, carol], 1 GAS) (alice)" s3 alice "[{\"contract\": \"#$B\", \"operation\": \"credit\", \"args\": [[\"@bob\", \"#$R\", \"@carol\"], 100000000]}]"
send "withdraw(bob) (bob signs)" s4 bob "[{\"contract\": \"#$B\", \"operation\": \"withdraw\", \"args\": [\"@bob\"]}]"
B2=$(bal "$B")
grep -q "^HALT \['Transfer', 'Paid'\]" "$WORK/s4.applog" && [ "$(python3 -c "print(round($B1-$B2,8))")" = "1.0" ] \
  && pass "on chain: bob withdrew his 1 GAS while the receiver still throws (batcher $B1 → $B2)" || fail "withdraw: $(cat "$WORK/s4.applog"), batcher $B1 → $B2"

echo "== 5. Same NEFs on a NeoGo privnet (neo-go ${NEOGO_MOD:-v0.124.0} node)"
export PATH="$PATH:$HOME/go/bin"
GRP=${GO_RPC_PORT:-31334}; GPP=${GO_P2P_PORT:-21334}   # own ports, so a NeoGo node on the usual 30333 can keep running
GR=http://127.0.0.1:$GRP
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # NeoGo's public privnet test wallet (wallet1_solo.json, password "one")
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # its 1-of-1 committee account (holds the GAS)
MOD="$(go env GOMODCACHE 2>/dev/null || echo "$HOME/go/pkg/mod")/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.124.0}"
if ! command -v neo-go >/dev/null || [ ! -f "$MOD/config/protocol.privnet.docker.single.yml" ]; then
  echo "  ⚠️  neo-go or its module source missing: NeoGo stage skipped (recipes/n3-go-contract-setup.md)"
elif curl -s -m 1 "$GR" >/dev/null 2>&1; then
  echo "  ⚠️  port $GRP in use: NeoGo stage skipped (GO_RPC_PORT=… to pick another)"
else
  cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/wallet1*.json
  printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
  sed -e "s#/chains/single#$WORK/chain-go#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
      -e "s#node_single:20333#127.0.0.1:$GPP#" -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
      -e "s#- \":30333\"#- \"127.0.0.1:$GRP\"#" -e "s#- \":20333\" #- \"127.0.0.1:$GPP\" #" -e 's#- ":20001"#- "127.0.0.1:20902"#' \
      "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg-go.yml"
  neo-go node --config-file "$WORK/cfg-go.yml" >"$WORK/node-go.log" 2>&1 &
  GO_PID=$!
  trap '"${NEOXP[@]}" stop -i "$CHAIN" >/dev/null 2>&1; kill $NODE_PID $GO_PID 2>/dev/null' EXIT
  grpc() { curl -s -m 5 -X POST "$GR" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
  for i in $(seq 1 30); do grpc getblockcount '[]' | grep -q result && break; sleep 1; done
  vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
  echo "    node $(grpc getversion '[]' | python3 -c "import json,sys;print(json.load(sys.stdin)['result']['useragent'])")"
  neo-go wallet nep17 transfer -r "$GR" --wallet-config "$WORK/wc.yml" --from "$COM" --to "$OWN" --token GAS --amount 1000 --force --await >"$WORK/g-fund.log" 2>&1
  [ "$(vmstate "$WORK/g-fund.log")" = HALT ] && pass "fund deployer 1000 GAS" || fail "fund deployer (log: $WORK/g-fund.log)"
  for p in Batcher HostileReceiver; do
    neo-go contract deploy -r "$GR" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$WORK/probe/$p/bin/sc/$p.nef" -m "$WORK/probe/$p/bin/sc/$p.manifest.json" --force --await >"$WORK/g-d-$p.log" 2>&1
    [ "$(vmstate "$WORK/g-d-$p.log")" = HALT ] && pass "deploy $p" || fail "deploy $p (log: $WORK/g-d-$p.log)"
  done
  GB=0x$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/g-d-Batcher.log" | awk '{print $2}'); GRV=0x$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/g-d-HostileReceiver.log" | awk '{print $2}')
  GBA=$(python3 "$REPO/scripts/n3_contract.py" address "$GR" "$GB" 2>"$WORK/g-addr.err" | tail -1)
  case "$GBA" in N*) pass "Batcher $GB → address $GBA (asked the chain, n3_contract.py)";; *) fail "Batcher address: $(cat "$WORK/g-addr.err")";; esac
  neo-go wallet nep17 transfer -r "$GR" --wallet-config "$WORK/wc.yml" --from "$OWN" --to "$GBA" --token GAS --amount 10 --force --await >"$WORK/g-fund2.log" 2>&1
  [ "$(vmstate "$WORK/g-fund2.log")" = HALT ] && pass "Batcher funded 10 GAS" || fail "fund Batcher (log: $WORK/g-fund2.log)"
  # two unused addresses (test runs need no keys): hashes 0x11…11 and 0x22…22
  read U1 U2 < <(python3 -c "import sys;sys.path.insert(0,'$REPO/scripts');from n3_contract import hash_to_address as a;print(a('0x'+'11'*20),a('0x'+'22'*20))")
  python3 "$REPO/scripts/probes/batch-payout/batch_probe.py" "$GR" "$GB" "$GRV" "$OWN" "$U1" "$U2" >"$WORK/g-probe.out" 2>&1 || fail "NeoGo probe exit $?"
  sed '$d' "$WORK/g-probe.out" | sed 's/^/    /'
  tail -1 "$WORK/g-probe.out" > "$WORK/g-probe.json"
  python3 - "$WORK/probe.json" "$WORK/g-probe.json" <<'EOF' || FAILED=1
import json, sys
cs = {(r["mode"], r["kind"]): r for r in json.load(open(sys.argv[1]))}
go = {(r["mode"], r["kind"]): r for r in json.load(open(sys.argv[2]))}
same = [k for k in cs if cs[k]["vmstate"] == go[k]["vmstate"] and cs[k].get("delta") == go[k].get("delta")]
diff = [k for k in cs if k not in same]
for k in diff: print(f"    differs {k}: C# {cs[k]['vmstate']} {cs[k].get('exception')} vs NeoGo {go[k]['vmstate']} {go[k].get('exception')}")
gas = [k for k in cs if cs[k]["vmstate"] == "HALT" and cs[k]["gas"] != go[k]["gas"]]
print(("  ✅ " if not diff else "  ❌ ") + f"NeoGo gives the same VM state and balance changes as the C# node in {len(same)}/{len(cs)} runs"
      + (f" (gas differs in {len(gas)} HALT runs)" if gas else " (same gas)"))
sys.exit(0 if not diff else 1)
EOF
fi

echo
[ $FAILED -eq 0 ] && echo "ALL PASSED (work: $WORK)" || { echo "SOME CHECKS FAILED (work: $WORK)"; exit 1; }
