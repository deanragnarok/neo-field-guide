#!/usr/bin/env bash
# End-to-end N3 check on a throwaway Neo-Express chain (no real funds, nothing public):
#   install neoxp (local tool) -> scaffold + build C# NEP-17 ($NEO_VERSION, default 3.11.3) -> create chain -> run node
#   -> policy sync MainNet -> deploy -> mint -> transfer -> unauthorised transfer returns false
#   -> burn the whole supply and read totalSupply's raw stack type (G67) -> stop
# Everything lives in a temp folder. Takes ~3-6 min first time.
# Usage: bash scripts/verify_n3_e2e.sh
set -uo pipefail
NEO_VERSION="${NEO_VERSION:-3.11.3}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-n3-e2e.XXXXXX")"
CHAIN="$WORK/chain.neo-express"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
step() { local label="$1" log="$2"; shift 2; if "$@" >"$log" 2>&1; then pass "$label"; return 0; fi; fail "$label (log: $log)"; tail -8 "$log" | sed 's/^/      /'; return 1; }
cd "$WORK" || exit 1

echo "== 1. Prerequisites"
command -v dotnet >/dev/null || { echo "  ❌ dotnet not found"; exit 1; }
echo "  .NET SDK $(dotnet --version)"
if ! dotnet --list-runtimes | grep -q "Microsoft.NETCore.App 10\."; then export DOTNET_ROLL_FORWARD=Major; echo "  ⚠️  no .NET 10 runtime → DOTNET_ROLL_FORWARD=Major (G24)"; fi
if [ "$(uname)" = Darwin ]; then
  if command -v brew >/dev/null && brew list rocksdb >/dev/null 2>&1; then pass "rocksdb (brew) present"
  else echo "  ⚠️  Neo-Express on macOS needs RocksDB: run 'brew install rocksdb' then re-run this script."; exit 1; fi
fi

echo "== 2. Neo-Express (local tool)"
step "tool manifest" "$WORK/t1.log" dotnet new tool-manifest
step "install Neo.Express" "$WORK/t2.log" dotnet tool install Neo.Express
NEOXP=(dotnet tool run neoxp --)
echo "    $(dotnet tool list | grep -i neo.express | awk '{print "Neo.Express", $2}')"

echo "== 3. Build NEP-17 contract (template $NEO_VERSION, bumped per G25, sequential build per G29)"
step "install template" "$WORK/b1.log" dotnet new install "Neo.SmartContract.Template::$NEO_VERSION" --force
step "scaffold" "$WORK/b2.log" dotnet new neocontractnep17 -n E2EToken -o E2EToken
find E2EToken -name '*.csproj' -exec sed -i.bak -E "s#(Include=\"Neo[^\"]*\" Version=\")[^\"]*\"#\1$NEO_VERSION\"#g" {} + ; find E2EToken -name '*.bak' -delete
find E2EToken -name dotnet-tools.json -exec python3 -c 'import json,sys;p,v=sys.argv[1:];d=json.load(open(p));d["tools"]["neo.compiler.csharp"]["version"]=v;json.dump(d,open(p,"w"),indent=2)' {} "$NEO_VERSION" \;
step "build" "$WORK/b3.log" dotnet build E2EToken -m:1
NEF="$(find E2EToken -path '*/bin/sc/*.nef' | head -1)"; [ -n "$NEF" ] && pass "artifact $NEF" || { fail "no .nef"; exit 1; }

echo "== 4. Chain"
step "neoxp create" "$WORK/c1.log" "${NEOXP[@]}" create -o "$CHAIN" -f
"${NEOXP[@]}" run -i "$CHAIN" -s 1 >"$WORK/node.log" 2>&1 &
NODE_PID=$!
trap '"${NEOXP[@]}" stop -i "$CHAIN" >/dev/null 2>&1; kill $NODE_PID 2>/dev/null' EXIT
RPC_PORT="$(python3 -c "import json;print(json.load(open('$CHAIN'))['consensus-nodes'][0]['rpc-port'])")"
for i in $(seq 1 60); do
  if curl -s -m 2 -X POST "http://127.0.0.1:$RPC_PORT" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}' | grep -q result; then break; fi; sleep 1
