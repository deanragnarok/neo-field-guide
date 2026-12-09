#!/usr/bin/env bash
# End-to-end check of static site hosting on NeoFS TestNet (recipes/neofs-static-site.md):
#   1 local: the template's offline test (stand-in gateway, headless Chromium)
#   2 deploy v1 of templates/neofs-static-site/site (plus an extra old.html) with scripts/neofs_site_deploy.sh
#   3 headless Chromium through the public REST gateway: every asset, links, 404, build v1
#   4 re-deploy v2 (old.html dropped): build v2, old.html 404, only v2's objects left in the container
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
deploy() { "$ROOT/scripts/neofs_site_deploy.sh" --cid "$NEOFS_SITE_CID" --dir "$1" --config "$NEOFS_SITE_CONFIG" --address "$NEOFS_SITE_ADDRESS" --rpc "$RPC" --gateway "$GW"; }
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
# NE matches every object that has the attribute (objects without it don't match)
N="$(neofs-cli -c "$NEOFS_SITE_CONFIG" --address "$NEOFS_SITE_ADDRESS" object search -r "$RPC" --cid "$NEOFS_SITE_CID" --root --filters 'SiteDeploy NE -' | sed -n 's/^Found \([0-9]*\) objects.*/\1/p')"
FILES="$(cd "$WORK/v2" && find . -type f | wc -l | tr -d ' ')"
[ "$N" = "$FILES" ] && pass "container holds $N site objects = v2's $FILES files" || fail "container holds $N site objects, v2 has $FILES files"

echo "== 5. Anonymous writes through the gateway are refused"
code="$(curl -s -o "$WORK/put.json" -w '%{http_code}' -X POST "$GW/v1/objects/$NEOFS_SITE_CID" -H 'X-Attributes: {"FilePath":"index.html"}' --data-binary 'defaced')"
[ "$code" = 403 ] && pass "anonymous PUT → 403 ($(head -c 80 "$WORK/put.json"))" || fail "anonymous PUT → $code $(head -c 200 "$WORK/put.json")"
OID="$(curl -s -D - -o /dev/null "$GW/v1/objects/$NEOFS_SITE_CID/by_attribute/FilePath/index.html" | tr -d '\r' | sed -n 's/^x-object-id: //Ip')"
code="$(curl -s -o "$WORK/del.json" -w '%{http_code}' -X DELETE "$GW/v1/objects/$NEOFS_SITE_CID/$OID")"
[ "$code" = 403 ] && pass "anonymous DELETE of index.html ($OID) → 403" || fail "anonymous DELETE → $code $(head -c 200 "$WORK/del.json")"

echo "== 6. Reverse proxy (templates/neofs-static-site/proxy.mjs)"
( cd "$TPL/test" && GATEWAY="$GW" CID="$NEOFS_SITE_CID" node proxy-check.mjs --build "$V2" ) && pass "proxy checks" || fail "proxy checks"

B1="$(balance)"
echo "== NeoFS balance $B0 → $B1 GAS"
echo "Site: $URL"
[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
