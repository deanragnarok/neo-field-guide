#!/usr/bin/env bash
# Compiles Cases.cs with devpack 3.11.3 and 3.11.6 and runs both contracts in the same 3.11.6 test engine: which
# results differ from C#? Local only, no chain, no keys. Needs the .NET 11 SDK (the net10.0 nccs 3.11.3 runs rolled forward).
# Usage: bash scripts/probes/devpack-miscompiles/run.sh      Exit 1 if anything is wrong on the last version.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; W="$(mktemp -d "${TMPDIR:-/tmp}/devpack-miscompiles.XXXXXX")"; ARGS=()
for V in 3.11.3 3.11.6; do
  mkdir -p "$W/$V/.config" && cp "$HERE"/Cases/Cases.* "$W/$V/"
  echo '{"version":1,"isRoot":true,"tools":{"neo.compiler.csharp":{"version":"'$V'","commands":["nccs"]}}}' >"$W/$V/.config/dotnet-tools.json"
  ( cd "$W/$V" && export DevpackVersion=$V DOTNET_ROLL_FORWARD=Major && dotnet tool restore && dotnet tool run nccs Cases.csproj -o out ) \
    >"$W/$V.log" 2>&1 || { echo "compile with $V failed:"; grep -E 'error|rror:' "$W/$V.log" | head; exit 1; }
  ARGS+=("$V=$W/$V/out")
done
cp -R "$HERE/Runner" "$W/Runner"
dotnet run --project "$W/Runner" -- "${ARGS[@]}" | tee "$W/result.txt"
[ "$(grep -c '|' "$W/result.txt")" -gt 1 ] || { echo "runner failed"; exit 1; }
if awk -F' [|] ' 'NR>1{print $NF}' "$W/result.txt" | grep -q WRONG; then exit 1; fi
