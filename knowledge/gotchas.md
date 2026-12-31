# Neo Gotchas

Places where docs, tutorials or common assumptions are wrong or out of date, and what to do instead.

## How to use this
1. **Read this whole file before any Neo task.** It holds the 15 gotchas that bite most tasks.
2. **Then read the area files that match your task** (table below). Each is short; skip the ones that don't apply.
3. **Seeing a G-number somewhere** (a recipe, a script, a concept file)? Look it up in [`gotchas/index.md`](gotchas/index.md).

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`gotchas/index.md`](gotchas/index.md) finds any of them.

## Area files
| File | Read when the task involves | Gotchas |
|---|---|---|
| [`gotchas/n3-protocol.md`](gotchas/n3-protocol.md) | any N3 transaction, fee or address work; voting, claiming, candidates; deadlines and `Runtime.Time`; a contract that checks a signature itself (CryptoLib); paying fees for others (relayers), or trusting a test run of somebody else's contract; retrying, replacing or cancelling a transaction that waits | G11, G13, G17, G65, G71, G127, G150, G151, G193, G211, G214, G216 |
| [`gotchas/n3-hardforks.md`](gotchas/n3-hardforks.md) | local chains, gas figures, Huyao features (TemporaryStorage, `strLen`), node versions and fee estimates across a fork, anything that must behave like MainNet | G87, G89, G90, G98, G100, G209 |
| [`gotchas/n3-nodes-rpc.md`](gotchas/n3-nodes-rpc.md) | running a node, Neo-Express or Neo-WorkNet, NeoDebug, building neo-cli, calling public RPC nodes, indexing events | G2, G10, G23, G172, G70, G86, G91, G93, G111, G118, G128, G131, G142, G143, G149, G152, G160, G181, G185, G186, G190, G191, G195, G199, G200, G203, G204, G207 |
| [`gotchas/csharp.md`](gotchas/csharp.md) | any C# contract (the default N3 language) | G3, G19, G20, G21, G22, G25, G26, G27, G28, G29, G34, G61, G68, G105, G126, G156, G158, G159, G164, G213 |
| [`gotchas/tokens.md`](gotchas/tokens.md) | any token or NFT contract or client; showing NFTs to users | G31, G32, G33, G67, G130, G187, G189, G196 |
| [`gotchas/go.md`](gotchas/go.md) | NeoGo contracts, NeoGo SDK clients, the `neo-go` CLI (deploying/calling from scripts) | G51, G52, G53, G62, G88, G95, G112, G122, G133, G141, G183, G201 |
| [`gotchas/java.md`](gotchas/java.md) | neow3j contracts or the neow3j SDK | G4, G63, G64, G78, G80, G81, G120, G121, G165 |
| [`gotchas/python.md`](gotchas/python.md) | neo3-boa contracts, their tests, neo-mamba clients | G47, G48, G49, G50, G82, G83 |
| [`gotchas/oracles.md`](gotchas/oracles.md) | oracle requests, callbacks, running an oracle node (oracle data for a Neo X contract: the Gateway, G197/G198 in `bridge.md`) | G54, G55, G72, G74, G77, G96, G132, G139, G140, G212 |
| [`gotchas/notary.md`](gotchas/notary.md) | Notary deposits, notary requests | G84, G85 |
| [`gotchas/neofs.md`](gotchas/neofs.md) | NeoFS containers, objects, the REST and S3 gateways, fees, static sites, uploads | G108, G109, G110, G144, G147, G148, G176, G177, G178, G179, G180, G188, G205 |
| [`gotchas/dapp-wallets.md`](gotchas/dapp-wallets.md) | a web page or app that talks to an N3 wallet (NEP-21 or WalletConnect), NNS names | G8, G38, G39, G40, G41, G101, G102, G106, G123, G129, G135, G136, G137, G145, G146, G182, G210 |
| [`gotchas/neox.md`](gotchas/neox.md) | any Neo X (EVM) contract, script or client; session wallets (and emptying them), x402 payments, agent registration tools; **on either chain:** a deadline or auction that decides who gets money (G215) | G14, G16, G35, G36, G37, G59, G60, G75, G76, G79, G97, G99, G103, G104, G119, G124, G125, G138, G161, G167, G168, G169, G170, G171, G173, G174, G175, G184, G192, G202, G208, G215 |
| [`gotchas/bridge.md`](gotchas/bridge.md) | bridge deposits, withdrawals, claims, the token/message bridges, the Neo Oracle Gateway (oracle data for Neo X contracts), the local bridge devnet | G43, G44, G45, G46, G57, G73, G107, G113, G114, G115, G116, G117, G134, G197, G198, G206 |
| [`gotchas/meshline.md`](gotchas/meshline.md) | Meshline: encrypted chat, groups or channels on N3 identities, its SDKs or registry | G153, G154, G155, G157, G166 |
| [`gotchas/game-engines.md`](gotchas/game-engines.md) | a game client (Godot C# or GDScript, other .NET game runtimes) talking to N3 or Neo X | G162, G163 |
| [`gotchas/rust.md`](gotchas/rust.md) | a Rust client for N3 (the NeoRust SDK, crate `neo3`) | G194 |

## Adding or changing a gotcha
- **Never renumber or delete** an entry; mark it fixed or superseded in its text. Moving an entry between files is fine if the index is updated.

## Core: read these every time
Core numbers: G1, G5, G6, G7, G9, G12, G15, G18, G24, G30, G42, G56, G58, G66, G69.

<a id="g1"></a>
### G1 · Tooling
**Gotcha:** Tutorials point to the **Neo Blockchain Toolkit** VS Code pack and `neo-debugger`. Both repos have been frozen since 2023.

**Fix:** Use the VS Code extensions in the `neo-project/neo-express` repo (`extensions/neodebug-vscode`, `extentions/neo3-visual-tracker`) and NeoDebug. NeoDebug 3.11.3 isn't on NuGet: build it from source (G191).

**Confirmed:** Repo commit dates, 2026-11-17

<a id="g5"></a>
### G5 · Docs
**Gotcha:** docs.neo.org repo unchanged since Nov 2024; `docs.neo.org/v2/` is Neo Legacy (NEP-5, old VM).

**Fix:** Prefer the devpack `docs/` + `guidance/`, then developers.neo.org. **Never** use `/v2/`.

**Confirmed:** 2026-11-17

<a id="g6"></a>
### G6 · Neo X
**Gotcha:** The Neo X docs give three different EVM versions: Shanghai (old copies), Prague (README, "geth v1.15.11"), "up to osaka" (`networks.md`).

**Fix:** **Resolved:** node genesis configs show Cancun+Prague since 2025-11-13 (MainNet) / 2025-10-27 (T4) and **Osaka since 2026-06-29 / 2026-06-15**. **Live-confirmed 2026-11-18:** PUSH0, TSTORE/TLOAD, MCOPY, BLOBBASEFEE and **CLZ (Osaka)** all execute on MainNet and T4, and the EIP-2935 history contract (Prague) is deployed. Target `osaka` (solc ≥ 0.8.31 default). Don't target `amsterdam`.

**Confirmed:** `bane-labs/go-ethereum` genesis + `scripts/check_live_addresses.py`, 2026-11-18

<a id="g7"></a>
### G7 · Neo X
**Gotcha:** a fee below Neo X's minimum is refused with `transaction underpriced: policy minGasTipCap needed 20000000000` or, on T4 (checked 2026-12-03), `transaction gas price below minimum: policy minGasTipCap (including Envelope fee for Envelopes) needed 20000000000, baseFee needed 20000000000, gasTipCap 1000000000, gasFeeCap 21000000000` (code -32000). Match on `minGasTipCap`, not `underpriced`.

**Fix:** Neo X needs **tip ≥ 20 gwei** and **fee cap ≥ base fee (20 gwei) + tip**, i.e. ≥ 40 gwei. For legacy (type 0) txs use gasPrice ≥ 40 gwei. Set these explicitly in Hardhat/Foundry/viem.

**Confirmed:** xdocs FAQ + live RPC (base 20, tip 20, gasPrice 40), 2026-11-17. **Broadcast on T4 2026-12-03** (`verify_neox.sh` step 3, keystore `t4-account`): tip 1 gwei / cap 21 gwei refused at the RPC with the `gas price below minimum` text, nothing spent; tip 20 / cap 40 gwei mined at effective 40 gwei

<a id="g9"></a>
### G9 · Hardforks
**Gotcha:** Features (Treasury, Notary, Gorgon VM changes, Huyao TemporaryStorage and repricing) only exist past a fork height. A local chain only behaves like the network you target if it has the same forks. **MainNet and TestNet both have every fork up to Huyao** (MainNet since block 15,990,000, 2026-12-24 17:50:05 UTC; TestNet since 2026-12-03), and Neo-Express 3.11.3 enables the same ones at height 0 (`getversion` lists `Huyao@0`), so **its default is the right setting**. A chain file that sets `HF_Huyao` to a high height, or a project on Neo-Express 3.10.1 (no Huyao), runs the old rules: contract calls cost about twice as much, `strLen("e\u0301")` is 1 instead of 2, and there is no TemporaryStorage.

**Fix:** Leave Neo-Express's forks at their defaults, and remove a `protocol.Hardforks.HF_Huyao` setting left in a project's `.neo-express` file. Set it (`"settings": {"protocol.Hardforks.HF_Huyao": "100000000"}` before `neoxp run`; values are block heights, see `docs/settings.md` in neo-express) only to reproduce how a contract behaved before the fork. Only forks up to Huyao can be set this way; `HF_Iara` or `HF_Jackalope` in settings stops `neoxp run` with `Invalid hardfork configuration: HF_Iara cannot be configured via protocol.Hardforks settings` (activate those with `Policy.activateHardfork`, G69). NeoGo: `Hardforks` in the protocol YAML.

**Confirmed:** Source 2026-11-17; Neo-Express default seen via `getversion`, 2026-11-18. **Same gas as MainNet, 2026-12-25:** the NEP-17 template's `mint` costs 0.00150281 GAS in a free deploy-and-call test run on MainNet (`seed1.neo.org`, COZ `mainnet1`) and on a default Neo-Express 3.11.3 chain at MainNet policy. **Re-run 2026-12-09 on Neo-Express 3.11.3** (release binary and NuGet tool, probe chains): default → `Huyao@0`, `strLen` 2, `getTemporaryStorageMaxTTL` 31,536,000,000; with `HF_Huyao` = 100000000 → `Huyao@100000000`, `strLen` 1, `getTemporaryStorageMaxTTL` "doesn't exist in the contract"; `HF_Iara` = 10 → `neoxp run` exits 1 with the message above.

<a id="g12"></a>
### G12 · N3
**Gotcha:** Script hash byte order: stored little-endian, displayed big-endian `0x…`.

**Fix:** Use SDK helpers to convert; never reverse by hand without a test. CLI arguments are a common place for it: a plain `0x…` to `neoxp contract run`, an invoke file or `neoxp contract deploy --data` arrives reversed (G190); pass `@N…` or `#0x…` and read a stored hash back with a getter. **For a contract you pay, don't convert at all:** get its address only from `python3 scripts/n3_contract.py address <rpc> <contract>` (it asks the chain and refuses a byte-reversed hash), then after sending check its event with `n3_contract.py check-event` (G71, G141; SKILL.md, *Paying a contract*).

**Confirmed:** Source, 2026-11-17

<a id="g15"></a>
### G15 · N3 RPC
**Gotcha:** COZ public RPC endpoints return **HTTP 403** to requests with a default library user agent (Python urllib).

**Fix:** Send an explicit `User-Agent` header. Drop nodes that weren't upgraded for a hardfork: they keep answering, with wrong results (G207). Give every page and script several nodes and fail over on every call (G181 lists HTTPS + CORS nodes per network; the plain-HTTP `seedN.neo.org` / `seedNt5.neo.org` nodes are for scripts only, an HTTPS page can't call them). Note: the COZ endpoints run **NeoGo**, not the C# node.

