# Recipe: Deploy and call an N3 C# contract on a local Neo-Express chain

**Status:** ✅ Tested end to end, 2026-12-09
**Tested on:** macOS arm64 · .NET SDK 11.0.100 (Neo-Express runs natively; nccs with `DOTNET_ROLL_FORWARD=Major`, G24) · **Neo.Express 3.11.3** (NuGet, local tool, released 2026-12-08) · node `/Neo:3.11.3/`, Huyao on at 0 · devpack template + nccs 3.11.3 · Homebrew RocksDB 11.13.2
**Automated check:** `scripts/verify_n3_e2e.sh` reproduces every step in a temp folder.
**Time:** 3–6 min on the first run (NuGet restores), 2–4 min after that.

Builds on `recipes/n3-csharp-project-setup.md` (scaffold, version bump, build).

## 1. Prerequisites
- **.NET 11 SDK** (Neo-Express 3.11.3 is a `net11.0` tool; with only the .NET 10 SDK the install fails with a misleading `DotnetToolSettings.xml` error, G24). nccs needs .NET 10: install the .NET 10 runtime too, or `export DOTNET_ROLL_FORWARD=Major`.
- No .NET 11? The GitHub release has a **self-contained binary** per OS (`Neo.Express-osx-arm64-3.11.3.tar.xz` etc.: `neoxp` + `librocksdb`, no .NET needed). Use it as `neoxp` in every command below.
- **macOS:** `brew install rocksdb`. Neo-Express needs the native RocksDB library and fails without it.

## 2. Install Neo-Express as a local tool
Run in your project folder:
```bash
dotnet new tool-manifest
dotnet tool install Neo.Express
```
Then run it with `dotnet tool run neoxp -- <command>`. The commands below write `neoxp` for short.

## 3. Build the contract
Follow `n3-csharp-project-setup.md`: run `dotnet new neocontractnep17 -n MyToken`, check every `Neo.*` version is 3.11.3 (the 3.11.3 template writes it everywhere; NuGet latest 2026-12-09), then `dotnet build MyToken -m:1`. The artifacts are `MyToken/bin/sc/MyToken.nef` and `.manifest.json`. The manifest name is the class name (`[DisplayName(nameof(MyToken))]`), and that's the name `neoxp contract run` uses.

## 4. Create and start a chain
```bash
neoxp create -o chain.neo-express -f
neoxp run -i chain.neo-express -s 1
```
- Leave `run` going in its own terminal. `-s 1` gives 1-second blocks.
- **Hardforks:** the default chain enables every fork at height 0, **including Huyao** (Neo 3.11.3: cheaper calls, TemporaryStorage, `strLen` in code points), the same as MainNet and TestNet, so no setting is needed (G9, G69). `"settings": {"protocol.Hardforks.HF_Huyao": "100000000"}` in `chain.neo-express` before the first `run` gives the rules before Huyao; remove it from an older project. Forks after Huyao (`HF_Iara`) can't be set there: `neoxp run` refuses to start.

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