done
curl -s -m 2 -X POST "http://127.0.0.1:$RPC_PORT" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getversion","params":[]}' | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print('    node',r['useragent'],'hardforks',[h['name'] for h in r['protocol'].get('hardforks',[])])" 2>/dev/null && pass "node up on :$RPC_PORT" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }

echo "== 5. Accounts + policy"
step "wallet alice" "$WORK/w1.log" "${NEOXP[@]}" wallet create alice -i "$CHAIN"
step "wallet bob"   "$WORK/w2.log" "${NEOXP[@]}" wallet create bob -i "$CHAIN"
step "fund alice 1000 GAS" "$WORK/w3.log" "${NEOXP[@]}" transfer 1000 gas genesis alice -i "$CHAIN"
sleep 2
"${NEOXP[@]}" policy get -i "$CHAIN" > "$WORK/policy-before.txt" 2>&1
if step "policy sync MainNet (G18)" "$WORK/p1.log" "${NEOXP[@]}" policy sync MainNet --account genesis -i "$CHAIN"; then
  sleep 2; "${NEOXP[@]}" policy get -i "$CHAIN" > "$WORK/policy-after.txt" 2>&1
  echo "    policy before → after:"; paste -d'|' "$WORK/policy-before.txt" "$WORK/policy-after.txt" | sed 's/^/      /' | head -14
fi

echo "== 6. Deploy + invoke"
# Neo.Express 3.11.3 pads deploys (0.1 GAS + --gas, default 1) and reports a FAULTed deploy as an error;
# 3.10.1 printed "submitted" for a deploy that FAULTed for lack of system fee (G58). So every write below is
# checked on chain instead of trusting the exit code.
CM=0xfffdc93764dbaddd97c48f252a53ea4643faa3fd
txhash() { grep -Eo '0x[0-9a-fA-F]{64}' "$1" | tail -1; }
tx_state() {  # prints "HALT"/"FAULT ..." for a tx hash, waiting up to ~15 s for it to be persisted
  local h="$1" out
  [ -z "$h" ] && { echo "NO-TX-HASH"; return 1; }
  for i in $(seq 1 15); do
    out="$("${NEOXP[@]}" show transaction "$h" -i "$CHAIN" 2>/dev/null)"
    if printf '%s' "$out" | grep -q '"application-log"'; then
      printf '%s' "$out" | python3 -c '
import json,sys
d=json.load(sys.stdin); tx=d["transaction"]; ex=d["application-log"]["executions"][0]
print(ex["vmstate"], "| sysfee", tx.get("sysfee"), "| gasconsumed", ex.get("gasconsumed"), "|", (ex.get("exception") or "")[:160])'
      return 0
    fi
    sleep 1
  done
  echo "NOT-PERSISTED"; return 1
}
has_contract() { "${NEOXP[@]}" contract list -i "$CHAIN" 2>/dev/null | grep -q E2EToken; }
checked() {  # label log cmd... : run, then require HALT on chain
  local label="$1" log="$2"; shift 2
  if ! "$@" >"$log" 2>&1; then fail "$label (log: $log)"; tail -8 "$log" | sed 's/^/      /'; return 1; fi
  local st; st="$(tx_state "$(txhash "$log")")"
  case "$st" in HALT*) pass "$label → $st";; *) fail "$label → $st (log: $log)";; esac
}

"${NEOXP[@]}" contract deploy "$NEF" alice -i "$CHAIN" >"$WORK/d1.log" 2>&1; rc=$?
D1="$(txhash "$WORK/d1.log")"; D1_STATE="$(tx_state "$D1")"
echo "    contract deploy: exit $rc, tx ${D1:-none} → $D1_STATE"
if has_contract; then
  pass "deploy via 'contract deploy' (alice = owner)"
else
  echo "  ⚠️  'contract deploy' reported exit $rc but no E2EToken on chain (G58). Retrying through ContractManagement.deploy with --gas 1"
  NEF_ABS="$WORK/$NEF"; MAN_ABS="${NEF_ABS%.nef}.manifest.json"
  MAN_ARG="$(python3 -c 'import json,sys;print(json.dumps({"type":"String","value":open(sys.argv[1]).read()}))' "$MAN_ABS")"
  checked "deploy via 'contract run ContractManagement deploy … --gas 1'" "$WORK/d2.log" \
    "${NEOXP[@]}" contract run "$CM" deploy "file://$NEF_ABS" "$MAN_ARG" -a alice --gas 1 -i "$CHAIN"
  has_contract && pass "E2EToken listed on chain" || { fail "E2EToken still not on chain"; tail -20 "$WORK/d2.log" | sed 's/^/      /'; }
