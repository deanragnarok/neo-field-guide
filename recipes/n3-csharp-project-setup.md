# Recipe: Set up a Neo N3 C# contract project (build + unit test)

**Status:** ✅ Tested end to end with 3.11.3, 2026-12-02 (`NEO_VERSION=3.11.3 scripts/verify_csharp.sh`: the 3.11.3 template writes 3.11.3 everywhere and its tests pass as shipped, so step 4 is only a check; G29 happens); on a native .NET 10 SDK 2026-11-24
**Tested on:** macOS arm64 (Apple Silicon) · .NET SDK 11.0.100 / runtime 11.0.0 with `DOTNET_ROLL_FORWARD=Major`, and .NET SDK **10.0.404** / runtime 10.0.15 without it · Neo.SmartContract.Template **3.11.3** · Neo packages + `nccs` **3.11.3** (devpack release 2026-12-02; earlier: template 3.10.2 with 3.10.1/3.10.2 packages, template 3.10.1 with 3.10.0/3.10.1)
**Automated check:** `scripts/verify_csharp.sh` reproduces every step below.
**Time:** ~2–5 min first run (NuGet downloads), seconds after.

## 1. Prerequisites
```bash
dotnet --version                                  # 10.x or newer SDK
dotnet --list-runtimes | grep "NETCore.App 10\."  # a 10.x runtime is ideal
```
- **If no 10.x runtime is listed** (e.g. only .NET 11): either install the .NET 10 runtime side by side (preferred), or `export DOTNET_ROLL_FORWARD=Major` in the shell first (G24, verified working).
  To install .NET 10 without touching an existing install (no sudo; verified 2026-11-24, gave SDK 10.0.404 / runtime 10.0.15), download Microsoft's installer script and put the SDK in its own folder:
  ```bash
  curl -sSL -o /tmp/dotnet-install.sh https://dot.net/v1/dotnet-install.sh
  ```
  ```bash
  bash /tmp/dotnet-install.sh --channel 10.0 --install-dir "$HOME/.dotnet10" --no-path
  ```
  ```bash
  export DOTNET_ROOT="$HOME/.dotnet10" PATH="$HOME/.dotnet10:$PATH"
  ```
  Or install it into your existing `~/.dotnet` (`--install-dir "$HOME/.dotnet"`) so the 10.0 runtime sits next to the newer SDK.

## 2. Install the template (pinned)
```bash
dotnet new install Neo.SmartContract.Template::3.11.3 --force
```
`--force` replaces an older installed copy (G25).

## 3. Scaffold
```bash
dotnet new neocontract -n MyContract -o MyContract     # contract + MSTest project
# or: dotnet new neocontractnep17 -n MyToken -o MyToken
```

## 4. Check that every Neo version matches (G25)
**Template 3.11.3 writes 3.11.3 everywhere** (checked 2026-12-02), so with it this step is only a check. **In a project made with template 3.10.1 or 3.10.2** the packages are one version behind and, with 3.10.2, the tests fail to load MSTest (G25, G61). If any version differs from the NuGet latest (**3.11.3** as of 2026-12-02), set **all** of these together:
- every `PackageReference Include="Neo.*" Version="…"` in each `.csproj` (Framework, Analyzer, Testing)
- `"neo.compiler.csharp": { "version": "…" }` in each `.config/dotnet-tools.json`

```bash
V=3.11.3
find MyContract -name '*.csproj' -exec sed -i.bak -E "s#(Include=\"Neo[^\"]*\" Version=\")[^\"]*\"#\1$V\"#g" {} + && find MyContract -name '*.bak' -delete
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
| `You must install or update .NET … version '10.0.0'`, `exited with code 150` | G24 | .NET 10 runtime or `DOTNET_ROLL_FORWARD=Major` |
| `GenerateDepsFile task failed … being used by another process` | G29 | `dotnet build -m:1` |
| Packages show an older version after scaffolding | G25 | Step 4 |
| Tests fail: `Could not load file or assembly 'Microsoft.VisualStudio.TestPlatform.TestFramework, Version=14.0.0.0'` | G61 | Step 4 (bump `Neo.SmartContract.Testing` to match; fixed in template 3.11.3) |
| First build after the bump: `NuGet.targets … error : The file '…/obj/….nuget.g.props' already exists` | G29 | Run the build again (intermittent) |
