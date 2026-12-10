#!/usr/bin/env bash
# Build, deploy and check the live TestNet demos on NeoFS (the N3 token dApp, the Neo X guestbook, the onesig page).
#   1 a page on the gateway can reach the N3 TestNet and Neo X T4 RPCs and load module scripts (origin-check.mjs)
#   2 build with scripts/neofs_demos_build.py (TestNet-demo marker + banner, TestNet/T4 configs, G177)
#   3 deploy with scripts/neofs_site_deploy.sh to the demos container
#   4 headless Chromium with stand-in wallets (nothing is sent): landing, nep17, WalletConnect pairing URI,
#     guestbook banner, onesig (demos-check.mjs); the guestbook's own T4 e2e against the deployed copy
#   5 review.py on the built folder: the TestNet-demo exception applies (info, no high/medium finding)
#
#   NEOFS_SITE_CID=<demos container> NEOFS_SITE_CONFIG=<unlock.yml> NEOFS_SITE_ADDRESS=<N3 address> \
#   NEOX_T4_USER=<a T4 address holding at least 0.002 GAS, read only: the e2e simulates a tip from it> [WC_PROJECT_ID_FILE=<file>] scripts/verify_neofs_demos.sh
# Needs the vendor bundles (see scripts/neofs_demos_build.py) and `npm install` in scripts/probes/neofs-demos and
# templates/neox-dapp-guestbook/test. Costs: storage only.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${NEOFS_SITE_CID:?}" "${NEOFS_SITE_CONFIG:?}" "${NEOFS_SITE_ADDRESS:?}" "${NEOX_T4_USER:?set NEOX_T4_USER}"
GW="${NEOFS_SITE_GATEWAY:-https://rest.t5.fs.neo.org}"
BASE="$GW/v1/objects/$NEOFS_SITE_CID/by_attribute/FilePath/"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
FAILED=0
pass() { echo "  ✅ $*"; }
fail() { echo "  ❌ $*"; FAILED=1; }
PROBE="$ROOT/scripts/probes/neofs-demos"

echo "== 1. Gateway origin: RPCs, CSP, module scripts"
( cd "$PROBE" && node origin-check.mjs ) && pass "origin check" || { fail "origin check"; echo "stopping before the deploy"; exit 1; }

echo "== 2. Build"
# A failed or partial build must never be deployed: the deploy replaces the live demos.
python3 "$ROOT/scripts/neofs_demos_build.py" --out "$WORK/demos" ${WC_PROJECT_ID_FILE:+--wc-project-id-file "$WC_PROJECT_ID_FILE"} && pass "built" \
  || { fail "build"; echo "stopping before the deploy; the live demos are unchanged"; exit 1; }

echo "== 3. Deploy"
"$ROOT/scripts/neofs_site_deploy.sh" --cid "$NEOFS_SITE_CID" --site "${NEOFS_SITE_NAME:-neo-testnet-demos}" --dir "$WORK/demos" --config "$NEOFS_SITE_CONFIG" --address "$NEOFS_SITE_ADDRESS" --gateway "$GW" | tail -3

echo "== 4. Headless checks"
( cd "$PROBE" && node demos-check.mjs "$BASE" ) && pass "demos" || fail "demos"
( cd "$ROOT/templates/neox-dapp-guestbook/test" && E2E_PAGE_URL="${BASE}guestbook/index.html" node e2e.mjs t4 \
    "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["contract"])' "$ROOT/templates/neox-dapp-guestbook/web/config.t4-demo.json")" \
    "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["deployBlock"])' "$ROOT/templates/neox-dapp-guestbook/web/config.t4-demo.json")" \
    "$NEOX_T4_USER" ) && pass "guestbook T4 e2e on the deployed copy" || fail "guestbook e2e"

echo "== 5. Review: the TestNet-demo exception"
printf 'scripts/neofs_site_deploy.sh --cid %s --site neo-testnet-demos --dir .\n' "$NEOFS_SITE_CID" > "$WORK/demos/deploy.sh"   # the hosting evidence review.py looks for
out="$(python3 "$ROOT/scripts/review.py" "$WORK/demos" --all 2>&1 || true)"
echo "$out" | grep -q "INFO WALLET-ON-SHARED-ORIGIN" && ! echo "$out" | grep -qE "(HIGH|MEDIUM) " \
  && pass "review: WALLET-ON-SHARED-ORIGIN as info only" || { fail "review"; echo "$out" | tail -8; }

echo "Demos: ${BASE}index.html"
[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