**Confirmed:** **Confirmed** 2026-11-17: 403 without UA, success with UA, same machine

<a id="g18"></a>
### G18 · N3
**Gotcha:** Fee estimates based on code defaults (FeePerByte 1000, ExecFeeFactor 30, StoragePrice 100000) are **30–100× too high**. Live: FeePerByte 20, ExecFeeFactor 1, StoragePrice 1000.

**Fix:** Always get fees from `invokefunction` (gasconsumed) and `calculatenetworkfee` on the target network. Configure local chains with live values when estimating costs. **Get them from the network you'll pay on:** a test invoke against MainNet is free and needs no wallet. TestNet and MainNet have the same policy values and the same forks, and charge the same (checked 2026-12-25); that stops being true whenever a fork is live on only one of them. A cost measured on MainNet before 2026-12-24 is about twice today's for a contract call and five times for a simple network fee (G69). **Nodes on different builds estimate differently after Huyao** (G209: a caught `THROW` costs less on Neo 3.11.6 and NeoGo 0.125.0 than on 3.11.3 and 0.124.0); add a margin for calls that can catch an exception. **A page before the wallet opens** can't call `calculatenetworkfee` for the user's own transaction; price it with a stand-in signer (G182).

**Confirmed:** Live RPC, 2026-11-17. TestNet vs MainNet after TestNet's Huyao: 2026-12-04, `scripts/check_huyao_live.py` (same read call: 36,114 vs 65,570 gas) and `recipes/n3-testnet-deploy.md`. After MainNet's Huyao, 2026-12-25: 36,114 on both, and the same NEP-17 deploy, `mint` and `transfer` cost the same to the datoshi on `seed1.neo.org`, COZ `mainnet1` and `seed1t5.neo.org` (free test runs)

