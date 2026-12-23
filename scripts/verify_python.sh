#!/usr/bin/env bash
# Verifies the Python (neo3-boa) toolchain and runs the n3-python-nep17 template's tests.
# Creates a temporary virtualenv; touches nothing else. Takes ~1-3 min (pip downloads ~60 MB incl. NeoGo).
# Usage: bash scripts/verify_python.sh
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$REPO/templates/n3-python-nep17"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-python-verify.XXXXXX")"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }

echo "== 1. Python"
PY=""
for c in python3.14 python3.13 python3; do
  if command -v "$c" >/dev/null && "$c" -c 'import sys; sys.exit(0 if (3,13) <= sys.version_info[:2] < (3,15) else 1)' 2>/dev/null; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  echo "  ❌ Need Python 3.13 or 3.14 (neo3-boa requirement). Found: $(python3 --version 2>&1)"
  echo "     macOS: brew install python@3.13"
  exit 1
fi
pass "$($PY --version) ($PY)"

echo "== 2. Install (temp venv)"
$PY -m venv "$WORK/venv" && source "$WORK/venv/bin/activate"
if pip install -q neo3-boa==1.5.0 boa-test-constructor==0.7.0 >"$WORK/pip.log" 2>&1; then
  pass "neo3-boa $(pip show neo3-boa | awk '/^Version/{print $2}'), boa-test-constructor $(pip show boa-test-constructor | awk '/^Version/{print $2}'), neo-mamba $(pip show neo-mamba | awk '/^Version/{print $2}')"
else fail "pip install (see $WORK/pip.log)"; tail -5 "$WORK/pip.log"; fi

echo "== 3. Compile template"
cp -R "$TPL" "$WORK/tpl" && cd "$WORK/tpl" || exit 1
if neo3-boa compile mytoken.py --debug --exclude-warnings method_warning >"$WORK/compile.log" 2>&1; then
  pass "mytoken.nef ($(wc -c < mytoken.nef | tr -d ' ') bytes) + manifest + debug info"
else fail "compile"; grep -E "ERROR" "$WORK/compile.log" | head -5; fi

echo "== 4. Unit tests (boa-test-constructor → bundled NeoGo node)"
if python -m unittest discover -s tests -v >"$WORK/test.log" 2>&1; then pass "all tests passed"; else fail "tests"; fi
grep -E "^(test_|Ran |OK|FAILED)|\.\.\. (ok|FAIL|ERROR)" "$WORK/test.log" | sed 's/^/    /' | head -30
if [ "$FAILED" = 1 ]; then echo "    --- last 40 log lines ---"; tail -40 "$WORK/test.log" | sed 's/^/    /'; fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
echo "Paste this whole output back to Claude."
exit "$FAILED"
