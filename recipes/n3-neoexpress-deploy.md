# Recipe: Deploy and call an N3 C# contract on a local Neo-Express chain

**Status:** ✅ Tested end to end, 2026-11-18
**Tested on:** macOS arm64 · .NET SDK 11.0.100 with `DOTNET_ROLL_FORWARD=Major` (G24) · Neo.Express 3.10.1 (NuGet, local tool) · node `/Neo:3.10.1/` · devpack template + nccs 3.11.3 (2026-12-02, `verify_n3_e2e.sh` default): mint 0.00338330, transfer 0.00308740 GAS, `totalSupply` Integer (G67), G58 applies · Homebrew RocksDB 11.13.2
**Automated check:** `scripts/verify_n3_e2e.sh` reproduces every step in a temp folder.
**Time:** 3–6 min on the first run (NuGet restores), 2–4 min after that.

Builds on `recipes/n3-csharp-project-setup.md` (scaffold, version bump, build).

## 1. Prerequisites
- .NET SDK 10+. If `dotnet --list-runtimes` shows no `Microsoft.NETCore.App 10.x`, run `export DOTNET_ROLL_FORWARD=Major` first (G24).
- **macOS:** `brew install rocksdb`. Neo-Express needs the native RocksDB library and fails without it.

## 2. Install Neo-Express as a local tool
Run in your project folder:
```bash
dotnet new tool-manifest
dotnet tool install Neo.Express
```
Then run it with `dotnet tool run neoxp -- <command>`. The commands below write `neoxp` for short.

## 3. Build the contract
Follow `n3-csharp-project-setup.md`: run `dotnet new neocontractnep17 -n MyToken`, bump every `Neo.*` version to 3.10.2 (NuGet latest, 2026-11-19), then `dotnet build MyToken -m:1`. The artifacts are `MyToken/bin/sc/MyToken.nef` and `.manifest.json`. The manifest name is the class name (`[DisplayName(nameof(MyToken))]`), and that's the name `neoxp contract run` uses.

## 4. Create and start a chain
```bash
neoxp create -o chain.neo-express -f
neoxp run -i chain.neo-express -s 1
```
- Leave `run` going in its own terminal. `-s 1` gives 1-second blocks.
- **Hardforks:** the default chain enables every fork at height 0, **including Huyao, which MainNet doesn't have yet** (G9). For MainNet behaviour, add `"settings": {"protocol.Hardforks.HF_Huyao": "100000000"}` to `chain.neo-express` before the first `run`.

## 5. Accounts, GAS and MainNet fees
```bash
neoxp wallet create alice -i chain.neo-express
neoxp wallet create bob -i chain.neo-express
neoxp transfer 1000 gas genesis alice -i chain.neo-express
neoxp policy sync MainNet --account genesis -i chain.neo-express
```
`policy sync MainNet` copies the live MainNet fees onto the local chain. Without it, gas figures are 30–100× too high (G18). Observed before → after:

| Policy | Default | After sync |
|---|---|---|
| GasPerBlock | 5 GAS | 1 GAS |
| ExecutionFeeFactor | 30 | 1 (pico 10,000) |
| StorageFeeFactor | 100000 | 1000 |
| NetworkFeePerByte | 1000 | 20 |
| OracleRequestFee | 0.5 GAS | 0.1 GAS |
| CandidateRegistrationFee | 1000 GAS | 750 GAS |
| MinimumDeploymentFee | 10 GAS | 10 GAS |

## 6. Deploy, and check it really deployed
```bash
neoxp contract deploy MyToken/bin/sc/MyToken.nef alice -i chain.neo-express
neoxp contract list -i chain.neo-express
```
**With Neo.Express 3.10.1, check the list.** In the test run, `contract deploy` exited 0 and printed "submitted", but the transaction FAULTed with `Insufficient GAS.` The system fee was 1000035860 against 1000035876 consumed, **16 datoshi short** (G58). If `MyToken` isn't in the list, deploy through the native ContractManagement contract with extra GAS:

