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
| [`gotchas/n3-protocol.md`](gotchas/n3-protocol.md) | any N3 transaction, fee or address work; voting, claiming, candidates | G11, G13, G17, G65, G71, G127, G150, G151 |
| [`gotchas/n3-hardforks.md`](gotchas/n3-hardforks.md) | local chains, gas figures, Huyao features (TemporaryStorage, `strLen`), anything that must behave like MainNet | G87, G89, G90, G98, G100 |
| [`gotchas/n3-nodes-rpc.md`](gotchas/n3-nodes-rpc.md) | running a node or Neo-Express, building neo-cli, calling public RPC nodes, indexing events | G2, G10, G23, G70, G86, G91, G93, G111, G118, G128, G131, G142, G143, G149, G152, G160 |
| [`gotchas/csharp.md`](gotchas/csharp.md) | any C# contract (the default N3 language) | G3, G19, G20, G21, G22, G25, G26, G27, G28, G29, G34, G61, G68, G105, G126, G156, G158, G159, G164 |
| [`gotchas/tokens.md`](gotchas/tokens.md) | any token or NFT contract or client | G31, G32, G33, G67, G130 |
| [`gotchas/go.md`](gotchas/go.md) | NeoGo contracts, NeoGo SDK clients, the `neo-go` CLI (deploying/calling from scripts) | G51, G52, G53, G62, G88, G95, G112, G122, G133, G141 |
| [`gotchas/java.md`](gotchas/java.md) | neow3j contracts or the neow3j SDK | G4, G63, G64, G78, G80, G81, G120, G121, G165 |
| [`gotchas/python.md`](gotchas/python.md) | neo3-boa contracts, their tests, neo-mamba clients | G47, G48, G49, G50, G82, G83 |
| [`gotchas/oracles.md`](gotchas/oracles.md) | oracle requests, callbacks, running an oracle node | G54, G55, G72, G74, G77, G96, G132, G139, G140 |
| [`gotchas/notary.md`](gotchas/notary.md) | Notary deposits, notary requests | G84, G85 |
| [`gotchas/neofs.md`](gotchas/neofs.md) | NeoFS containers, objects, the REST gateway, fees | G108, G110, G144, G147, G148 |
| [`gotchas/dapp-wallets.md`](gotchas/dapp-wallets.md) | a web page or app that talks to an N3 wallet (NEP-21 or WalletConnect), NNS names | G8, G38, G39, G40, G41, G101, G102, G106, G123, G129, G135, G136, G137, G145, G146 |
| [`gotchas/neox.md`](gotchas/neox.md) | any Neo X (EVM) contract, script or client; session wallets, x402 payments, agent registration tools | G14, G16, G35, G36, G37, G59, G60, G75, G76, G79, G97, G99, G103, G104, G119, G124, G125, G138, G161, G167, G168, G169, G170, G171 |
| [`gotchas/bridge.md`](gotchas/bridge.md) | bridge deposits, withdrawals, claims, the token/message bridges, the local bridge devnet | G43, G44, G45, G46, G57, G73, G107, G113, G114, G115, G116, G117, G134 |
| [`gotchas/meshline.md`](gotchas/meshline.md) | Meshline: encrypted chat, groups or channels on N3 identities, its SDKs or registry | G153, G154, G155, G157, G166 |
| [`gotchas/game-engines.md`](gotchas/game-engines.md) | a game client (Godot C# or GDScript, other .NET game runtimes) talking to N3 or Neo X | G162, G163 |

## Adding or changing a gotcha
- **Never renumber or delete** an entry; mark it fixed or superseded in its text. Moving an entry between files is fine if the index is updated.

## Core: read these every time
Core numbers: G1, G5, G6, G7, G9, G12, G15, G18, G24, G30, G42, G56, G58, G66, G69.

<a id="g1"></a>
### G1 · Tooling
**Gotcha:** Tutorials point to the **Neo Blockchain Toolkit** VS Code pack and `neo-debugger`. Both repos have been frozen since 2023.

**Fix:** Use the VS Code extensions in the `neo-project/neo-express` repo (`extensions/neodebug-vscode`, `extentions/neo3-visual-tracker`) and NeoDebug.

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
**Gotcha:** `transaction underpriced: policy minGasTipCap needed 20000000000`. **Text on T4 on 2026-12-03:** `transaction gas price below minimum: policy minGasTipCap (including Envelope fee for Envelopes) needed 20000000000, baseFee needed 20000000000, gasTipCap 1000000000, gasFeeCap 21000000000` (code -32000). Match on `minGasTipCap`, not `underpriced`.

**Fix:** Neo X needs **tip ≥ 20 gwei** and **fee cap ≥ base fee (20 gwei) + tip**, i.e. ≥ 40 gwei. For legacy (type 0) txs use gasPrice ≥ 40 gwei. Set these explicitly in Hardhat/Foundry/viem.

**Confirmed:** xdocs FAQ + live RPC (base 20, tip 20, gasPrice 40), 2026-11-17. **Broadcast on T4 2026-12-03** (`verify_neox.sh` step 3, keystore `t4-account`): tip 1 gwei / cap 21 gwei refused at the RPC with the new text, nothing spent; tip 20 / cap 40 gwei mined at effective 40 gwei

<a id="g9"></a>
### G9 · Hardforks
**Gotcha:** Features (Treasury, Notary, Gorgon VM changes, Huyao TemporaryStorage) only exist past a fork height. Local chains with default config may not match MainNet. **Neo-Express 3.10.1 enables every fork at height 0, including Huyao**, which MainNet hasn't activated. *(2026-11-21: in 3.10.x tooling Huyao is an empty placeholder, so this is harmless today; it matters once the tools move to Neo 3.11.x, see G69.)*

**Fix:** Set the heights to match the target network. Neo-Express: in the `.neo-express` file add `"settings": {"protocol.Hardforks.HF_Huyao": "100000000"}` before `neoxp run` (values are block heights; see `docs/settings.md` in neo-express). NeoGo: `Hardforks` in the protocol YAML.

**Confirmed:** Source 2026-11-17; Neo-Express default seen via `getversion`, 2026-11-18

<a id="g12"></a>
### G12 · N3
**Gotcha:** Script hash byte order: stored little-endian, displayed big-endian `0x…`.

**Fix:** Use SDK helpers to convert; never reverse by hand without a test.

**Confirmed:** Source, 2026-11-17

<a id="g15"></a>
### G15 · N3 RPC
**Gotcha:** COZ public RPC endpoints return **HTTP 403** to requests with a default library user agent (Python urllib).

**Fix:** Send an explicit `User-Agent` header. Keep fallbacks (`seedN.neo.org:10332` MainNet, `seedNt5.neo.org:20332` TestNet). Note: the COZ endpoints run **NeoGo**, not the C# node.

**Confirmed:** **Confirmed** 2026-11-17: 403 without UA, success with UA, same machine

<a id="g18"></a>
### G18 · N3
**Gotcha:** Fee estimates based on code defaults (FeePerByte 1000, ExecFeeFactor 30, StoragePrice 100000) are **30–100× too high**. Live: FeePerByte 20, ExecFeeFactor 1, StoragePrice 1000.

**Fix:** Always get fees from `invokefunction` (gasconsumed) and `calculatenetworkfee` on the target network. Configure local chains with live values when estimating costs. **Get them from the network you'll pay on:** TestNet and MainNet have the same policy values, but **from 2026-12-03 until MainNet's Huyao (≈ 2026-12-24) TestNet execution is cheaper** (NEP-17 mint/transfer sysfee ≈ −60 %, netfee ≈ −80 %; G69), so a TestNet figure underestimates MainNet in that window. A test invoke against MainNet is free and needs no wallet.

**Confirmed:** Live RPC, 2026-11-17. TestNet vs MainNet after TestNet's Huyao: 2026-12-04, `scripts/check_huyao_live.py` (same read call: 36,114 vs 65,570 gas) and `recipes/n3-testnet-deploy.md` run 4

<a id="g24"></a>
### G24 · C#
**Gotcha:** On a machine with only **.NET 11+**, the build fails at the `nccs` step: `You must install or update .NET… Framework 'Microsoft.NETCore.App', version '10.0.0'`, `MSB3073 … exited with code 150`. `nccs` (and the framework) target `net10.0`, and .NET doesn't roll a tool forward to a new major version by default.

**Fix:** **Workaround confirmed:** `export DOTNET_ROLL_FORWARD=Major`. With it, nccs 3.10.0 compiled both templates and the template unit tests passed on .NET 11.0.0 (macOS arm64). Cleaner long-term fix: install the .NET 10 runtime side by side. Check with `dotnet --list-runtimes`. **Native .NET 10 confirmed 2026-11-24:** with SDK 10.0.404 / runtime 10.0.15 (from `dotnet-install.sh --channel 10.0`), no roll-forward is needed and `verify_csharp.sh`, `verify_n3_e2e.sh`, `verify_csharp_nep11.sh`, `verify_oracle_neoxp.sh` and `verify_oracle_pricefeed.sh` all pass with **identical gas** to the roll-forward runs, and the same G58/G61 behaviour. So roll-forward is safe, and installing .NET 10 is the no-surprises option.

**Confirmed:** nccs 3.10.0 on .NET 11.0.0 (macOS arm64), 2026-11-17 (fail without, pass with roll-forward); native .NET 10 run 2026-11-24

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
**Gotcha:** **`neoxp contract deploy` (3.10.1, the current NuGet release) can report success while the deploy FAULTs.** It sets the system fee to the RPC test-run's `GasConsumed` with no margin, so `_deploy` can run out of GAS when the block is persisted. The CLI prints "submitted" and exits 0; later calls fail with `contract "X" not found`. Fixed on neo-express master (#836, 2026-09-01: 0.1 GAS pad + `--gas`, waits for the app log) but **not released yet** (latest GitHub tag still `3.10.1` at the **2026-12-07** check, NuGet 3.10.1 at the 2026-12-06 check; master also moved to **Neo 3.11.3 + .NET 11** on 2026-12-01 (#991, `version.json` still 3.10.1), so the next release should bring both the fix and Huyao).

**Fix:** Don't trust the exit code. After deploying, check `neoxp contract list` (or `show transaction <hash>` → `vmstate`). If it's missing, deploy through the native contract with extra GAS: `neoxp contract run 0xfffdc93764dbaddd97c48f252a53ea4643faa3fd deploy file://<abs>.nef <manifest-param> -a <acct> --gas 1`, where `<manifest-param>` is `{"type":"String","value":"<manifest file as a JSON-escaped string>"}` (build it with `json.dumps`; see `scripts/verify_n3_e2e.sh`). Or build neo-express from master.

**Confirmed:** **Confirmed** 2026-11-18: deploy exit 0 → tx FAULT `Insufficient GAS.`, sysfee 1000035860 vs gasconsumed 1000035876 (16 datoshi short). Fallback with `--gas 1` → HALT, contract listed, mint/transfer work. Cause matches neo-express changelog "Unreleased" + PR #836. **Reproduced again 2026-11-23** with `templates/n3-csharp-oracle-pricefeed` (`_deploy` writes the owner): deploy tx FAULT `Insufficient GAS` at 10.0107772. Fallback with `--gas 1` HALTed. **Also at MainNet policy** (2026-12-07): after `policy sync MainNet` the plain deploy FAULTed `Insufficient GAS` (sysfee 10.00035860 charged) and `--gas 0.01` was enough; at the genesis policy `--gas 1` charged 11.0108 for 10.1679 used. **The pad is burned**: unused system fee is not refunded on N3, so size it to the policy. Note `contract run --gas N` is **added** to the estimated sysfee: `--gas 20` made it 30.01 GAS and the node refused it (`PolicyFail … exceeds the default DBFT MaxBlockSystemFee of 20 GAS`). Keep the pad small.

<a id="g66"></a>
### G66 · Neo X / Foundry
**Gotcha:** **`forge script` (Foundry 1.10.0) picks a 1 wei tip on Neo X** unless you set it. Its new `--estimate` presets (`market` default, also `aggressive`) take the priority fee from `eth_feeHistory` reward percentiles. Neo X blocks are mostly empty and report reward **0** (MainNet and T4), even though `eth_maxPriorityFeePerGas` returns 20 gwei. Dry run prints `Estimated max priority fee per gas: 0.000000001 gwei`; broadcasting that hits `transaction underpriced` (G7). The same applies to any library that estimates the tip from fee-history percentiles.

**Fix:** Always pass `--priority-gas-price 20gwei --with-gas-price 40gwei` to `forge script` (G59 for the other commands). In libraries, set `maxPriorityFeePerGas` explicitly or use `eth_maxPriorityFeePerGas`.

**Confirmed:** **Confirmed** 2026-11-20, Foundry 1.10.0 (083e229): `forge script` dry run against T4 with `--estimate market` and `aggressive` → tip 1 wei, max fee 40.000000001 gwei; with the flags → 40 gwei. `eth_feeHistory` (10 blocks, 10/20/50th pct) read live on T4 + MainNet: all 0 except one MainNet block (28 gwei). **Broadcast confirmed on T4 2026-12-03** (Foundry 1.10.1, keystore `t4-account`, `verify_neox_erc721.sh` step 5): `forge script --broadcast` without fee flags printed `Estimated max priority fee per gas: 0.000000001 gwei`, T4 refused it (`policy minGasTipCap … needed 20000000000`, G7), balance unchanged; with the flags it deployed. The refused attempt blocks the next broadcast (G103)

<a id="g69"></a>
### G69 · Hardforks
**Gotcha:** **"Huyao" means different things in different Neo versions.** In Neo **3.10.x** (Neo-Express 3.10.1, devpack/`Neo.SmartContract.Testing` 3.10.2) `HF_Huyao` is an **empty enum entry**: no TemporaryStorage, no repricing, nothing. The Huyao features (TemporaryStorage native, `Storage.FindWithStart`, on-chain hardfork activation, new interop and opcode prices, `StdLib.strLen` counting code points) **ship in Neo v3.11.2** (2026-11-20). Local tools enable Huyao at height 0 (G9, G19), so when they move to 3.11.x, **local gas figures and some results change with no change to your contract**, and they won't match MainNet until Huyao activates there (**scheduled 2026-11-30 by neo-cli v3.11.3: TestNet 21,560,000, live since 2026-12-03 17:46:56 UTC; MainNet 15,990,000 ≈ 2026-12-24**, `n3-core.md` hardfork table). Also from 3.11.2: **forks after Huyao (Iara, Jackalope) can't be set in config**; `ProtocolSettings` throws `Hardfork … cannot be configured in ProtocolSettings; activate it via Policy.activateHardfork`.

**Fix:** Don't ship contracts that rely on Huyao features to a network before its Huyao height has passed (TestNet: passed 2026-12-03; MainNet ≈ 2026-12-24; a contract deploys earlier but FAULTs when called, G90). **`getversion` → `protocol.hardforks` lists the *configured* height, not whether the fork is active:** Neo 3.11.3 and NeoGo 0.124.0 nodes list `Huyao` days before the height. Compare that height with `getblockcount` − 1, or probe a Huyao-only method (`Policy.getTemporaryStorageMaxTTL` FAULTs before Huyao). Gas figures measured on TestNet after 2026-12-03 are lower than MainNet's until 2026-12-24. To match MainNet on 3.11.x local chains, set `HF_Huyao` to a high height (G9). Record the tool's Neo core version next to any gas figure. For post-Huyao forks on a private chain, call `Policy.activateHardfork("Iara", delay)` as the committee instead of editing config.

**Confirmed:** Source, 2026-11-21: `neo` v3.10.2 vs v3.11.2 release tarballs (`grep HF_Huyao src/`: only `Hardfork.cs` in 3.10.2, 19 files in 3.11.2; `TemporaryStorage.cs` absent in 3.10.2; `ProtocolSettings.LastConfigManagedHardfork = HF_Huyao` and the throw in 3.11.2). Live `getversion` MainNet/TestNet: Huyao not listed. *Not yet run on a 3.11 node* (no Neo-Express/devpack release on 3.11 yet) **Run-confirmed 2026-11-27** (`scripts/verify_neo311.sh`, neo-cli privnets): Neo 3.11.3 with Huyao unscheduled gives gas identical to 3.10.2 to the datoshi; with Huyao at 0, mint sysfee −51 %, netfee −73…76 %, `balanceOf` −82 %, `strLen("e\u0301")` 1 → 2, `TemporaryStorage` native appears, `HF_Iara` in `config.json` stops the node (`Hardfork HF_Iara cannot be configured in ProtocolSettings; activate it via Policy…`), committee `Policy.activateHardfork("Iara", 5)` HALTs and `("Huyao", …)` is refused. Table in `concepts/n3-core.md`. Note G87: `getversion` doesn't list policy-activated forks.. **2026-12-03 (devpack/Testing 3.11.3, released 2026-12-02): `Neo.SmartContract.Testing` 3.11.3 runs with Huyao on**: probe test in a copy of the NEP-11 template gives `Engine.Native.StdLib.StrLen("e\u0301")` = 2, `Engine.Native` has `TemporaryStorage`, Policy has `ActivateHardfork`/`GetHardforkActivationHeight`/`Get/SetTemporaryStorageMaxTTL`. So unit-test gas is post-Huyao (on top of genesis fee factors, G19) and won't match MainNet before 2026-12-24. Neo-Express 3.10.1 is still on Neo 3.10 (empty Huyao). **Live on TestNet 2026-12-03** (block 21,560,000 at 17:46:56 UTC), checked read-only 2026-12-04 with `scripts/check_huyao_live.py` on 7 TestNet nodes (seed1t5–5t5 Neo 3.11.3, COZ testnet1/testnet2 + NSPCC NeoGo 0.124.0): all agree; read-call gas `NEO.totalSupply` 65,570 → 36,114, `GAS.symbol` 32,802 → 3,346, `strLen("e\u0301")` 35,099 → 3,607 with result 2 everywhere; exec pico fee factor unchanged (10000); `TemporaryStorage` native present, `Policy.getTemporaryStorageMaxTTL` = 31,536,000,000; **block hashes and state roots identical on C# and NeoGo nodes** at 21,559,999 / 21,560,000 / 21,560,001 / 21,570,000 / 21,584,000. Real txs (`verify_testnet_deploy.sh`, DemoToken, height 21,584,086–094): mint sysfee 0.00326703 → 0.00122276 (−63 %), transfer 0.00292920 → 0.00114484 (−61 %), netfee 0.00037284 → 0.00006831 (−82 %), same on a C# node. MainNet the same day: `seed1` still 3.10.2 (no Huyao listed), COZ `mainnet1` and NSPCC NeoGo 0.124.0 list Huyao@15,990,000, Huyao-only methods FAULT, old gas.
