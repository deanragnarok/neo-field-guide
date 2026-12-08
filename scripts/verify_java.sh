#!/usr/bin/env bash
# Verifies the neow3j (Java) toolchain:
#   1. JDK 17-21 + Gradle present
#   2. gradle neow3jCompile on templates/n3-java-starter (neow3j 3.25.1; 3.25.0 on 2026-11-24, 3.24.2 before)
#   3. deploy + call on a throwaway Neo-Express chain via scripts/neoxp_smoke.sh
#   4. gradle test: devpack-test unit tests on a Neo-Express Docker container (Testcontainers); skipped without Docker.
#      Colima is found automatically (G120). SKIP_DOCKER_TESTS=1 skips it.
# Works in temp folders. ~1-2 min after the first Gradle download.
# Usage: bash scripts/verify_java.sh            (set JAVA_HOME to pick a JDK; default: Homebrew openjdk@21)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-java-verify.XXXXXX")"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }

echo "== 1. Toolchain"
if [ -z "${JAVA_HOME:-}" ] && [ -d /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
fi
[ -x "${JAVA_HOME:-/nonexistent}/bin/java" ] || { echo "  ❌ No JDK. macOS: brew install openjdk@21 (keg-only; this script finds it)"; exit 1; }
pass "JDK: $("$JAVA_HOME/bin/java" -version 2>&1 | head -1)"
command -v gradle >/dev/null || { echo "  ❌ Gradle not found. macOS: brew install gradle"; exit 1; }
pass "$(gradle --version 2>/dev/null | grep -E '^Gradle')"

echo "== 2. Compile template"
cp -R "$REPO/templates/n3-java-starter" "$WORK/t" && cd "$WORK/t" || exit 1
if gradle neow3jCompile --no-daemon -q >"$WORK/compile.log" 2>&1 && [ -f build/neow3j/MyJavaContract.nef ]; then
  pass "gradle neow3jCompile ($(wc -c <build/neow3j/MyJavaContract.nef | tr -d ' ') byte NEF)"
  python3 -c "import json;m=json.load(open('build/neow3j/MyJavaContract.manifest.json'));print('    manifest:',m['name'],'| methods:',', '.join(x['name'] for x in m['abi']['methods']),'| permissions:',m['permissions'])"
else fail "neow3jCompile"; grep -v -E 'obsolete|Xlint' "$WORK/compile.log" | tail -15 | sed 's/^/    /'; fi

echo "== 3. Deploy and call on Neo-Express"
if [ -f build/neow3j/MyJavaContract.nef ]; then
  bash "$REPO/scripts/neoxp_smoke.sh" "$WORK/t/build/neow3j/MyJavaContract.nef" MyJavaContract || FAILED=1
fi

echo "== 4. Unit tests (devpack-test, Docker)"
if [ "${SKIP_DOCKER_TESTS:-0}" = 1 ]; then echo "  (skipped: SKIP_DOCKER_TESTS=1)"
else
  # Testcontainers only looks at /var/run/docker.sock and DOCKER_HOST; with Colima it also needs the
  # in-VM socket path for its Ryuk container (G120).
  if [ -z "${DOCKER_HOST:-}" ] && [ -S "$HOME/.colima/default/docker.sock" ]; then
    export DOCKER_HOST="unix://$HOME/.colima/default/docker.sock"
    export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE="${TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE:-/var/run/docker.sock}"
  fi
  if ! docker info >/dev/null 2>&1; then echo "  (skipped: no Docker; start Colima or Docker Desktop)"
  elif gradle test --no-daemon >"$WORK/test.log" 2>&1; then
    pass "gradle test: $(grep -c ' PASSED' "$WORK/test.log") passed (ghcr.io/neow3j/neow3j-test-docker on Testcontainers)"
    grep -h 'mint tx' build/test-results/test/*.xml 2>/dev/null | sed 's/.*mint tx/    mint tx/; s/gasconsumed/(genesis policy, not MainNet) gasconsumed/'
  else fail "gradle test"; grep -E 'PASSED|FAILED|Exception|Caused by' "$WORK/test.log" | head -15 | sed 's/^/    /'; fi
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
