#!/usr/bin/env bash
# templates/n3-history-export: offline tests, then a read-only live check (rows add up to balanceOf on TestNet;
# split reads past the 1,000-row cut on MainNet), then one CSV through the command line.
# No wallet, no key, nothing sent. Needs Python 3.9+ and internet access.
# Usage: bash scripts/verify_history_export.sh
set -uo pipefail
cd "$(dirname "$0")/../templates/n3-history-export" || exit 1
export PYTHONDONTWRITEBYTECODE=1
OUT=$(mktemp -d "${TMPDIR:-/tmp}/neo-history.XXXXXX"); trap 'rm -rf "$OUT"' EXIT
FAILED=0
step() { printf "\n== %s\n" "$1"; shift; "$@" || { echo "  ❌ failed (exit $?)"; FAILED=1; }; }
step "offline tests" python3 test_export.py
step "live check" python3 live_check.py
step "command line" python3 export.py Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --network testnet \
  --from 2026-12-01 --to 2026-12-20 --tz Australia/Sydney -o "$OUT/history.csv"
head -3 "$OUT/history.csv"
[ "$(wc -l < "$OUT/history.csv")" -gt 10 ] || { echo "  ❌ CSV too short"; FAILED=1; }
[ $FAILED = 0 ] && printf "\n✅ history export verified\n" || printf "\n❌ SOME STEPS FAILED\n"
exit $FAILED
