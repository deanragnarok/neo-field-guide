#!/usr/bin/env bash
# Verifies templates/n3-csharp-nep11 (C# NEP-11 NFT) end to end:
#   1. copy template -> build (-m:1, G29) -> unit tests
#   2. throwaway Neo-Express chain -> policy sync MainNet -> deploy as alice (G58 fallback)
#      -> mint to bob -> ownerOf/properties/balanceOf -> bob transfers to alice
#      -> non-holder transfer returns false (G30) -> non-holder burn FAULTs -> holder burns
#   3. tokensOf over RPC with iterate.py; the "Your NFTs" page (web/): nft-test.mjs, then page-test.mjs in headless
#      Chromium (Playwright; npm install in test/ on first run; SKIP_PAGE=1 skips it)
# Touches nothing outside a temp folder. ~2-3 min.
# Usage: bash scripts/verify_csharp_nep11.sh
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-nep11-verify.XXXXXX")"
CHAIN="$WORK/chain.neo-express"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
step() { local label="$1" log="$2"; shift 2; if "$@" >"$log" 2>&1; then pass "$label"; return 0; fi; fail "$label (log: $log)"; grep -E "error|Failed|FAULT|Exception" "$log" | sort -u | head -8 | sed 's/^/      /'; return 1; }

echo "== 1. Build + unit tests"
command -v dotnet >/dev/null || { echo "  ❌ dotnet not found"; exit 1; }
if ! dotnet --list-runtimes | grep -q "Microsoft.NETCore.App 10\."; then export DOTNET_ROLL_FORWARD=Major; echo "  ⚠️  no .NET 10 runtime → DOTNET_ROLL_FORWARD=Major (G24)"; fi
cp -R "$REPO/templates/n3-csharp-nep11" "$WORK/src"
rm -rf "$WORK/src/test/node_modules"
cd "$WORK/src" || exit 1
if ! dotnet build -m:1 >"$WORK/b1.log" 2>&1; then
  echo "    first build failed ($(grep -oE 'already exists|being used by another process' "$WORK/b1.log" | sort -u | tr '\n' ' ')); retrying once (G29)"
  step "build (retry)" "$WORK/b2.log" dotnet build -m:1 || exit 1
else pass "build"; fi
NEF="$WORK/src/Gallery/bin/sc/GalleryNft.nef"
[ -f "$NEF" ] && pass "artifact GalleryNft.nef ($(wc -c <"$NEF" | tr -d ' ') bytes)" || { fail "no NEF"; exit 1; }
step "unit tests" "$WORK/t.log" dotnet test -m:1
grep -hE "Passed!|Failed!" "$WORK/t.log" | head -1 | sed 's/^ */      /'

echo "== 2. Neo-Express"
cd "$WORK" || exit 1
step "tool manifest" "$WORK/n1.log" dotnet new tool-manifest
step "install Neo.Express" "$WORK/n2.log" dotnet tool install Neo.Express
NEOXP=(dotnet tool run neoxp --)
echo "    $(dotnet tool list | grep -i neo.express | awk '{print "Neo.Express", $2}')"
step "neoxp create" "$WORK/c1.log" "${NEOXP[@]}" create -o "$CHAIN" -f
"${NEOXP[@]}" run -i "$CHAIN" -s 1 >"$WORK/node.log" 2>&1 &
NODE_PID=$!
trap '"${NEOXP[@]}" stop -i "$CHAIN" >/dev/null 2>&1; kill $NODE_PID 2>/dev/null' EXIT
RPC_PORT="$(python3 -c "import json;print(json.load(open('$CHAIN'))['consensus-nodes'][0]['rpc-port'])")"
RPC="http://127.0.0.1:$RPC_PORT"
for i in $(seq 1 60); do curl -s -m 2 -X POST "$RPC" -d '{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}' | grep -q result && break; sleep 1; done
pass "node up on :$RPC_PORT"
step "wallet alice" "$WORK/w1.log" "${NEOXP[@]}" wallet create alice -i "$CHAIN"
step "wallet bob"   "$WORK/w2.log" "${NEOXP[@]}" wallet create bob -i "$CHAIN"
step "fund alice 1000 GAS" "$WORK/w3.log" "${NEOXP[@]}" transfer 1000 gas genesis alice -i "$CHAIN"
step "fund bob 10 GAS"     "$WORK/w4.log" "${NEOXP[@]}" transfer 10 gas genesis bob -i "$CHAIN"
sleep 2
step "policy sync MainNet (G18)" "$WORK/p1.log" "${NEOXP[@]}" policy sync MainNet --account genesis -i "$CHAIN"
sleep 2