<a id="g24"></a>
### G24 · C#
**Gotcha:** **The Neo C# tools need the .NET 11 SDK.** Every devpack **3.11.6** package (`Neo.SmartContract.Framework`, `Analyzer`, `Testing`, the template and `nccs`) targets **`net11.0` only**, and so does Neo-Express 3.11.3. What goes wrong:
- **An existing `net10.0` project where only the versions are bumped to 3.11.6** doesn't restore: `error NU1202: Package Neo.SmartContract.Framework 3.11.6 is not compatible with net10.0`.
- **Only the .NET 10 SDK installed:** `dotnet tool install Neo.Express` fails with the misleading `The settings file in the tool's NuGet package is invalid: Settings file 'DotnetToolSettings.xml' was not found in the package` (the package has only `tools/net11.0/`; `nccs` 3.11.6 is packaged the same way).
- **A project still on devpack 3.11.3 or earlier, on a machine with only .NET 11:** those target `net10.0`, and the build stops at the `nccs` step with `You must install or update .NET… Framework 'Microsoft.NETCore.App', version '10.0.0'`, `MSB3073 … exited with code 150`.

**Fix:** Install the **.NET 11 SDK** (`dotnet --list-sdks` shows 11.x) and nothing else. Move an existing project in one go: `<TargetFramework>net11.0</TargetFramework>` in **every** `.csproj` (contract and tests), every `Neo.*` package and `nccs` on 3.11.6 (G25), and a `global.json` that pins 10.x changed to 11.x. That move is worth making before MainNet, because older compilers have silent bugs (G213). If the contract is already deployed, check its storage keys before you update it: the rebuild can look for old records under other keys (G213). To build an old project as it is, `export DOTNET_ROLL_FORWARD=Major` or install the .NET 10 runtime. If a machine must stay on .NET 10, Neo-Express's **self-contained release binary** (GitHub release `Neo.Express-<os>-3.11.3`, e.g. `osx-arm64.tar.xz`: `neoxp` plus `librocksdb`) runs with no .NET installed; there is no such binary for `nccs`.