```bash
MANIFEST_PARAM="$(python3 -c 'import json,sys;print(json.dumps({"type":"String","value":open(sys.argv[1]).read()}))' MyToken/bin/sc/MyToken.manifest.json)"
neoxp contract run 0xfffdc93764dbaddd97c48f252a53ea4643faa3fd deploy "file://$PWD/MyToken/bin/sc/MyToken.nef" "$MANIFEST_PARAM" -a alice --gas 1 -i chain.neo-express
```
- The test run used `--gas 1` and the deploy HALTed. A much smaller pad would probably work, since the shortfall was only 16 datoshi, but that hasn't been tested.
- The owner is `alice`: the template's `_deploy` uses the transaction sender when `data` is null.
- To check any transaction: `neoxp show transaction <hash> -i chain.neo-express`, then look at `application-log.executions[0].vmstate` and `exception`.

## 7. Call it
Test-invoke reads with `--results`. These cost nothing and aren't persisted:
```bash
neoxp contract run MyToken symbol --results -i chain.neo-express
neoxp contract run MyToken balanceOf @alice --results -i chain.neo-express
```
Writes use the signing account given with `-a`:
```bash
neoxp contract run MyToken mint @alice 100000000000 -a alice -i chain.neo-express
neoxp contract run MyToken transfer @alice @bob 100000000 "" -a alice -i chain.neo-express
neoxp contract run MyToken burn @bob 100000000 -a alice -i chain.neo-express
```
`burn` is owner-only in the template and burns from any account.
`@name` resolves a wallet to its Hash160. Amounts are integers in the token's smallest unit (8 decimals here). The `""` is the `data` argument.

## 8. Expected results (test run, at MainNet fees)
| Step | Result | GAS |
|---|---|---|
| Deploy (fallback, 6) | HALT | 10.0018 consumed (10 GAS is the minimum deployment fee) |
| `symbol` | `EXAMPLE` (template default) | read |
| `mint` 1000.00000000 to alice | HALT; balance `100000000000` | 0.00346784 |
| `transfer` 1.0 alice → bob | HALT; bob `100000000` | 0.00325683 |
| bob signs a transfer of alice's tokens | **HALT, stack `false`**: nothing moves, but the tx "succeeds" (G30) | 0.00036044 |
| bob calls `mint` | **FAULT** `No Authorization!` | 0.00078485 |
| alice (owner) burns bob's 1.0, then her own 999.0 | HALT; `totalSupply` → **`ByteString ""`** (it was already a ByteString while non-zero, G67) | 0.00267369 / 0.00265369 (2026-11-21) |

*2026-11-21 re-run (same tools: Neo.Express 3.10.1, devpack 3.10.2):* `mint` used 0.00338332 and `transfer` 0.00308742 GAS (sysfee = gasconsumed), a bit lower than the 2026-11-18 figures above. Cause not investigated; treat these as ±5% estimates and measure your own.

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `contract "X" not found` right after a deploy that "succeeded" | Deploy FAULTed for lack of GAS (G58) | Step 6 fallback; check `contract list` |
| Framework `10.0.0` not found / exit code 150 | Only .NET 11 installed | `export DOTNET_ROLL_FORWARD=Major` (G24) |
| `GenerateDepsFile` IOException on build | Parallel build race | `dotnet build -m:1` (G29) |
| Neo-Express crashes on start on macOS | No RocksDB | `brew install rocksdb` |
| Gas figures look ~30× too high | Chain still has genesis policy | `policy sync MainNet` (G18) |
| Code relying on Huyao works locally, fails on MainNet | Local chain has Huyao on (G9). With Neo-Express 3.10.1 Huyao has no features yet (G69) | Set the `HF_Huyao` height |
| `policy set ExecutionFeeFactor 10000` "submitted" but nothing changed | neoxp takes the old-style factor and multiplies by 10,000; the tx FAULTed (G65) | Use `1` for MainNet's value, or `policy sync MainNet` |
| Client fails decoding `totalSupply` | It's a `ByteString`, not Integer (G67) | Decode leniently |