CM=0xfffdc93764dbaddd97c48f252a53ea4643faa3fd
txhash() { grep -Eo '0x[0-9a-fA-F]{64}' "$1" | tail -1; }
# applog <txhash>: prints JSON {vmstate, gasconsumed, stack, exception} once persisted
applog() {
  local h="$1" out
  for i in $(seq 1 20); do
    out="$(curl -s -X POST "$RPC" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getapplicationlog\",\"params\":[\"$h\"]}")"
    if printf '%s' "$out" | grep -q '"executions"'; then
      printf '%s' "$out" | python3 -c 'import json,sys;e=json.load(sys.stdin)["result"]["executions"][0];print(json.dumps({k:e.get(k) for k in ("vmstate","gasconsumed","stack","exception")}))'
      return 0
    fi; sleep 1
  done; echo '{"vmstate":"NOT-PERSISTED"}'
}
field() { python3 -c 'import json,sys;d=json.loads(sys.argv[1]);print(eval(sys.argv[2]))' "$1" "$2"; }
# send <label> <account> <method> args... : signed invoke, prints applog JSON into $LAST
send() {
  local label="$1" acct="$2"; shift 2
  "${NEOXP[@]}" contract run GalleryNft "$@" -a "$acct" -i "$CHAIN" >"$WORK/s.log" 2>&1
  LAST="$(applog "$(txhash "$WORK/s.log")")"
  echo "    $label → $(field "$LAST" 'd["vmstate"]') gas $(field "$LAST" 'd["gasconsumed"]') $(field "$LAST" '(d.get("exception") or "")[:80]')"
}
# call <method> args... : test-invoke over RPC (no tx), prints result JSON
call() {
  python3 - "$RPC" "$CONTRACT" "$@" <<'PY'
import json, sys, urllib.request
rpc, h, method, *args = sys.argv[1:]
params = []
for a in args:
    t, v = a.split(":", 1)
    params.append({"type": t, "value": v})
req = {"jsonrpc": "2.0", "id": 1, "method": "invokefunction", "params": [h, method, params]}
r = json.load(urllib.request.urlopen(urllib.request.Request(rpc, json.dumps(req).encode(), {"content-type": "application/json"})))["result"]
print(json.dumps({"state": r["state"], "stack": r["stack"], "exception": r.get("exception")}))
PY
}

"${NEOXP[@]}" contract deploy "$NEF" alice -i "$CHAIN" >"$WORK/d1.log" 2>&1
if "${NEOXP[@]}" contract list -i "$CHAIN" 2>/dev/null | grep -q GalleryNft; then
  D="$(applog "$(txhash "$WORK/d1.log")")"; pass "deploy via 'contract deploy' (gasconsumed $(field "$D" 'd["gasconsumed"]'); neoxp 3.11.3 charges ~1.1 GAS more unless --gas 0, G58)"
else
  echo "  ⚠️  'contract deploy' left no GalleryNft on chain (G58). Retrying through ContractManagement.deploy --gas 1"
  MAN_ARG="$(python3 -c 'import json,sys;print(json.dumps({"type":"String","value":open(sys.argv[1]).read()}))' "${NEF%.nef}.manifest.json")"
  "${NEOXP[@]}" contract run "$CM" deploy "file://$NEF" "$MAN_ARG" -a alice --gas 1 -i "$CHAIN" >"$WORK/d2.log" 2>&1
  D="$(applog "$(txhash "$WORK/d2.log")")"
  [ "$(field "$D" 'd["vmstate"]')" = HALT ] && pass "deploy via ContractManagement (gas $(field "$D" 'd["gasconsumed"]'))" || { fail "deploy: $D"; exit 1; }