**Confirmed:** 2026-12-29, macOS arm64, .NET SDK 11.0.100 with no .NET 10 and `DOTNET_ROLL_FORWARD` unset: the listings of the 3.11.6 NuGet packages (`lib/net11.0`, `tools/net11.0` only); a copy of `templates/n3-csharp-nep11` with only the versions bumped → NU1202, with `net11.0` as well → builds, all tests pass; `verify_csharp.sh` and every C# and Neo-Express script pass. Devpack `global.json` at v3.11.6: SDK 11.0.100, `latestPatch`. Exit code 150 with nccs 3.10.0 on .NET 11, 2026-11-17; the `DotnetToolSettings.xml` error with SDK 10.0.404 and the Neo-Express release binary without .NET, 2026-12-09.

<a id="g30"></a>
### G30 · Tokens
**Gotcha:** A NEP-17/NEP-11 `transfer` that fails authorisation or balance checks **returns `false` and the tx still HALTs**: fees are spent, nothing moves, and explorers show "success".

**Fix:** Clients: check the returned stack value is `true` (and the `Transfer` notification), not only VM state; from a page, `abortOnFail: true` on the `transfer` call (only on boolean-returning calls: on a `void` method it FAULTs, G129). Contracts: `ExecutionEngine.Assert((bool)Contract.Call(token,"transfer",…))` or `Assert(GAS.Transfer(…))`. **`neo-go wallet nep17 transfer` is different:** its script ends with `ASSERT` after the call, so the stack is empty on HALT and HALT already means `true`; check HALT plus the `Transfer` event (tx `0x4dfc0cdf…cc00`, 2026-12-07: stack `[]`, script ends 0x39).

