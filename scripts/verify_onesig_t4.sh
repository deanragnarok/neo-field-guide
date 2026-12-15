#!/usr/bin/env bash
# onesig (CityOfZion/onesig v0.2.0) session wallets, headless, on Anvil and Neo X T4 (checked 2026-12-09):
#   scripts/probes/onesig/onesig-run.mjs derives the session wallet of a Foundry keystore owner (cast signs
#   personal_sign, RFC-6979 like MetaMask/Ledger), checks re-derivation, assertDeterministic (passes for the
#   keystore, throws NonDeterministicWalletError for a random-nonce signer), the EIP-1193 provider path, the
#   signature quirks (v 0/1, high-s, a foreign signer), and pays from the session wallet on Anvil; with T4=1 it
#   funds the session wallet from the owner on T4, pays PAY GAS to PAYEE, re-derives, and sweeps the rest back.
#   scripts/probes/onesig/page/: a static page (any EIP-1193 wallet) driven in headless Chromium on Anvil with a
#   stand-in wallet: two signatures the first time, one after, address-only cache, fund, capped payment with no
#   popup, "Return what's left" (legacy send, session wallet ends at exactly 0: G192), cancel, a random-nonce
#   wallet refused.
#
#   OWNER=<keystore> PAYEE=<keystore or 0x…> [T4=1 FUND=0.02 PAY=0.005] bash scripts/verify_onesig_t4.sh
#
# Spend with T4=1: PAY to PAYEE + gas for 3 transfers (~0.003 GAS). The session wallet is the same on every EVM
#   chain for the same owner and app (G167): this script uses app "onesig-probe T4" so it can't be a MainNet one.
# Install: onesig is not on npm; `npm install` builds it from GitHub with its prepare script (G168). To reuse a
#   folder where it's already installed: ONESIG_MODULES=<that folder>/node_modules (and PAGE_MODULES for the page
#   test: esbuild, playwright, viem, @noble/curves and @cityofzion/onesig). SKIP_PAGE=1 skips step 3.
#   The page test downloads Playwright's headless Chromium (~100 MB) the first time.
# Needs: Node >= 22, Foundry (anvil, cast), network access to T4 when T4=1.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
WORK=${WORK:-$(mktemp -d "${TMPDIR:-/tmp}/onesig.XXXXXX")}
mkdir -p "$WORK" && WORK=$(cd "$WORK" && pwd -P)
: "${OWNER:?set OWNER=<keystore name>}" "${PAYEE:?set PAYEE=<keystore name or address>}"
cp "$REPO"/scripts/probes/onesig/{package.json,onesig-run.mjs,spec-probe.mjs} "$WORK/"
if [ -n "${ONESIG_MODULES:-}" ]; then
  ln -sfn "$ONESIG_MODULES" "$WORK/node_modules"
else
  (cd "$WORK" && npm install --no-audit --no-fund --silent) || { echo "FAIL npm install"; exit 1; }
fi
[ -f "$WORK/node_modules/@cityofzion/onesig/dist/index.js" ] || { echo "FAIL onesig has no dist/ (its build didn't run: G168)"; exit 1; }
fails=0
echo "== 1. SPEC derivation with viem alone"
(cd "$WORK" && node spec-probe.mjs) && echo "PASS step 1" || { echo "FAIL step 1"; fails=$((fails+1)); }
echo "== 2. onesig itself: derive, guard, quirks, Anvil payment${T4:+, T4 payment}"
(cd "$WORK" && ANVIL_PORT=${ANVIL_PORT:-18645} OWNER="$OWNER" PAYEE="$PAYEE" node onesig-run.mjs) && echo "PASS step 2" || { echo "FAIL step 2"; fails=$((fails+1)); }
if [ "${SKIP_PAGE:-0}" != 1 ]; then
  echo "== 3. The page in headless Chromium (Anvil, stand-in wallet)"
  cp -R "$REPO/scripts/probes/onesig/page" "$WORK/page"; rm -rf "$WORK/page/test/node_modules" "$WORK/page/vendor"
  if [ -n "${PAGE_MODULES:-}" ]; then ln -sfn "$PAGE_MODULES" "$WORK/page/test/node_modules"
  else (cd "$WORK/page/test" && npm install --no-audit --no-fund --silent && npx playwright install chromium-headless-shell) >"$WORK/page-npm.log" 2>&1 \
    || { echo "FAIL page npm install (see $WORK/page-npm.log)"; exit 1; }
  fi
  (cd "$WORK/page/test" && npm run --silent vendor >/dev/null 2>&1 && node e2e.mjs "${PAGE_ANVIL_PORT:-18646}") && echo "PASS step 3" || { echo "FAIL step 3"; fails=$((fails+1)); }
fi
echo "work folder: $WORK"
[ $fails -eq 0 ] && echo "ALL PASS" || { echo "$fails step(s) failed"; exit 1; }