fi
CONTRACT="$("${NEOXP[@]}" contract get GalleryNft -i "$CHAIN" 2>/dev/null | python3 -c 'import json,sys;d=json.load(sys.stdin);d=d[0] if isinstance(d,list) else d;print(d["hash"])')"
echo "    contract $CONTRACT"
ALICE="$("${NEOXP[@]}" wallet list -i "$CHAIN" 2>/dev/null | grep -A3 -i '^alice' | grep -oE '0x[0-9a-f]{40}' | head -1)"
BOB="$("${NEOXP[@]}" wallet list -i "$CHAIN" 2>/dev/null | grep -A3 -i '^bob' | grep -oE '0x[0-9a-f]{40}' | head -1)"
le() { python3 -c 'import sys;print(bytes.fromhex(sys.argv[1][2:])[::-1].hex())' "$1"; }
b64hex() { python3 -c 'import base64,sys;print(base64.b64decode(sys.argv[1]).hex())' "$1"; }

typeof() { local R; R="$(call "$@")"; field "$R" 'd["stack"][0]["type"]+":"+repr(d["stack"][0].get("value"))'; }
echo "    stack types before mint: totalSupply $(typeof totalSupply) | balanceOf(bob) $(typeof balanceOf "Hash160:$BOB")"
R="$(call getOwner)"; [ "$(b64hex "$(field "$R" 'd["stack"][0]["value"]')")" = "$(le "$ALICE")" ] && pass "getOwner == alice (G53)" || fail "getOwner: $R"
send "mint to bob (alice)" alice mint @bob "Sunrise" "first light" "https://example.com/1.png"
[ "$(field "$LAST" 'd["vmstate"]')" = HALT ] && pass "mint HALT" || fail "mint: $LAST"
TOKEN_B64="$(field "$LAST" 'd["stack"][0]["value"]')"; TOKEN_HEX="$(b64hex "$TOKEN_B64")"
echo "    tokenId (${#TOKEN_HEX} hex chars): $TOKEN_HEX"
R="$(call ownerOf "ByteArray:$TOKEN_B64")"; [ "$(b64hex "$(field "$R" 'd["stack"][0]["value"]')")" = "$(le "$BOB")" ] && pass "ownerOf(token) == bob" || fail "ownerOf: $R"
R="$(call balanceOf "Hash160:$BOB")"; [ "$(field "$R" 'd["stack"][0]["value"]')" = 1 ] && pass "balanceOf(bob) = 1" || fail "balanceOf: $R"
R="$(call properties "ByteArray:$TOKEN_B64")"
NAMEV="$(field "$R" '[__import__("base64").b64decode(e["value"]["value"]).decode() for e in d["stack"][0]["value"] if __import__("base64").b64decode(e["key"]["value"])==b"name"][0]')"
[ "$NAMEV" = Sunrise ] && pass "properties(token).name = Sunrise" || fail "properties: $R"

# neoxp takes the 32-byte tokenId as "0x<hex in stored byte order>" (verified: holder transfer below moves the token).
send "non-holder transfer (alice signs)" alice transfer @alice "0x$TOKEN_HEX" ""
echo "      result stack: $(field "$LAST" 'd["stack"]') (false = not the holder, G30)"
R="$(call ownerOf "ByteArray:$TOKEN_B64")"; [ "$(b64hex "$(field "$R" 'd["stack"][0]["value"]')")" = "$(le "$BOB")" ] && pass "still owned by bob" || fail "owner changed: $R"

