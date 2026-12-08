#!/usr/bin/env bash
# Shared Neo-Express smoke test for the N3 starter templates (Go, Java) that expose
# owner() / balanceOf(Hash160) / mint(Hash160,int), owner set from the deploy tx sender.
#   throwaway chain -> policy sync MainNet -> deploy as alice (G58 fallback) -> owner == alice
#   -> balanceOf unknown == 0 -> mint 10 (alice) -> non-owner mint FAULTs
# Usage: bash scripts/neoxp_smoke.sh /abs/path/Contract.nef <ManifestName>
#        (manifest must sit next to the NEF as <same basename>.manifest.json)
set -uo pipefail
NEF="${1:?nef path}"; NAME="${2:?manifest name}"
case "$NEF" in /*) ;; *) NEF="$PWD/$NEF";; esac
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neoxp-smoke.XXXXXX")"
CHAIN="$WORK/chain.neo-express"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
step() { local label="$1" log="$2"; shift 2; if "$@" >"$log" 2>&1; then pass "$label"; return 0; fi; fail "$label (log: $log)"; tail -8 "$log" | sed 's/^/      /'; return 1; }
cd "$WORK" || exit 1

echo "== A. Neo-Express (local tool)"
command -v dotnet >/dev/null || { echo "  ❌ dotnet not found"; exit 1; }
if ! dotnet --list-runtimes | grep -q "Microsoft.NETCore.App 10\."; then export DOTNET_ROLL_FORWARD=Major; echo "  ⚠️  no .NET 10 runtime → DOTNET_ROLL_FORWARD=Major (G24)"; fi
step "tool manifest" "$WORK/t1.log" dotnet new tool-manifest
step "install Neo.Express" "$WORK/t2.log" dotnet tool install Neo.Express
NEOXP=(dotnet tool run neoxp --)
echo "    $(dotnet tool list | grep -i neo.express | awk '{print "Neo.Express", $2}')"

echo "== B. Chain"
step "neoxp create" "$WORK/c1.log" "${NEOXP[@]}" create -o "$CHAIN" -f
"${NEOXP[@]}" run -i "$CHAIN" -s 1 >"$WORK/node.log" 2>&1 &
NODE_PID=$!
trap '"${NEOXP[@]}" stop -i "$CHAIN" >/dev/null 2>&1; kill $NODE_PID 2>/dev/null' EXIT
RPC_PORT="$(python3 -c "import json;print(json.load(open('$CHAIN'))['consensus-nodes'][0]['rpc-port'])")"
for i in $(seq 1 60); do
  if curl -s -m 2 -X POST "http://127.0.0.1:$RPC_PORT" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}' | grep -q result; then break; fi; sleep 1
done
curl -s -m 2 -X POST "http://127.0.0.1:$RPC_PORT" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getversion","params":[]}' | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print('    node',r['useragent'],'hardforks',[h['name'] for h in r['protocol'].get('hardforks',[])])" 2>/dev/null && pass "node up on :$RPC_PORT" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }

echo "== C. Accounts + policy"
step "wallet alice" "$WORK/w1.log" "${NEOXP[@]}" wallet create alice -i "$CHAIN"
step "wallet bob"   "$WORK/w2.log" "${NEOXP[@]}" wallet create bob -i "$CHAIN"
step "fund alice 1000 GAS" "$WORK/w3.log" "${NEOXP[@]}" transfer 1000 gas genesis alice -i "$CHAIN"
sleep 2
"${NEOXP[@]}" policy get -i "$CHAIN" > "$WORK/policy-before.txt" 2>&1
if step "policy sync MainNet (G18)" "$WORK/p1.log" "${NEOXP[@]}" policy sync MainNet --account genesis -i "$CHAIN"; then
  sleep 2; "${NEOXP[@]}" policy get -i "$CHAIN" > "$WORK/policy-after.txt" 2>&1
  echo "    policy before → after:"; paste -d'|' "$WORK/policy-before.txt" "$WORK/policy-after.txt" | sed 's/^/      /' | head -14
fi

echo "== D. Deploy + invoke"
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
has_contract() { "${NEOXP[@]}" contract list -i "$CHAIN" 2>/dev/null | grep -q "$NAME"; }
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
  echo "  ⚠️  'contract deploy' reported exit $rc but no $NAME on chain (G58). Retrying through ContractManagement.deploy with --gas 1"
  NEF_ABS="$NEF"; MAN_ABS="${NEF_ABS%.nef}.manifest.json"
  MAN_ARG="$(python3 -c 'import json,sys;print(json.dumps({"type":"String","value":open(sys.argv[1]).read()}))' "$MAN_ABS")"
  checked "deploy via 'contract run ContractManagement deploy … --gas 1'" "$WORK/d2.log" \
    "${NEOXP[@]}" contract run "$CM" deploy "file://$NEF_ABS" "$MAN_ARG" -a alice --gas 1 -i "$CHAIN"
  has_contract && pass "$NAME listed on chain" || { fail "$NAME still not on chain"; tail -20 "$WORK/d2.log" | sed 's/^/      /'; }
fi

run_r() { "${NEOXP[@]}" contract run "$NAME" "$@" --results -i "$CHAIN" 2>&1 | tr -d '\n' | head -c 300; }
OWNER_OUT="$(run_r owner)"
ALICE_HASH="$("${NEOXP[@]}" wallet list -i "$CHAIN" 2>/dev/null | grep -A3 -i '^alice' | grep -oE '0x[0-9a-f]{40}' | head -1)"
ALICE_LE="$(python3 -c 'import sys;print(bytes.fromhex(sys.argv[1][2:])[::-1].hex())' "$ALICE_HASH")"
if printf '%s' "$OWNER_OUT" | grep -q "$ALICE_LE"; then pass "owner() == alice $ALICE_HASH (deploy tx sender, G53)"; else fail "owner() = $OWNER_OUT, alice = $ALICE_HASH"; fi
printf '%s' "$(run_r balanceOf @bob)" | grep -q 'Result Stack:  0$' && pass "balanceOf(unknown) = 0" || fail "balanceOf(unknown): $(run_r balanceOf @bob)"
checked "mint 10 to bob (alice signs)" "$WORK/i1.log" "${NEOXP[@]}" contract run "$NAME" mint @bob 10 -a alice -i "$CHAIN"
printf '%s' "$(run_r balanceOf @bob)" | grep -q 'Result Stack:  10$' && pass "balanceOf(bob) = 10" || fail "balanceOf(bob): $(run_r balanceOf @bob)"
NM="$("${NEOXP[@]}" contract run "$NAME" mint @bob 1 -a bob --results -i "$CHAIN" 2>&1 | tr -d '\n')"
printf '%s' "$NM" | grep -q 'FAULT' && printf '%s' "$NM" | grep -q 'only owner' && pass "non-owner mint FAULTs with 'only owner'" || fail "non-owner mint: $NM"

echo
echo "Neo-Express work folder: $WORK  (safe to delete)"
exit $FAILED
