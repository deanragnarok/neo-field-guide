#!/usr/bin/env bash
# Verifies the C# contract toolchain end to end on a dev machine (macOS/Linux):
#   1. environment  2. templates  3. scaffold + build + test as the template ships
#   4. bump all Neo packages + nccs to NEO_VERSION and build + test again
# Works in a temp folder; touches nothing else except installing/updating the Neo template package.
# Takes ~2-5 min (NuGet downloads).
#
# Usage: bash scripts/verify_csharp.sh
#   NEO_VERSION=<version> bash scripts/verify_csharp.sh   # template and target Neo package version (3.11.6 or later: .NET 11)
set -uo pipefail
NEO_VERSION="${NEO_VERSION:-3.11.6}"   # latest on NuGet as of 2026-12-28

WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-csharp-verify.XXXXXX")"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
# run <label> <logfile> <command...>: runs a step, shows its errors inline on failure
run() {
  local label="$1" log="$2"; shift 2
  if "$@" >"$log" 2>&1; then pass "$label"; return 0; fi
  fail "$label  (log: $log)"
  grep -E "error [A-Z]+[0-9]+|error:|Build FAILED|Failed!|You must install|exited with code" "$log" \
    | sed -E "s#$WORK/##g" | sort -u | head -12 | sed 's/^/      /'
  return 1
}

echo "== 1. Environment"
echo "  OS: $(uname -sm)"
if ! command -v dotnet >/dev/null; then echo "  ❌ dotnet not found. Install the .NET 11 SDK: https://dotnet.microsoft.com/download"; exit 1; fi
SDK="$(dotnet --version)"; echo "  .NET SDK: $SDK"
# Every devpack 3.11.6 package targets net11.0 only (G24); 3.11.3 and earlier target net10.0.
case "$SDK" in 1[1-9].*) pass ".NET SDK >= 11";; *) fail ".NET SDK $SDK is too old (devpack 3.11.6 needs 11.x, G24)";; esac
echo "  Runtimes: $(dotnet --list-runtimes | grep Microsoft.NETCore.App | awk '{print $2}' | tr '\n' ' ')"

echo "== 2. Templates"
run "Neo.SmartContract.Template $NEO_VERSION installed (--force)" "$WORK/template.log" \
  dotnet new install "Neo.SmartContract.Template::$NEO_VERSION" --force

cd "$WORK" || exit 1

versions() {  # print Neo package + tool versions found under a folder
  grep -rhoE 'Include="Neo[^"]*" Version="[^"]*"' --include=*.csproj "$1" | sort -u | sed 's/^/      /'
  grep -rhA1 '"neo.compiler.csharp"' --include=dotnet-tools.json "$1" | grep -oE '"version": *"[^"]*"' | sort -u | sed 's/^/      nccs /'
}

echo "== 3. As shipped by the template"
run "scaffold neocontract (solution)" "$WORK/3a-new.log" dotnet new neocontract -n VerifySol -o VerifySol
echo "    versions:"; versions VerifySol
run "build solution (dotnet build)" "$WORK/3b-build.log" dotnet build VerifySol
NEF="$(find VerifySol -path '*/bin/sc/*.nef' | head -1)"
[ -n "$NEF" ] && pass "artifact: ${NEF#VerifySol/} ($(wc -c <"$NEF" | tr -d ' ') bytes)" || fail "no .nef produced"
run "unit tests (dotnet test)" "$WORK/3c-test.log" dotnet test VerifySol
grep -hE "Passed!|Failed!" "$WORK/3c-test.log" | head -2 | sed 's/^ */      /'
# If the solution build failed but test passed, check whether a sequential build passes (race between projects?)
if grep -q "Build FAILED" "$WORK/3b-build.log" 2>/dev/null; then
  run "rebuild solution sequentially (-m:1) [diagnostic]" "$WORK/3d-build-seq.log" dotnet build VerifySol -m:1
fi

run "scaffold neocontractnep17" "$WORK/3e-new.log" dotnet new neocontractnep17 -n VerifyToken -o VerifyToken
run "build NEP-17" "$WORK/3f-build.log" dotnet build VerifyToken
MAN="$(find VerifyToken -path '*/bin/sc/*.manifest.json' | head -1)"
if [ -n "$MAN" ]; then
  python3 - "$MAN" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
print("      manifest:", m.get("name"), "| standards:", m.get("supportedstandards"))
print("      methods:", ", ".join(sorted(x["name"] for x in m["abi"]["methods"])))
PY
fi

echo "== 4. Bumped to $NEO_VERSION (packages + nccs together)"
bump() {
  find "$1" -name '*.csproj' -exec sed -i.bak -E "s#(Include=\"Neo[^\"]*\" Version=\")[^\"]*\"#\1$NEO_VERSION\"#g" {} +
  find "$1" -name 'dotnet-tools.json' -exec python3 -c '
import json,sys
p,v=sys.argv[1],sys.argv[2]; d=json.load(open(p))
d["tools"]["neo.compiler.csharp"]["version"]=v; json.dump(d,open(p,"w"),indent=2)' {} "$NEO_VERSION" \;
  find "$1" -name '*.bak' -delete
}
bump VerifySol; bump VerifyToken
echo "    versions:"; versions VerifySol
if dotnet build VerifySol -m:1 >"$WORK/4a-build.log" 2>&1; then pass "build solution @ $NEO_VERSION (-m:1, G29)"
else
  echo "    first build after the bump failed: $(grep -oE 'already exists|being used by another process' "$WORK/4a-build.log" | sort -u | tr '\n' ' ')(intermittent restore race, G29). Retrying once."
  run "build solution @ $NEO_VERSION (-m:1, retry)" "$WORK/4a-build2.log" dotnet build VerifySol -m:1
fi
run "unit tests @ $NEO_VERSION" "$WORK/4b-test.log" dotnet test VerifySol
grep -hE "Passed!|Failed!" "$WORK/4b-test.log" | head -2 | sed 's/^ */      /'
run "build NEP-17 @ $NEO_VERSION" "$WORK/4c-build.log" dotnet build VerifyToken

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL PASSED"; else echo "RESULT: SOME STEPS FAILED (errors shown inline above)"; fi
echo "Work folder: $WORK  (safe to delete)"
echo "Paste this whole output back to Claude."
exit "$FAILED"