send "holder transfer bob → alice (bob signs)" bob transfer @alice "0x$TOKEN_HEX" ""
echo "    after transfer: balanceOf(bob) $(typeof balanceOf "Hash160:$BOB")"
[ "$(field "$LAST" 'd["stack"][0]["value"]')" = True ] && pass "transfer returned true" || fail "transfer: $LAST"
R="$(call ownerOf "ByteArray:$TOKEN_B64")"; [ "$(b64hex "$(field "$R" 'd["stack"][0]["value"]')")" = "$(le "$ALICE")" ] && pass "ownerOf(token) == alice" || fail "ownerOf after transfer: $R"
send "burn by non-holder (bob signs)" bob burn "0x$TOKEN_HEX"
case "$(field "$LAST" 'd["vmstate"]')$(field "$LAST" 'd.get("exception") or ""')" in FAULT*only\ holder*) pass "non-holder burn FAULTs 'only holder'";; *) fail "non-holder burn: $LAST";; esac
send "burn by holder (alice signs)" alice burn "0x$TOKEN_HEX"
[ "$(field "$LAST" 'd["vmstate"]')" = HALT ] && pass "holder burn HALT" || fail "burn: $LAST"
echo "    stack types after burn: totalSupply $(typeof totalSupply) | balanceOf(alice) $(typeof balanceOf "Hash160:$ALICE") | balanceOf(bob) $(typeof balanceOf "Hash160:$BOB")"
# G67: once minted, the devpack's [Stored] TotalSupply comes back as ByteString (little-endian; "" = 0), not Integer
R="$(call totalSupply)"; case "$(field "$R" 'd["stack"][0]["type"]+"/"+str(d["stack"][0]["value"])')" in Integer/0|ByteString/) pass "totalSupply == 0 after burn ($(field "$R" 'd["stack"][0]["type"]'))";; *) fail "totalSupply: $R";; esac

echo "== Client: read tokensOf over RPC with templates/n3-rpc-iterator-client (iterator sessions)"
send "mint #1 to bob" alice mint @bob "Piece 1" "" "https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/piece1.png"
send "mint #2 to bob" alice mint @bob "Piece 2" "" ""
send "mint #3 to bob" alice mint @bob "Piece 3" "" "javascript:alert(1)"
ITER="$REPO/templates/n3-rpc-iterator-client/iterate.py"
python3 "$ITER" --selftest >/dev/null && pass "iterate.py selftest" || fail "iterate.py selftest"
python3 "$(dirname "$ITER")/nns_names.py" --selftest >/dev/null && pass "nns_names.py selftest" || fail "nns_names.py selftest"
for mode in session vm; do
  OUT="$(python3 "$ITER" "$RPC" "$CONTRACT" tokensOf "hash160:$BOB" --mode $mode --page 2 2>&1)"
  N="$(printf '%s' "$OUT" | python3 -c 'import json,sys;print(len(set(i["value"] for i in json.load(sys.stdin))))' 2>/dev/null)"
  [ "$N" = 3 ] && pass "tokensOf(bob) via $mode (page 2): 3 distinct tokenIds" || fail "tokensOf via $mode: $OUT"
done
OUT="$(python3 "$ITER" "$RPC" "$CONTRACT" tokensOf "hash160:$ALICE" --page 2)"; [ "$OUT" = "[]" ] && pass "tokensOf(alice) = [] (burned)" || fail "tokensOf(alice): $OUT"

echo "== Page: \"Your NFTs\" (web/nft.js reads tokensOf in the VM, no sessions: G186)"
T="$REPO/templates/n3-csharp-nep11/test"
node "$T/nft-test.mjs" "$RPC" "$CONTRACT" "$BOB" 3 "Piece 2" >"$WORK/nft-test.log" 2>&1 && pass "nft-test.mjs (offline + listNfts: 3 tokens)" || { fail "nft-test.mjs"; cat "$WORK/nft-test.log"; }
if [ "${SKIP_PAGE:-0}" != 1 ]; then
  [ -d "$T/node_modules/playwright" ] || (cd "$T" && npm install --no-audit --no-fund --silent && npx playwright install chromium-headless-shell) >"$WORK/page-npm.log" 2>&1
  node "$T/page-test.mjs" "$RPC" "$CONTRACT" "$BOB" 3 "Piece 1" "Piece 3" >"$WORK/page-test.log" 2>&1 && pass "page-test.mjs (headless Chromium: 3 cards, https picture shown, javascript: not loaded, failover)" \
    || { fail "page-test.mjs"; cat "$WORK/page-test.log"; }
fi

echo
echo "Work folder: $WORK  (safe to delete)"
[ $FAILED = 0 ] && echo "RESULT: ALL PASSED" || echo "RESULT: SOME STEPS FAILED"
exit $FAILED