fi
echo "    contract list: $("${NEOXP[@]}" contract list -i "$CHAIN" 2>&1 | tr -d '\n' | head -c 300)"

run_r() { "${NEOXP[@]}" contract run E2EToken "$@" --results -i "$CHAIN" 2>&1; }
echo "    symbol: $(run_r symbol | tr -d '\n' | head -c 300)"
checked "mint 1000.00000000 to alice" "$WORK/i1.log" "${NEOXP[@]}" contract run E2EToken mint @alice 100000000000 -a alice -i "$CHAIN"
echo "    balanceOf alice: $(run_r balanceOf @alice | tr -d '\n' | head -c 300)"
checked "transfer 1.0 alice→bob" "$WORK/i2.log" "${NEOXP[@]}" contract run E2EToken transfer @alice @bob 100000000 "" -a alice -i "$CHAIN"
echo "    balanceOf bob: $(run_r balanceOf @bob | tr -d '\n' | head -c 300)"
echo "    unauthorised (bob signs, moves alice's tokens) → expect stack false, state HALT (G30):"
"${NEOXP[@]}" contract run E2EToken transfer @alice @bob 100000000 "" -a bob --results -i "$CHAIN" 2>&1 | tr -d '\n' | head -c 400 | sed 's/^/      /'; echo
echo "    non-owner mint → expect FAULT:"
"${NEOXP[@]}" contract run E2EToken mint @bob 1 -a bob --results -i "$CHAIN" 2>&1 | tr -d '\n' | head -c 400 | sed 's/^/      /'; echo

echo "== 7. Burn the whole supply → totalSupply stack type (G67 for NEP-17)"
TOKEN_HASH="$("${NEOXP[@]}" contract list -i "$CHAIN" 2>/dev/null | grep E2EToken | grep -Eo '0x[0-9a-fA-F]{40}' | head -1)"
# Raw RPC result (not neoxp's formatting): prints "<state> <type> <decoded int>". ByteString is decoded as little-endian signed.
raw_call() {
  curl -s -m 5 -X POST "http://127.0.0.1:$RPC_PORT" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"invokefunction\",\"params\":[\"$TOKEN_HASH\",\"$1\",[${2:-}]]}" \
    | python3 -c '
import json,sys,base64
r=json.load(sys.stdin)["result"]; s=r["stack"][0]; v=s.get("value")
n=int(v) if s["type"]=="Integer" else int.from_bytes(base64.b64decode(v),"little",signed=True) if s["type"]=="ByteString" else None
print(r["state"], s["type"], n)'
}
echo "    totalSupply before burn: $(raw_call totalSupply)  ← Integer with devpack 3.11.3; ByteString with ≤ 3.10.2 (G67)"
ALICE_BAL="$(run_r balanceOf @alice | tr -d '\n' | grep -Eo 'Result Stack:[[:space:]]*[0-9]+' | grep -Eo '[0-9]+$')"
echo "    balanceOf(alice): $ALICE_BAL"
checked "owner burns bob's 1.0" "$WORK/k1.log" "${NEOXP[@]}" contract run E2EToken burn @bob 100000000 -a alice -i "$CHAIN"
[ -n "$ALICE_BAL" ] || fail "could not read balanceOf(alice)"
checked "owner burns alice's $ALICE_BAL" "$WORK/k2.log" "${NEOXP[@]}" contract run E2EToken burn @alice "$ALICE_BAL" -a alice -i "$CHAIN"
AFTER="$(raw_call totalSupply)"; echo "    totalSupply after burning everything: $AFTER"
case "$AFTER" in
  "HALT ByteString 0") pass "totalSupply == 0, returned as ByteString (G67 applies to NEP-17)";;
  "HALT Integer 0")    pass "totalSupply == 0, returned as Integer (G67 does not apply)";;
  *) fail "unexpected totalSupply after burn: $AFTER";;
esac

echo
[ "${DOTNET_ROLL_FORWARD:-}" = Major ] && echo "NOTE: ran with DOTNET_ROLL_FORWARD=Major"
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS RAN (check the printed stack values above)"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
echo "Paste this whole output back to Claude."
exit "$FAILED"
