#!/usr/bin/env bash
# End-to-end check of static site hosting on NeoFS TestNet (recipes/neofs-static-site.md):
#   1 local: the template's offline test (stand-in gateway, headless Chromium)
#   2 deploy v1 of templates/neofs-static-site/site (plus an extra old.html) with scripts/neofs_site_deploy.sh
#   3 headless Chromium through the public REST gateway: every asset, links, 404, build v1
#   4 re-deploy v2 (old.html dropped): build v2, old.html 404, only v2's objects left of this site
#   4b two sites in one container (G180): a second site under b/ and a hand-uploaded file; re-deploying the
#      first site leaves both untouched (same object IDs); a deploy onto the other site's or the hand file's
#      paths is refused before any upload; --undeploy removes only the second site; the hand file is then deleted
#   5 anonymous PUT and DELETE through the gateway are refused (the container's eACL, G108)
#   6 the template's reverse proxy (custom domain): /, folder URLs, the site's 404.html, Cache-Control
#
#   NEOFS_SITE_CID=<container> NEOFS_SITE_CONFIG=<unlock.yml> NEOFS_SITE_ADDRESS=<N3 address> scripts/verify_neofs_site.sh
# The container must be the wallet's own, basic ACL eacl-public-read-write with the eACL
# "deny put others, deny delete others" (recipe step 2). Costs: storage only (a few KB).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$ROOT/templates/neofs-static-site"
: "${NEOFS_SITE_CID:?set NEOFS_SITE_CID}" "${NEOFS_SITE_CONFIG:?set NEOFS_SITE_CONFIG}" "${NEOFS_SITE_ADDRESS:?set NEOFS_SITE_ADDRESS}"
RPC="${NEOFS_SITE_RPC:-grpcs://st1.t5.fs.neo.org:8082}"
GW="${NEOFS_SITE_GATEWAY:-https://rest.t5.fs.neo.org}"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
FAILED=0
pass() { echo "  ✅ $*"; }
fail() { echo "  ❌ $*"; FAILED=1; }
balance() { curl -s "$GW/v1/accounting/balance/$NEOFS_SITE_ADDRESS" | python3 -c 'import json,sys; print(int(json.load(sys.stdin)["value"])/10**12)'; }
SITE="${NEOFS_SITE_NAME:-neofs-static-site}"
D="$ROOT/scripts/neofs_site_deploy.sh"
common=(--cid "$NEOFS_SITE_CID" --config "$NEOFS_SITE_CONFIG" --address "$NEOFS_SITE_ADDRESS" --rpc "$RPC" --gateway "$GW")
deploy() { "$D" "${common[@]}" --site "$SITE" --dir "$1"; }
listing() { "$D" "${common[@]}" --list | sort; }   # oid, FilePath, SiteName, SiteDeploy
stamp() {  # copy the site to $1 with build id $2
  cp -R "$TPL/site" "$1"
  sed -i '' "s/<meta name=\"site-build\" content=\"[^\"]*\">/<meta name=\"site-build\" content=\"$2\">/" "$1/index.html"
}

echo "== 0. Tools: neofs-cli $(neofs-cli --version 2>/dev/null | sed -n 's/^Version: //p' | head -1), node $(node --version); NeoFS balance $(balance) GAS"
B0="$(balance)"

echo "== 1. Offline test (stand-in gateway)"
( cd "$TPL/test" && { [ -d node_modules ] || npm install --no-audit --no-fund >/dev/null 2>&1; } && npx playwright install chromium-headless-shell >/dev/null 2>&1 && npm test >"$WORK/local.log" 2>&1 ) \
  && pass "npm test (playwright $(node -p "require('$TPL/test/node_modules/playwright/package.json').version"))" || { fail "npm test"; cat "$WORK/local.log"; }

V1="v1-$(date -u +%H%M%S)"; V2="v2-$(date -u +%H%M%S)"
echo "== 2. Deploy $V1"
stamp "$WORK/v1" "$V1"
printf '<!DOCTYPE html><title>old</title><p>Only in v1.</p>\n' > "$WORK/v1/old.html"
deploy "$WORK/v1" | tee "$WORK/deploy1.log"
URL="$(sed -n 's/^URL: //p' "$WORK/deploy1.log")"
[ -n "$URL" ] && pass "deployed: $URL" || fail "no URL printed"

echo "== 3. Headless Chromium, $V1"
node "$TPL/test/check.mjs" "$URL" --build "$V1" --present old.html,docs/guide.html && pass "v1 checks" || fail "v1 checks"

echo "== 4. Re-deploy $V2 (old.html dropped)"
stamp "$WORK/v2" "$V2"
deploy "$WORK/v2" | tee "$WORK/deploy2.log"
node "$TPL/test/check.mjs" "$URL" --build "$V2" --gone old.html --present docs/guide.html && pass "v2 checks" || fail "v2 checks"
N="$(listing | awk -F'\t' -v s="$SITE" '$3 == s' | wc -l | tr -d ' ')"
FILES="$(cd "$WORK/v2" && find . -type f | wc -l | tr -d ' ')"
[ "$N" = "$FILES" ] && pass "container holds $N objects of site $SITE = v2's $FILES files" || fail "container holds $N objects of site $SITE, v2 has $FILES files"

