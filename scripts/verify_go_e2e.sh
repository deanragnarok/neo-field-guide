#!/usr/bin/env bash
# Go contract end to end on a throwaway Neo-Express chain (no real funds, nothing public):
#   compile templates/n3-go-starter with neo-go -> scripts/neoxp_smoke.sh (chain, deploy, owner, mint, auth)
# Needs: Go + neo-go CLI (see recipes/n3-go-contract-setup.md), .NET SDK, macOS: brew install rocksdb.
# Usage: bash scripts/verify_go_e2e.sh
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-go-e2e.XXXXXX")"
export PATH="$PATH:$HOME/go/bin"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
step() { local label="$1" log="$2"; shift 2; if "$@" >"$log" 2>&1; then pass "$label"; return 0; fi; fail "$label (log: $log)"; tail -8 "$log" | sed 's/^/      /'; return 1; }
cd "$WORK" || exit 1

echo "== 1. Compile the Go template"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found (recipes/n3-go-contract-setup.md §2)"; exit 1; }
cp -R "$REPO/templates/n3-go-starter" "$WORK/go" || exit 1
( cd "$WORK/go" && neo-go contract compile -i mycontract.go -c mycontract.yml -o "$WORK/MyContract.nef" -m "$WORK/MyContract.manifest.json" ) >"$WORK/compile.log" 2>&1 \
  && pass "neo-go contract compile" || { fail "compile"; tail -10 "$WORK/compile.log"; exit 1; }

echo "== 2. Deploy and call on Neo-Express"
bash "$REPO/scripts/neoxp_smoke.sh" "$WORK/MyContract.nef" MyContract || FAILED=1

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
exit "$FAILED"