**Confirmed:** NEP-17/NEP-11 spec + devpack `Nep17Token.Transfer`, 2026-11-18. **Confirmed on chain** (Neo-Express, 2026-11-18): bob-signed transfer of alice's tokens → HALT, stack `false`

<a id="g42"></a>
### G42 · N3 signers
**Gotcha:** When a contract **pulls tokens from the signer** (bridge deposits, DEX swaps, staking: the contract calls `GAS/NEP17.transfer(from, …)` itself), **`CalledByEntry` is not enough**: the token sees the *contract* as caller, not the entry script.

**Fix:** Use `CustomContracts` with `allowedContracts = [token hash(es)]` (what `bridge-sdk-ts` does for `depositNative`). Still never use `Global`. For the N3 bridge's `depositNative`, `[GAS]` is enough (TestNet tx `0x987b09d0…`, 2026-12-07); listing the bridge too is harmless.

**Confirmed:** `@bane-labs/bridge-sdk-ts` 1.0.2 source + core CheckWitness semantics, 2026-11-18. **Confirmed on chain 2026-12-03** (`AxLabs/neox-bridge-devnet`, neo-cli 3.9.1, `scripts/verify_bridge_devnet.sh`): N3 `NeoXBridge.depositNative` with a `CalledByEntry` signer FAULTs in the test run with `Fee transfer failed`; with `CustomContracts` [GAS, bridge] it HALTs. **Token bridge and message bridge 2026-12-03** (same devnet, step 3–4): `depositToken` (NEO) with `CalledByEntry` → `Fee transfer failed`; with `CustomContracts` [GAS, bridge] → `Token transfer failed`; with [GAS, NEO] it HALTs (the bridge itself needn't be listed: `CheckWitness` runs inside the token contracts). `MessageBridge.sendExecutableMessage` (fee payer pays GAS) with `CalledByEntry` → `Fee transfer failed`; [GAS] works

<a id="g56"></a>
### G56 · Shell
**Gotcha:** Pasting commands with **inline `# comments` into interactive zsh** (macOS default) fails: zsh doesn't treat `#` as a comment unless `setopt interactivecomments` is on, so the comment becomes arguments. `~20` in a comment even triggers `zsh: not enough directory stack entries`.

**Fix:** Never put inline comments in copy-paste command blocks for users. Put notes in prose, or tell users to run `setopt interactivecomments`.

**Confirmed:** interactive zsh on macOS, 2026-11-18

<a id="g58"></a>
### G58 · Neo-Express
**Gotcha:** **`neoxp contract deploy` (3.11.3) charges about 1.1 GAS more system fee than the deploy uses, and N3 doesn't refund it.** It adds a fixed 0.1 GAS pad to the RPC estimate (which is short for `_deploy`: 0.001 GAS at MainNet policy, 0.05 GAS at the genesis policy in our runs) **plus its `--gas` option, which defaults to 1 GAS**. A NEP-17 deploy that used 10.001 GAS was charged 11.100. `contract update` does the same. Harmless on a local chain, but a deploy cost read from Neo-Express is ~1.1 GAS too high, and large contracts at the genesis policy get closer to the 20 GAS `MaxBlockSystemFee` (`--gas` is *added*: `--gas 20` makes the tx unplaceable). **In a project still on Neo-Express 3.10.1** the opposite bites: deploy adds no margin, prints "submitted", exits 0, and the tx FAULTs `Insufficient GAS.` (later calls fail with `contract "X" not found`). Upgrade the tool (needs the .NET 11 SDK, G24).
Reported upstream with G172: [neo-project/neo-express#1029](https://github.com/neo-project/neo-express/issues/1029) (2026-12-16). **Fixed on `master`, not in a release** (PR #1030, merged 2026-12-19; checked 2026-12-21 from source): `--gas` defaults to 0 for `contract deploy` and `update`, leaving only the 0.1 GAS pad. Neo-Express 3.11.3 is still the latest release, so keep passing `--gas 0`.

**Fix:** For realistic deploy costs pass **`--gas 0`** (only the 0.1 GAS pad remains; both `--gas 0` deploys in our runs HALTed, at genesis and MainNet policy). Compare `show transaction <hash>` → `sysfee` with the app log's `gasconsumed` to see the true cost. 3.11.3 waits for the application log and reports a FAULTed deploy as an error (changelog and source; no FAULTing deploy was run). Other commands don't: `contract run` exits 0 on a FAULT (G172). **The short estimate is the node's, not the CLI's:** a client that builds its own deploy tx against Neo-Express with sysfee = `invokescript` `gasconsumed` (neon-js, neow3j, neo-mamba) needs its own margin (0.1 GAS covered every case here). **NeoGo `contract deploy` pointed at a Neo-Express RPC refuses to send:** its test run FAULTs `Insufficient GAS.` (seen 2026-12-16 with NeoGo 0.124.0 and Neo-Express 3.11.3, at genesis and MainNet policy) and it says `Use --force flag to send the transaction anyway.` With `--force -e 2` the deploy HALTed, but `--force` also sends a deploy that FAULTs for real (G112): deploy with `neoxp contract deploy` instead, or check `vmstate` after every forced send. On 3.10.1, don't trust the exit code: check `neoxp contract list`, and if the contract is missing deploy through the native contract with a small pad: `neoxp contract run 0xfffdc93764dbaddd97c48f252a53ea4643faa3fd deploy file://<abs>.nef <manifest-param> -a <acct> --gas 0.01` (MainNet policy; 1 at genesis policy), where `<manifest-param>` is `{"type":"String","value":"<manifest file as a JSON-escaped string>"}` (build it with `json.dumps`; `scripts/verify_n3_e2e.sh` does this as a fallback).

**Confirmed:** **3.11.3, 2026-12-09** (`neoxp` NuGet tool and the osx-arm64 release binary, NEP-17 template contract): genesis policy, default `--gas` → HALT, sysfee 11.10100577 vs gasconsumed 10.05239996 (1.0486 burned; the estimate was 0.0514 short); `--gas 0` → HALT, sysfee 10.10100577 (0.0486 burned); after `policy sync MainNet`, `--gas 0` → HALT, sysfee 10.10003353 vs 10.00102334 (0.099 burned). Source: `NodeUtility.InvokeEstimatePadDatoshi` = 0.1 GAS, `ContractCommand.Deploy` `--gas` default `1` (tag 3.11.3, `1f7c2b5`). Every Neo-Express verify script (`verify_n3_e2e`, `verify_csharp_nep11`, `verify_oracle_neoxp`, `verify_oracle_pricefeed`, `verify_go_e2e`, `verify_java`) deployed with plain `contract deploy` and never needed the fallback. **3.10.1, 2026-11-18:** deploy exit 0 → tx FAULT `Insufficient GAS.`, sysfee 1000035860 vs gasconsumed 1000035876 (16 datoshi short); fallback with `--gas 1` → HALT; reproduced 2026-11-23 and 2026-12-07 (at MainNet policy `--gas 0.01` was enough). `contract run --gas 20` → 30.01 GAS → refused (`PolicyFail … exceeds the default DBFT MaxBlockSystemFee of 20 GAS`).

<a id="g66"></a>
### G66 · Neo X / Foundry
**Gotcha:** **`forge script` (Foundry 1.10.0 and later, checked up to 1.11.0) picks a 1 wei tip on Neo X** unless you set it. Its new `--estimate` presets (`market` default, also `aggressive`) take the priority fee from `eth_feeHistory` reward percentiles. Neo X blocks are mostly empty and report reward **0** (MainNet and T4), even though `eth_maxPriorityFeePerGas` returns 20 gwei. Dry run prints `Estimated max priority fee per gas: 0.000000001 gwei`; broadcasting that hits `transaction underpriced` (G7). The same applies to any library that estimates the tip from fee-history percentiles.

**Fix:** Always pass `--priority-gas-price 20gwei --with-gas-price 40gwei` to `forge script` (G59 for the other commands). In libraries, set `maxPriorityFeePerGas` explicitly or use `eth_maxPriorityFeePerGas`.

**Confirmed:** **Confirmed** 2026-11-20, Foundry 1.10.0 (083e229): `forge script` dry run against T4 with `--estimate market` and `aggressive` → tip 1 wei, max fee 40.000000001 gwei; with the flags → 40 gwei. `eth_feeHistory` (10 blocks, 10/20/50th pct) read live on T4 + MainNet: all 0 except one MainNet block (28 gwei). **Broadcast confirmed on T4 2026-12-03** (Foundry 1.10.1, keystore `t4-account`, `verify_neox_erc721.sh` step 5): `forge script --broadcast` without fee flags printed `Estimated max priority fee per gas: 0.000000001 gwei`, T4 refused it (`policy minGasTipCap … needed 20000000000`, G7), balance unchanged; with the flags it deployed. The refused attempt blocks the next broadcast (G103). **Re-checked 2026-12-22 on Foundry 1.11.0** (`a854871`): dry run against T4 without fee flags, with `--estimate market` and `aggressive` → tip 1 wei, max fee 40.000000001 gwei; with the flags → 40 gwei; T4 `eth_feeHistory` (10 blocks) rewards all 0

<a id="g69"></a>
### G69 · Hardforks
**Gotcha:** **"Huyao" means different things in different Neo versions.** The local tools are on **Neo 3.11.3** and enable Huyao at height 0 (G9, G19): **Neo-Express 3.11.3** (2026-12-08) and devpack/`Neo.SmartContract.Testing` 3.11.3. So TemporaryStorage, `Storage.FindWithStart`, on-chain hardfork activation, the new interop and opcode prices and `StdLib.strLen` counting code points are all live locally, **and on both public networks** (TestNet since block 21,560,000, 2026-12-03 17:46:56 UTC; MainNet since block 15,990,000, 2026-12-24 17:50:05 UTC; `n3-core.md` hardfork table). **A contract deployed before the fork runs by the new rules too:** a length check built on `strLen` counts emoji and combined characters differently than it did (G98), and gas figures or fixed fee settings from before the fork are too high. **A project still on Neo 3.10.x tools** (Neo-Express 3.10.1, devpack 3.10.x) has `HF_Huyao` as an **empty enum entry**: no TemporaryStorage, no repricing, so its results and gas don't match either network; upgrade the tools to 3.11.3 together. Also from 3.11.2: **forks after Huyao (Iara, Jackalope) can't be set in config**; `ProtocolSettings` throws `Hardfork … cannot be configured in ProtocolSettings; activate it via Policy.activateHardfork` (Neo-Express: `Invalid hardfork configuration: HF_Iara cannot be configured via protocol.Hardforks settings`).

**Fix:** Use tools on Neo 3.11.x with their default forks. Contracts may use Huyao features on both networks; on any other chain, check first that the fork is active (a contract deploys anyway but FAULTs when called, G90). **`getversion` → `protocol.hardforks` lists the *configured* height, not whether the fork is active:** Neo 3.11.3 and NeoGo 0.124.0 nodes list `Huyao` days before the height. Compare that height with `getblockcount` − 1, or probe a Huyao-only method (`Policy.getTemporaryStorageMaxTTL` FAULTs before Huyao). Record the tool's Neo core version next to any gas figure. For post-Huyao forks on a private chain, call `Policy.activateHardfork("Iara", delay)` as the committee instead of editing config.

**Confirmed:** Source, 2026-11-21: `neo` v3.10.2 vs v3.11.2 release tarballs (`grep HF_Huyao src/`: only `Hardfork.cs` in 3.10.2, 19 files in 3.11.2; `TemporaryStorage.cs` absent in 3.10.2; `ProtocolSettings.LastConfigManagedHardfork = HF_Huyao` and the throw in 3.11.2). Live `getversion` MainNet/TestNet: Huyao not listed. **Run-confirmed 2026-11-27** (`scripts/verify_neo311.sh`, neo-cli privnets): Neo 3.11.3 with Huyao unscheduled gives gas identical to 3.10.2 to the datoshi; with Huyao at 0, mint sysfee −51 %, netfee −73…76 %, `balanceOf` −82 %, `strLen("e\u0301")` 1 → 2, `TemporaryStorage` native appears, `HF_Iara` in `config.json` stops the node (`Hardfork HF_Iara cannot be configured in ProtocolSettings; activate it via Policy…`), committee `Policy.activateHardfork("Iara", 5)` HALTs and `("Huyao", …)` is refused. Table in `concepts/n3-core.md`. Note G87: `getversion` doesn't list policy-activated forks. **2026-12-03 (devpack/Testing 3.11.3, released 2026-12-02): `Neo.SmartContract.Testing` 3.11.3 runs with Huyao on**: probe test in a copy of the NEP-11 template gives `Engine.Native.StdLib.StrLen("e\u0301")` = 2, `Engine.Native` has `TemporaryStorage`, Policy has `ActivateHardfork`/`GetHardforkActivationHeight`/`Get/SetTemporaryStorageMaxTTL`. So unit-test gas is post-Huyao, like both networks (on top of genesis fee factors, G19). Neo-Express 3.10.1 is on Neo 3.10 (empty Huyao). **Live on TestNet 2026-12-03** (block 21,560,000 at 17:46:56 UTC), checked read-only 2026-12-04 with `scripts/check_huyao_live.py` on 7 TestNet nodes (seed1t5–5t5 Neo 3.11.3, COZ testnet1/testnet2 + NSPCC NeoGo 0.124.0): all agree; read-call gas `NEO.totalSupply` 65,570 → 36,114, `GAS.symbol` 32,802 → 3,346, `strLen("e\u0301")` 35,099 → 3,607 with result 2 everywhere; exec pico fee factor unchanged (10000); `TemporaryStorage` native present, `Policy.getTemporaryStorageMaxTTL` = 31,536,000,000; **block hashes and state roots identical on C# and NeoGo nodes** at 21,559,999 / 21,560,000 / 21,560,001 / 21,570,000 / 21,584,000. Real txs (`verify_testnet_deploy.sh`, DemoToken, height 21,584,086–094): mint sysfee 0.00326703 → 0.00122276 (−63 %), transfer 0.00292920 → 0.00114484 (−61 %), netfee 0.00037284 → 0.00006831 (−82 %), same on a C# node. MainNet the same day: `seed1` on 3.10.2 (no Huyao listed), COZ `mainnet1` and NSPCC NeoGo 0.124.0 list Huyao@15,990,000, Huyao-only methods FAULT, old gas. **Neo-Express 3.11.3, 2026-12-09:** node `/Neo:3.11.3/`, `Huyao@0` by default; NEP-17 template at MainNet policy: mint sysfee 0.00150281, transfer 0.00138488 GAS (a project on Neo-Express 3.10.1 measures pre-Huyao gas, 0.00338330 / 0.00308740); `HF_Huyao` = 100000000 restores `strLen` 1 and removes TemporaryStorage (G9). **Live on MainNet 2026-12-24** (block 15,990,000 at 17:50:05 UTC), checked read-only 2026-12-25 with `scripts/check_after_huyao.py mainnet` on 10 public nodes (7 C# on Neo 3.11.6, 3 NeoGo 0.125.0): same block hashes and state roots at 15,989,999 / 15,990,000 / 15,990,001 / 15,990,100 / 15,995,000 / 16,013,674, every node's state confirmed by the state validators, `strLen` 2, the same read gas as TestNet, TemporaryStorage works.