## 6. Deploy
```bash
neoxp contract deploy MyToken/bin/sc/MyToken.nef alice --gas 0 -i chain.neo-express
neoxp contract list -i chain.neo-express
```
- Neo-Express 3.11.3 pads the estimated system fee by 0.1 GAS, waits for the application log and reports a FAULT as an error. **Without `--gas 0` it adds another 1 GAS** (the option's default), and unused system fee is burned: the plain deploy in the test run was charged 11.10003353 GAS for 10.00102334 used (G58). With `--gas 0` it was charged 10.10003353.
- The owner is `alice`: the template's `_deploy` uses the transaction sender when `data` is null.
- **Passing a hash as deploy data** (an owner, or a contract the new one will call): write `--data @N…` (an address), `--data @bob` (a Neo-Express wallet) or `--data "#0x…"` (a contract hash). A plain `--data 0x<40 hex>` arrives byte-reversed: the deploy HALTs, but the stored hash is an account nobody holds (G190, G12). Read it back straight away:
  ```bash
  neoxp contract deploy MyToken/bin/sc/MyToken.nef alice --gas 0 --data @NQYBX9vgZh7NJ3vuN5k5vvrPzkQouFq5Cn -i chain.neo-express
  neoxp contract run MyToken getOwner --results -i chain.neo-express   # little-endian bytes: the reverse of the 0x… display hash
  ```
  Checked 2026-12-16 with Neo-Express 3.11.3. NeoGo's `contract deploy` takes the address, a bare 40-hex value or `hash160:<40 hex>` (no `0x`), and refuses to deploy through a Neo-Express RPC without `--force` (G58).
- To check any transaction: `neoxp show transaction <hash> -i chain.neo-express`, then look at `application-log.executions[0].vmstate`, `exception` and `gasconsumed` (the real cost; `transaction.sysfee` is what was charged).
- **A project still on Neo-Express 3.10.1:** its `contract deploy` can exit 0 while the deploy FAULTs `Insufficient GAS.`; upgrade the tool, or use the ContractManagement fallback in G58 (`scripts/verify_n3_e2e.sh` does it automatically).

## 7. Call it
Test-invoke reads with `--results`. These cost nothing and aren't persisted:
```bash
neoxp contract run MyToken symbol --results -i chain.neo-express
neoxp contract run MyToken balanceOf @alice --results -i chain.neo-express
```
**Addresses as arguments:** `@alice` (a Neo-Express wallet), `@N…` (an address) or `#0x…`/`#MyToken` (a contract hash or name). A plain `0x…` argument is passed as bytes in the written order, which is the byte-reversed account: a transfer to it succeeds and the tokens are lost (G190). Short byte values are worse on `contract run`: a `0x` argument of 8 bytes or less arrives as an integer (`0x0102` becomes `02 01`), so pass token ids and other short bytes from an invoke file as a plain `"0x…"` string (G190).

Writes use the signing account given with `-a`. `contract run` sends even when its test run FAULTs and still exits 0 (G172): run each write with `--results` first (free, shows `VM State`), or check `neoxp show transaction <hash>` → `vmstate` after sending.
```bash
neoxp contract run MyToken mint @alice 100000000000 -a alice -i chain.neo-express
neoxp contract run MyToken transfer @alice @bob 100000000 "" -a alice -i chain.neo-express
neoxp contract run MyToken burn @bob 100000000 -a alice -i chain.neo-express
```
`burn` is owner-only in the template and burns from any account.
`@name` resolves a wallet to its Hash160. Amounts are integers in the token's smallest unit (8 decimals here). The `""` is the `data` argument.

## 8. Expected results (test run, at MainNet fees)
GAS per step, **Huyao on** = Neo-Express 3.11.3 default (2026-12-09). **This is what MainNet charges:** a free test run there gave the same 0.00150281 for `mint` (2026-12-25). **Huyao off** = the prices before MainNet's fork of 2026-12-24, for comparing older figures; measured on Neo-Express 3.10.1 with devpack 3.11.3 (2026-12-02), which matches Neo 3.11.3 with Huyao off to the datoshi (G69). Reads and FAULTs are the test-run `gasconsumed`.

| Step | Result | GAS, Huyao on | GAS, Huyao off |
|---|---|---|---|
| Deploy (6) | HALT | 10.00102334 used (10 GAS is the minimum deployment fee); charged 10.10003353 with `--gas 0`, 11.10003353 without | ≈ 10.0018 used |
| `symbol` | `EXAMPLE` (template default) | 0.00009022 (read) | |
| `mint` 1000.00000000 to alice | HALT; balance `100000000000` | 0.00150281 | 0.00338330 |
| `transfer` 1.0 alice → bob | HALT; bob `100000000` | 0.00138488 | 0.00308740 |
| bob signs a transfer of alice's tokens | **HALT, stack `false`**: nothing moves, but the tx "succeeds" (G30) | 0.00010109 | 0.00036044 |
| bob calls `mint` | **FAULT** `No Authorization!` | 0.00016894 | 0.00078485 |
| alice (owner) burns bob's 1.0, then her own 999.0 | HALT; `totalSupply` → `Integer 0` (devpack 3.11.3; contracts built with ≤ 3.10.2 return `ByteString`, G67) | 0.00100559 / 0.00098559 | 0.00267369 / 0.00265369 |

Treat these as ±5 % estimates and measure your own contract.

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `contract "X" not found` right after a deploy that "succeeded" | Neo-Express 3.10.1: deploy FAULTed for lack of GAS (G58) | Upgrade to 3.11.3, or the G58 fallback; check `contract list` |
| Deploy charged ~1.1 GAS more than it used | `--gas` defaults to 1 on top of a 0.1 GAS pad (G58) | `--gas 0` |
| `Settings file 'DotnetToolSettings.xml' was not found in the package` on install | .NET 10 SDK; Neo-Express 3.11.3 needs .NET 11 (G24) | Install the .NET 11 SDK, or use the release binary |
| Framework `10.0.0` not found / exit code 150 | Only .NET 11 installed | `export DOTNET_ROLL_FORWARD=Major` (G24) |
| `GenerateDepsFile` IOException on build | Parallel build race | `dotnet build -m:1` (G29) |
| Neo-Express crashes on start on macOS | No RocksDB | `brew install rocksdb` |
| Gas figures look ~30× too high | Chain still has genesis policy | `policy sync MainNet` (G18) |
| Calls cost about twice the table's figures, or TemporaryStorage calls FAULT | The chain file sets `HF_Huyao` high, or the project is on Neo-Express 3.10.1 (G9, G69) | Remove the setting; upgrade to 3.11.3 |
| `policy set ExecutionFeeFactor 10000` → `requires a value between 1 and 100` | neoxp takes the old-style factor and multiplies by 10,000 (G65; 3.10.1 sent it, it FAULTed and the CLI exited 0) | Use `1` for MainNet's value, or `policy sync MainNet` |
| Client fails decoding `totalSupply` | Contract built with devpack ≤ 3.10.2 returns a `ByteString` (G67) | Decode leniently; rebuild with 3.11.3 |