echo "== 4b. Two sites in one container"
B="$SITE-b-$(date -u +%H%M%S)"; VB="b-$(date -u +%H%M%S)"
stamp "$WORK/b" "$VB"
"$D" "${common[@]}" --site "$B" --prefix b --dir "$WORK/b" | tail -1
printf 'made by hand\n' > "$WORK/hand.txt"
HAND="$(neofs-cli -c "$NEOFS_SITE_CONFIG" --address "$NEOFS_SITE_ADDRESS" object put -r "$RPC" --cid "$NEOFS_SITE_CID" --file "$WORK/hand.txt" \
  --no-progress -t 60s --attributes "FilePath=hand/hand.txt,Content-Type=text/plain" | sed -n 's/^ *OID: //p')"
BURL="$GW/v1/objects/$NEOFS_SITE_CID/by_attribute/FilePath/b/index.html"
node "$TPL/test/check.mjs" "$BURL" --build "$VB" >/dev/null && pass "site $B serves under b/ ($BURL)" || fail "site $B under b/"
listing | awk -F'\t' -v s="$SITE" '$3 != s' > "$WORK/others-before"
V3="v3-$(date -u +%H%M%S)"; stamp "$WORK/v3" "$V3"
deploy "$WORK/v3" > "$WORK/deploy3.log"
listing | awk -F'\t' -v s="$SITE" '$3 != s' > "$WORK/others-after"
if cmp -s "$WORK/others-before" "$WORK/others-after" && grep -q "	b/index.html	$B	" "$WORK/others-after" && grep -q "^$HAND	" "$WORK/others-after"; then
  pass "re-deploy of $SITE left the other $(wc -l < "$WORK/others-after" | tr -d ' ') objects untouched (site $B, the hand file, same object IDs) ($(grep '^removing' "$WORK/deploy3.log"))"
else fail "objects of other sites changed"; diff "$WORK/others-before" "$WORK/others-after" | head; fi
node "$TPL/test/check.mjs" "$URL" --build "$V3" >/dev/null && node "$TPL/test/check.mjs" "$BURL" --build "$VB" >/dev/null \
  && pass "both sites serve: $SITE $V3, $B $VB" || fail "a site broke after the re-deploy"
mkdir -p "$WORK/x/b" "$WORK/y/hand"; cp "$WORK/b/index.html" "$WORK/x/b/index.html"; cp "$WORK/hand.txt" "$WORK/y/hand/hand.txt"
for t in x y; do
  before="$(listing | wc -l)"
  if "$D" "${common[@]}" --site "$SITE-intruder" --dir "$WORK/$t" > "$WORK/intr-$t.log" 2>&1; then fail "deploy onto taken paths ($t) went through"
  else [ "$(listing | wc -l)" = "$before" ] && pass "deploy onto $( [ $t = x ] && echo "site $B's b/index.html" || echo "the hand file's path") refused, nothing uploaded: $(sed -n 2p "$WORK/intr-$t.log" | cut -c1-80)" || fail "refused but objects changed"; fi
done
listing | awk -F'\t' -v b="$B" '$3 != b' > "$WORK/notb-before"
"$D" "${common[@]}" --site "$B" --undeploy | tail -1
listing > "$WORK/all-after-undeploy"
awk -F'\t' -v b="$B" '$3 == b' "$WORK/all-after-undeploy" | grep -q . && fail "site $B objects left" || true
cmp -s "$WORK/notb-before" "$WORK/all-after-undeploy" && pass "--undeploy $B removed only its objects; $SITE and the hand file untouched" || fail "--undeploy touched other objects"
code="$(curl -s -o /dev/null -w '%{http_code}' "$BURL")"; [ "$code" = 404 ] && pass "b/index.html → 404 after --undeploy" || fail "b/index.html → $code"
neofs-cli -c "$NEOFS_SITE_CONFIG" --address "$NEOFS_SITE_ADDRESS" object delete -r "$RPC" --cid "$NEOFS_SITE_CID" --oid "$HAND" -t 60s >/dev/null && echo "  (hand file deleted)"

echo "== 5. Anonymous writes through the gateway are refused"
code="$(curl -s -o "$WORK/put.json" -w '%{http_code}' -X POST "$GW/v1/objects/$NEOFS_SITE_CID" -H 'X-Attributes: {"FilePath":"index.html"}' --data-binary 'defaced')"
[ "$code" = 403 ] && pass "anonymous PUT → 403 ($(head -c 80 "$WORK/put.json"))" || fail "anonymous PUT → $code $(head -c 200 "$WORK/put.json")"
OID="$(curl -s -D - -o /dev/null "$GW/v1/objects/$NEOFS_SITE_CID/by_attribute/FilePath/index.html" | tr -d '\r' | sed -n 's/^x-object-id: //Ip')"
code="$(curl -s -o "$WORK/del.json" -w '%{http_code}' -X DELETE "$GW/v1/objects/$NEOFS_SITE_CID/$OID")"
[ "$code" = 403 ] && pass "anonymous DELETE of index.html ($OID) → 403" || fail "anonymous DELETE → $code $(head -c 200 "$WORK/del.json")"

echo "== 6. Reverse proxy (templates/neofs-static-site/proxy.mjs)"
( cd "$TPL/test" && GATEWAY="$GW" CID="$NEOFS_SITE_CID" node proxy-check.mjs --build "$V3" ) && pass "proxy checks" || fail "proxy checks"

B1="$(balance)"
echo "== NeoFS balance $B0 → $B1 GAS"
echo "Site: $URL"
[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
