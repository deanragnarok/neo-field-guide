#!/usr/bin/env bash
# templates/n3-login ("Sign in with Neo", NEP-20): server tests and attacks over HTTP, then the page in headless
# Chromium with a stand-in wallet that signs with neon-js. Local only: no chain, no funds, keys made in memory per run.
# Needs Node >= 20 + npm, internet for the test packages, a free port ($PORT, default 8787).
# Usage: bash scripts/verify_login.sh
set -uo pipefail
cd "$(dirname "$0")/../templates/n3-login" || exit 1
FAILED=0
step() { printf "\n== %s\n" "$1"; shift; "$@" || { echo "  ❌ failed (exit $?)"; FAILED=1; }; }
step "server: layout, checks, attacks" node --test test/login.test.mjs
step "test packages" npm ci --no-audit --no-fund --loglevel=error
step "headless Chromium" npx playwright install chromium
step "page with a stand-in wallet" node test/e2e.mjs
[ $FAILED = 0 ] && printf "\n✅ login verified\n" || printf "\n❌ SOME STEPS FAILED\n"
exit $FAILED
