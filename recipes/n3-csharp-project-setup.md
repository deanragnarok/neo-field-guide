# Recipe: Set up a Neo N3 C# contract project (build + unit test)

**Status:** ✅ Tested end to end, 2026-12-29 (`scripts/verify_csharp.sh`): the 3.11.6 template writes 3.11.6 everywhere and its tests pass as shipped. The parallel-build file lock of G29 still happens now and then: build again with `-m:1`.
**Tested on:** macOS arm64 (Apple Silicon) · .NET SDK 11.0.100 / runtime 11.0.0 · Neo.SmartContract.Template **3.11.6** · Neo packages + `nccs` **3.11.6** (devpack release 2026-12-28)
**Automated check:** `scripts/verify_csharp.sh` reproduces every step below.
**Time:** ~2–5 min first run (NuGet downloads), seconds after.

## 1. Prerequisites
```bash
dotnet --list-sdks     # must show 11.x
```
devpack 3.11.6 and Neo-Express are `net11.0` only (G24). To install .NET 11 without touching an existing install (no sudo), download Microsoft's installer script and put the SDK in its own folder:
```bash
curl -sSL -o /tmp/dotnet-install.sh https://dot.net/v1/dotnet-install.sh
```
```bash
bash /tmp/dotnet-install.sh --channel 11.0 --install-dir "$HOME/.dotnet11" --no-path
```
```bash
export DOTNET_ROOT="$HOME/.dotnet11" PATH="$HOME/.dotnet11:$PATH"
```
(The same script was run with `--channel 10.0` on 2026-11-24; the 11.0 channel wasn't, because the test machine already had SDK 11.)

## 2. Install the template (pinned)
```bash
dotnet new install Neo.SmartContract.Template::3.11.6 --force
```
`--force` replaces an older installed copy (G25).

## 3. Scaffold
```bash
dotnet new neocontract -n MyContract -o MyContract     # contract + MSTest project
# or: dotnet new neocontractnep17 -n MyToken -o MyToken
```

## 4. Check that every Neo version matches (G25)
**Template 3.11.6 writes 3.11.6 everywhere**, so for a new project this step is only a check. **An existing project** on an older devpack should move before MainNet: older compilers can produce wrong results without a warning (G213). **If it is already deployed,** a rebuild can also make stored records unreachable: do G213's storage check and test the update from the old NEF first. Set **all** of these together (**3.11.6** is the NuGet latest as of 2026-12-29):
- `<TargetFramework>net11.0</TargetFramework>` in each `.csproj`; with `net10.0` the restore fails with `NU1202` (G24)
- every `PackageReference Include="Neo.*" Version="…"` in each `.csproj` (Framework, Analyzer, Testing)
- `"neo.compiler.csharp": { "version": "…" }` in each `.config/dotnet-tools.json`

```bash
V=3.11.6
find MyContract -name '*.csproj' -exec sed -i.bak -E "s#<TargetFramework>net[0-9.]+</TargetFramework>#<TargetFramework>net11.0</TargetFramework>#; s#(Include=\"Neo[^\"]*\" Version=\")[^\"]*\"#\1$V\"#g" {} + && find MyContract -name '*.bak' -delete
find MyContract -name dotnet-tools.json -exec python3 -c 'import json,sys;p,v=sys.argv[1:];d=json.load(open(p));d["tools"]["neo.compiler.csharp"]["version"]=v;json.dump(d,open(p,"w"),indent=2)' {} $V \;
```

## 5. Build and test
```bash
cd MyContract
dotnet build -m:1      # -m:1 = sequential; a parallel first build can hit a deps.json lock race (G29)
dotnet test
```

## Expected result
- `MyContract/bin/sc/` contains `Contract.nef`, `Contract.manifest.json`, `Contract.nefdbgnfo`, `Contract.artifacts.cs`. Solution-template files are named **`Contract.*`**, not after the project (G28).
- `dotnet test`: `Passed! - Failed: 0, Passed: 5` for the unmodified solution template.
- NEP-17 template: `bin/sc/MyToken.nef` + manifest with `supportedstandards: ["NEP-17"]` and methods `_deploy, _initialize, balanceOf, burn, decimals, getOwner, mint, myMethod, setOwner, symbol, totalSupply, transfer, update, verify`.

## Harmless warnings you'll see
- `CS8600/CS8603/CS8604/CS8625/CS8618` nullable warnings in the solution template's `SmartContract.cs`.
- `CS8632` in the NEP-17 template (G26).

## Failure modes
| Symptom | Gotcha | Fix |
|---|---|---|
| `error NU1202: Package Neo.SmartContract.Framework 3.11.6 is not compatible with net10.0` | G24 | Step 4: `net11.0` in every `.csproj` |
| `You must install or update .NET … version '10.0.0'`, `exited with code 150` | G24 | The project is on devpack 3.11.3 or earlier: step 4, or `DOTNET_ROLL_FORWARD=Major` to build it as it is |
| `GenerateDepsFile task failed … being used by another process` | G29 | `dotnet build -m:1` |
| Packages show an older version after scaffolding | G25 | Step 4 |
| Tests fail: `Could not load file or assembly 'Microsoft.VisualStudio.TestPlatform.TestFramework, Version=14.0.0.0'` | G61 | Step 4 (bump `Neo.SmartContract.Testing` to match) |
| First build after the bump: `NuGet.targets … error : The file '…/obj/….nuget.g.props' already exists` | G29 | Run the build again (intermittent) |
