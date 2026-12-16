# Gotcha index

Every gotcha by number, with its file. The always-read core is [`../gotchas.md`](../gotchas.md); the rest are grouped by area in this folder.

| # | Area | File | In short |
|---|---|---|---|
| [G1](../gotchas.md#g1) | Tooling | core (`gotchas.md`) | Tutorials point to the Neo Blockchain Toolkit VS Code pack and `neo-debugger`. |
| [G2](n3-nodes-rpc.md#g2) | Node | `n3-nodes-rpc.md` | `neo-modules` repo frozen at v3.7.5. |
| [G3](csharp.md#g3) | C# | `csharp.md` | Old guides say .NET 6/7/8. |
| [G4](java.md#g4) | Java | `java.md` | `AxLabs/neow3j` links are dead. |
| [G5](../gotchas.md#g5) | Docs | core (`gotchas.md`) | docs.neo.org repo unchanged since Nov 2024; `docs.neo.org/v2/` is Neo Legacy (NEP-5, old VM). |
| [G6](../gotchas.md#g6) | Neo X | core (`gotchas.md`) | The Neo X docs give three different EVM versions (Shanghai, Prague, up to Osaka); compile for `osaka` or lower. |
| [G7](../gotchas.md#g7) | Neo X | core (`gotchas.md`) | Neo X refuses transactions with a tip under 20 gwei (`transaction underpriced` / `gas price below minimum`). |
| [G8](dapp-wallets.md#g8) | Standards | `dapp-wallets.md` | NEP-20 (wallet auth) and NEP-33 (`neoauth://`) aren't on `neo-project/proposals` master: the text is in open PRs #134 and #222 (branches `authentication-scheme`, `dapp-auth-uri-scheme`). |
| [G9](../gotchas.md#g9) | Hardforks | core (`gotchas.md`) | Features only exist past a fork height; Neo-Express 3.11.3 has every fork incl. Huyao at 0 (set `HF_Huyao` high to match MainNet before ≈ 2026-12-24). |
| [G10](n3-nodes-rpc.md#g10) | Git | `n3-nodes-rpc.md` | Core Neo repos default to `master-n3`. |
| [G11](n3-protocol.md#g11) | N3 | `n3-protocol.md` | Block time is set on chain by the committee (3,000 ms live), not by `MillisecondsPerBlock: 15000` in config. |
| [G12](../gotchas.md#g12) | N3 | core (`gotchas.md`) | Script hashes are stored little-endian and displayed big-endian (`0x…`); don't reverse by hand. CLI `0x…` arguments to Neo-Express arrive reversed (G190). |
| [G13](n3-protocol.md#g13) | N3 | `n3-protocol.md` | On networks past Faun, `Policy.getExecFeeFactor` isn't the precise value. |
| [G14](neox.md#g14) | Neo X | `neox.md` | Chainlist and some third-party docs list the block gas limit as 30,000,000. |
| [G15](../gotchas.md#g15) | N3 RPC | core (`gotchas.md`) | COZ public RPC endpoints return HTTP 403 to requests with a default library user agent (Python urllib). |
| [G16](neox.md#g16) | Neo X | `neox.md` | `web3_clientVersion` reports the Neo X release (e.g. `v0.7.0`), not the upstream geth version, so it can't tell you the EVM fork. |
| [G17](n3-protocol.md#g17) | N3 | `n3-protocol.md` | Docs say a transaction stays valid for "about a day". |
| [G18](../gotchas.md#g18) | N3 | core (`gotchas.md`) | Fee estimates based on code defaults (FeePerByte 1000, ExecFeeFactor 30, StoragePrice 100000) are 30–100× too high. |
| [G19](csharp.md#g19) | C# testing | `csharp.md` | `Neo.SmartContract.Testing` starts from genesis fee defaults, so unit-test gas is far above MainNet. |
| [G20](csharp.md#g20) | C# | `csharp.md` | The devpack's own `guidance/GETTING-STARTED-GUIDE.md` recommends the NEO Blockchain Toolkit (stale, G1) and builds from a hand-edited `classlib` instead of … |
| [G21](csharp.md#g21) | C# | `csharp.md` | Static fields look like state but reset on every invocation. |
| [G22](csharp.md#g22) | C# | `csharp.md` | Lambdas created in a `foreach` see the last iteration's value (captured locals are shared fields). |
| [G23](n3-nodes-rpc.md#g23) | Neo-Express | `n3-nodes-rpc.md` | `neoxp contract run --witness-scope` only accepts `None`, `CalledByEntry`, `Global`. |
| [G24](../gotchas.md#g24) | C# | core (`gotchas.md`) | nccs 3.11.3 needs .NET 10 (or `DOTNET_ROLL_FORWARD=Major`), Neo-Express 3.11.3 needs the .NET 11 SDK (on .NET 10 the install fails with a misleading `DotnetToolSettings.xml` error; the release binary needs no .NET). |
| [G25](csharp.md#g25) | C# | `csharp.md` | Scaffolded projects pin 3.10.0 packages and tool even with template 3.10.1 installed (`--force`). |
| [G26](csharp.md#g26) | C# | `csharp.md` | NEP-17 template build warns `CS8632` (nullable annotation outside a nullable context) because its csproj doesn't enable nullable but the code uses `object?`. |
| [G27](csharp.md#g27) | C# | `csharp.md` | The manifest ABI contains an `_initialize` method you never wrote. |
| [G28](csharp.md#g28) | C# | `csharp.md` | The `neocontract` solution template outputs `bin/sc/Contract.nef` / `Contract.manifest.json` / `Contract.artifacts.cs` / `Contract.nefdbgnfo`, named after … |
| [G29](csharp.md#g29) | C# | `csharp.md` | First `dotnet build` of a fresh `neocontract` solution can fail with a parallel-build race (`MSB4018` … `deps.json` in use). |
| [G30](../gotchas.md#g30) | Tokens | core (`gotchas.md`) | A NEP-17/NEP-11 `transfer` that fails returns `false` and the tx still HALTs: fees spent, nothing moved. |
| [G31](tokens.md#g31) | NFT | `tokens.md` | NEP-11 allows tokenIds up to 64 bytes, but the devpack's `Nep11Token` throws above 43 bytes. |
| [G32](tokens.md#g32) | NFT | `tokens.md` | NEP-24 `royaltyInfo`: the spec text and the devpack's `RoyaltyNep11Token` return different shapes. |
| [G33](tokens.md#g33) | C# tokens | `tokens.md` | Devpack token base classes use storage prefixes `0x00`–`0x06` (supply, balances, NFT counter/state/index, royalties). |
| [G34](csharp.md#g34) | C# testing | `csharp.md` | `Neo.SmartContract.Testing.TestingStandards` has `Nep17Tests<T>` and `OwnableTests<T>`, but no NEP-11 test base. |
| [G35](neox.md#g35) | Neo X | `neox.md` | The docs list Multicall3 at non-canonical addresses (MainNet `0xD6010D102015fEa9cB3a9AbFBB51994c0Fd6E672`, TestNet … |
| [G36](neox.md#g36) | Neo X | `neox.md` | viem's built-in `neoxT4` chain uses RPC `https://testnet.rpc.banelabs.org/`, which isn't in the official docs list. |
| [G37](neox.md#g37) | Neo X | `neox.md` | Observed MainNet block interval ≈ 9 s, not the configured 5 s (`dbft.period`): periods in `block.timestamp`, not block counts; the primary's clock sets the timestamp (≥ parent, never ahead; can lag): off-chain actors act only after a block stamped past the deadline (equal stamps), contracts close the deadline itself; `elapsed` can be 0; rule `SOL-BLOCK-PERIOD`. |
| [G38](dapp-wallets.md#g38) | WalletConnect | `dapp-wallets.md` | The WalletConnect SDK guide mislabels `extraSystemFee`/`networkFeeOverride` units (they are datoshi). |
| [G39](dapp-wallets.md#g39) | dApp | `dapp-wallets.md` | Wallet error shapes differ: NEP-21 rejects with a numeric `code` (10006 = cancelled), NeoLine legacy with a string `type`. |
| [G40](dapp-wallets.md#g40) | dApp | `dapp-wallets.md` | Witness-rules scope string is `"WitnessRules"` in NEP-21 but `"Rules"` in the WalletConnect SDK. |
| [G41](dapp-wallets.md#g41) | dApp | `dapp-wallets.md` | A `transfer` returning `false` HALTs successfully (G30), and wallets report it as sent. |
| [G42](../gotchas.md#g42) | N3 signers | core (`gotchas.md`) | When a contract pulls tokens from the signer (bridge deposits, swaps, staking), `CalledByEntry` isn't enough: use `CustomContracts`. |
| [G43](bridge.md#g43) | Bridge | `bridge.md` | GAS bridged N3 → Neo X to a contract address is not delivered (claimable); tokens are; N3 withdrawals to contracts are claimable for both. |
| [G44](bridge.md#g44) | Bridge | `bridge.md` | `withdrawNative` on Neo X reverts with `InvalidAmount` unless `msg.value − fee` is a multiple of 10^10 wei (N3 GAS = 8 decimals). |
| [G45](bridge.md#g45) | Bridge | `bridge.md` | The `bridge-neo-contracts` README lists the same N3 MessageBridge (`0xde9cc5…bd11`) and ExecutionManager (`0x1c8a07…dfea`) hashes for MainNet and TestNet. |
| [G46](bridge.md#g46) | Bridge | `bridge.md` | Message-bridge messages are relayed but never executed automatically. |
| [G47](python.md#g47) | Python | `python.md` | Tutorials and older examples import from `boa3.builtin.` (pre-1.0 API). |
| [G48](python.md#g48) | Python | `python.md` | neo3-boa puts Python function names in the manifest verbatim (`def Main` → `Main`, `def balance_of` → `balance_of`). |
| [G49](python.md#g49) | Python | `python.md` | neo3-boa 1.5.0 has no `Notary` or `Treasury` native wrappers (Echidna/Faun contracts). |
| [G50](python.md#g50) | Python testing | `python.md` | boa-test-constructor's bundled NeoGo test chain enables hardforks up to Faun only, not Gorgon (`boaconstructor/data/protocol.unittest.yml`), runs 100 ms … |
| [G51](go.md#g51) | Go | `go.md` | Go: `storage.Get` returns `nil` for a missing key, and `.(int)` on it doesn't panic. |
| [G52](go.md#g52) | Go | `go.md` | Closures compile without any error or warning, but captured variables read as Null on chain. |
| [G53](go.md#g53) | Go/Java | `go.md` | In `_deploy`/`@OnDeployment`, the calling script hash is ContractManagement, not the deployer. |
| [G54](oracles.md#g54) | Oracle | `oracles.md` | Oracle requests fail or never answer because of node defaults: only `application/json`, no private hosts, 2 redirects, 5 s timeout. |
| [G55](oracles.md#g55) | Oracle | `oracles.md` | The oracle callback `result` is the JSONPath filter output serialised as a JSON array, not the raw value. |
| [G56](../gotchas.md#g56) | Shell | core (`gotchas.md`) | Inline `# comments` in commands pasted into interactive zsh break them. |
| [G57](bridge.md#g57) | Bridge | `bridge.md` | The Neo X docs' example address for the NEO ERC-20 on T4 (`0xc28736dc83f4fd43d6fb832Fd93c3eE7bB26828f`) has no code. |
| [G58](../gotchas.md#g58) | Neo-Express | core (`gotchas.md`) | `neoxp contract deploy` 3.11.3 burns ~1.1 GAS extra system fee (`--gas` defaults to 1; use `--gas 0`); 3.10.1 reports success while the deploy FAULTs. NeoGo `contract deploy` against a Neo-Express RPC refuses (test run `Insufficient GAS.`) unless `--force`. |
| [G59](neox.md#g59) | Foundry | `neox.md` | `forge create` takes `--gas-price`, not `--with-gas-price` (that flag is `forge script` only). |
| [G60](neox.md#g60) | Neo X local testing | `neox.md` | Anvil doesn't model Neo X's fee policy. |
| [G61](csharp.md#g61) | C# testing | `csharp.md` | C# template 3.10.2 as shipped: unit tests fail to load the MSTest assembly (fixed in 3.11.3). |
| [G62](go.md#g62) | Go | `go.md` | A `Hash160` read back from storage with `.(interop.Hash160)` (or `[]byte`) is returned as a Buffer stack item, not a ByteString: the assertion compiles to … |
| [G63](java.md#g63) | Java | `java.md` | The official neow3j examples' `build.gradle` fails on Gradle 9 (`sourceCompatibility`). |
| [G64](java.md#g64) | Java | `java.md` | `./gradlew neow3jCompile -PclassName=com.example.X` doesn't set the class to compile (`property 'className' doesn't have a configured value`). |
| [G65](n3-protocol.md#g65) | N3 policy | `n3-protocol.md` | Since Faun, `Policy.setExecFeeFactor` takes pico units, but `getExecFeeFactor` still returns the old-style factor (pico ÷ 10,000, rounded down). |
| [G66](../gotchas.md#g66) | Neo X / Foundry | core (`gotchas.md`) | `forge script` (Foundry 1.10.0) picks a 1 wei tip on Neo X unless you set it. |
| [G67](tokens.md#g67) | C# tokens | `tokens.md` | `totalSupply` of devpack tokens (`Nep17Token`, `Nep11Token`) is returned as a `ByteString`, not an Integer, as soon as anything has been minted: … |
| [G68](csharp.md#g68) | C# testing | `csharp.md` | Iterators returned to a test are always empty in `Neo.SmartContract.Testing` 3.10.2. |
| [G69](../gotchas.md#g69) | Hardforks | core (`gotchas.md`) | "Huyao" means different things in different Neo versions. |
| [G70](n3-nodes-rpc.md#g70) | N3 RPC | `n3-nodes-rpc.md` | Repeating an identical JSON-RPC request to the COZ public endpoints within ~2 s returns the cached first response. |
| [G71](n3-protocol.md#g71) | Go / byte order | `n3-protocol.md` | NeoGo labels script-hash byte order the opposite way to the C# tools. |
| [G72](oracles.md#g72) | Oracle | `oracles.md` | `gasForResponse` also pays the response transaction's network fee, so the callback gets less than you set; the unused rest is burned, not refunded. |
| [G73](bridge.md#g73) | Bridge / byte order | `bridge.md` | Neo X → N3 withdrawals: `_to` is the N3 script hash in display order (`0x…`), not the address's byte order. |
| [G74](oracles.md#g74) | Oracle / witness | `oracles.md` | `Runtime.CheckWitness(user)` inside an oracle callback is false for a normal request, even though `user` signed the request. |
| [G75](neox.md#g75) | Neo X / viem | `neox.md` | `client.multicall()` throws on viem's Neo X chains: their definitions have no `multicall3` address. |
| [G76](neox.md#g76) | Foundry deps | `neox.md` | A copied Foundry project doesn't restore its dependencies from `foundry.lock`. |
| [G77](oracles.md#g77) | Oracle / StdLib | `oracles.md` | `StdLib.JsonDeserialize` FAULTs on a JSON number with a fraction (`Decimal value is not allowed`). |
| [G78](java.md#g78) | Java | `java.md` | neow3j 3.25.0 removed `StorageContext`. |
| [G79](neox.md#g79) | Neo X / eth_call | `neox.md` | `eth_call` of a payable call with fee fields fails with `insufficient funds` even when `value` is covered. |
| [G80](java.md#g80) | Java SDK / NeoGo nodes | `java.md` | neow3j's stock fee estimate fails through NeoGo nodes (incl. `*.neo.coz.io`) for hash-only signers; up to 3.25.1 for every signer (fixed for account signers in 3.25.2-SNAPSHOT). |
| [G81](java.md#g81) | Java SDK / wallets | `java.md` | neow3j `Wallet.fromNEP6Wallet` throws when the NEP-6 wallet has no default account. |
| [G82](python.md#g82) | Python SDK / wallets | `python.md` | neo-mamba 3.3.0 can't load a NeoGo NEP-6 wallet, and the schema error prints the encrypted keys. |
| [G83](python.md#g83) | Python SDK | `python.md` | neo-mamba's `ChainFacade.invoke` sends a transaction even when its test run FAULTs, and you pay for it. |
| [G84](notary.md#g84) | Notary / Go SDK | `notary.md` | NeoGo's `notary.Actor.MakeUnsignedCall`/`MakeUnsignedRun` give the main tx a lifetime of only `validators + 1` blocks. |
| [G85](notary.md#g85) | Notary | `notary.md` | Notary-assisted transactions don't work on public N3 MainNet or TestNet today. |
| [G86](n3-nodes-rpc.md#g86) | Node / macOS | `n3-nodes-rpc.md` | Building and running neo-cli from source on a Mac fails in several ways that the README doesn't mention. |
| [G87](n3-hardforks.md#g87) | Hardforks / RPC | `n3-hardforks.md` | `getversion` doesn't show hardforks activated through `Policy.activateHardfork` (Iara, Jackalope and later, Neo ≥ 3.11). |
| [G88](go.md#g88) | Go / Huyao | `go.md` | Go wrappers for Huyao features (TemporaryStorage, `FindWithStart`) need neo-go v0.124.0's `pkg/interop`; the entry gives the pin. |
| [G89](n3-hardforks.md#g89) | TemporaryStorage (Huyao) | `n3-hardforks.md` | TemporaryStorage is not "10× cheaper storage". |
| [G90](n3-hardforks.md#g90) | Hardforks / deploy | `n3-hardforks.md` | A contract using Huyao features deploys fine where Huyao isn't active, then FAULTs when called. |
| [G91](n3-nodes-rpc.md#g91) | N3 RPC | `n3-nodes-rpc.md` | `findstorage` pages differently on old and new nodes. |
| [G93](n3-nodes-rpc.md#g93) | N3 RPC / app logs (Neo ≥ 3.11.3) | `n3-nodes-rpc.md` | C# nodes on Neo 3.11.3 can't return deeply nested stack items as JSON (neo#4857, not a consensus change, so Huyao on or off). |
| [G95](go.md#g95) | Go | `go.md` | A named function used as a value compiles to Null, silently. |
| [G96](oracles.md#g96) | Oracle node (neo-node ≤ 3.10.2) | `oracles.md` | C# oracle node ≤ 3.10.2 (fixed in v3.11.3): a relative redirect is answered `Timeout`, and a bad filter can spoil other requests. |
| [G97](neox.md#g97) | Neo X / ERC-8004 | `neox.md` | ERC-8004 on Neo X: `agentId` starts at 0, `getSummary` truncates decimals, and the client list matters for reputation reads. |
| [G98](n3-hardforks.md#g98) | RPC nodes / StdLib | `n3-hardforks.md` | `StdLib.strLen` gives different answers on NeoGo and C# nodes on MainNet until its Huyao (≈ 2026-12-24). |
| [G99](neox.md#g99) | Neo X / ERC-8004 / NeoFS | `neox.md` | `neofs:` agent URIs don't say which NeoFS network, and Neo X T4 agents' files live on NeoFS MainNet. |
| [G100](n3-hardforks.md#g100) | Go / Hardforks | `n3-hardforks.md` | A NeoGo v0.124.0 privnet runs with Huyao on from block 0, so it doesn't behave like MainNet (MainNet gets Huyao at 15,990,000, ≈ 2026-12-24). |
| [G101](dapp-wallets.md#g101) | dApp / NeoLine | `dapp-wallets.md` | NeoLine's NEP-21 `getAccounts()` returns `hash` in display order but without the `0x` prefix, while events and application logs give the same account as a … |
| [G102](dapp-wallets.md#g102) | dApp / NeoLine | `dapp-wallets.md` | NeoLine's NEP-21 `getBalance(asset, account)` returns a string of raw integer units, not a decimal amount: 100 GAS came back as `"10000000000"` (8 decimals). |
| [G103](neox.md#g103) | Foundry | `neox.md` | After a refused `forge script --broadcast`, the next broadcast of the same script fails at once (use `--start-fresh`). |
| [G104](neox.md#g104) | Foundry | `neox.md` | Foundry 1.10.1 wraps some `cast … --json` output in an envelope, others not. |
| [G105](csharp.md#g105) | C# testing | `csharp.md` | `Nep17Tests<T>` (Neo.SmartContract.Testing 3.11.3) fails out of the box for a token that starts with no supply, and its event assert is cumulative. |
| [G106](dapp-wallets.md#g106) | dApp / NeoGo RPC | `dapp-wallets.md` | A browser page can't call your own NeoGo node's RPC by default (no CORS). |
| [G107](bridge.md#g107) | Bridge / local devnet | `bridge.md` | `AxLabs/neox-bridge-devnet` deploys both chains and all bridge contracts but has no relayer, so nothing ever crosses, and it needs four fixes on a Mac with … |
| [G108](neofs.md#g108) | NeoFS | `neofs.md` | A bearer token can't authorise uploads to an `eacl-public-read` container. |
| [G109](neofs.md#g109) | NeoFS / local dev | `neofs.md` | On arm64 hosts the REST gateway in `neofs-aio` is an x86-64 binary run under qemu; it has crashed there, and then everything on :8090 fails while the container shows Up (`docker restart aio`). |
| [G110](neofs.md#g110) | NeoFS | `neofs.md` | NeoFS fees are in 12-decimal GAS, not datoshi. |
| [G111](n3-nodes-rpc.md#g111) | N3 RPC / dApp history | `n3-nodes-rpc.md` | `getnep17transfers` differs by node: NeoGo fee rows carry the block hash, self-transfers come back twice, COZ testnet1 leaves out transfers (2026-12-03, still on 0.124.0 2026-12-04); C# TokensTracker 3.11.3 drops transfers at exactly `endTime` (drop rows at a window's end, the next window has them); NeoGo's `transfernotifyindex` is always 0. |
| [G112](go.md#g112) | NeoGo CLI | `go.md` | `neo-go` reads flags only before the first positional argument: a flag after it is an error or, worse, an extra contract argument that `--force` sends as a FAULT; `calc-hash -i` doesn't exist (`--in`). |
| [G113](bridge.md#g113) | Bridge / message sender | `bridge.md` | N3 → Neo X messages sent from a wallet record the entry-script hash as sender (different every tx, not the account); targets are called by the ExecutionManager. |
| [G114](bridge.md#g114) | Bridge / message execution | `bridge.md` | Failed cross-chain calls: Neo X has `allowFailure` (result false or revert `ExecutionFailed`); N3 has none: a FAULTing call or too-narrow callFlags means the message can never run. |
| [G115](bridge.md#g115) | Bridge / token amounts | `bridge.md` | Token bridge scaling differs per side (NEO: N3 0, Neo X 18): withdraw whole NEO (multiple of 10^18 wei) or `InvalidAmount`; approve first or simulations only show `ERC20InsufficientAllowance`. |
| [G116](bridge.md#g116) | Bridge / stuck claimables | `bridge.md` | N3 token claimables to a contract that refuses the token (MessageBridge: GAS only) can never be claimed; a withdrawal the N3 bridge can't cover becomes a claimable even for an account. |
| [G117](bridge.md#g117) | Bridge / message limits and formats | `bridge.md` | Message bridges differ: max size N3 800 B vs Neo X 10,240; windows ms vs s; timestamps in origin units; results StdLib (N3) vs ABI (Neo X); relayer translates metadata. |
| [G118](n3-nodes-rpc.md#g118) | N3 RPC / governance | `n3-nodes-rpc.md` | `getcandidates` stops at 256 (page `getAllCandidates` past that); its `active` flag means next-block validator, not committee; the committee (`getcommittee`) is recomputed only every 21 blocks, so it can differ from the top 21 by votes. |
| [G119](neox.md#g119) | Neo X / viem | `neox.md` | viem caches `getBlockNumber()` for 4 s on Neo X chains (no `blockTime` → 12 s assumed), so a log scan right after a receipt stops one block short and misses the new event; use `{ cacheTime: 0 }`. |
| [G120](java.md#g120) | Java tests / Docker (Colima) | `java.md` | neow3j devpack-test on Colima: `Could not find a valid Docker environment`, then a Ryuk `docker.sock` mount error; set `DOCKER_HOST` and `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock`. |
| [G121](java.md#g121) | Java tests / devpack-test | `java.md` | devpack-test deploys with the genesis multisig, so that's the deployer-owner; owner-only calls need `addMultiSigWitness` (or a `@DeployConfig` signer). |
| [G122](go.md#g122) | Go tests (neotest) | `go.md` | neotest stamps each block 1 ms after the last, so `runtime.GetTime()` deadlines never pass; add a block with a later `Timestamp` (sign after changing it). |
| [G123](dapp-wallets.md#g123) | dApp / NEP-20 login | `dapp-wallets.md` | NEP-20 signatures only verify with the exact byte layout (LE ints, serialised script hash, VarString action + domain, SHA-256 + P-256); NeoLine < 5.9.7 used another layout, OneGate sends small nonces as numbers. |
| [G124](neox.md#g124) | Neo X / Anvil | `neox.md` | `anvil --port N &` on a busy port exits ("Address already in use") and the script carries on against the other node's chain; check the port is free and the process alive, or pick a free port. |
| [G125](neox.md#g125) | Neo X / x402 | `neox.md` | `@x402/*` 2.33 has no Neo X assets: client spendControls refuse xGAS (`rejected by spendControls`); add `allowedAssets`, give the server an explicit AssetAmount with `extra` name/version. xGAS on T4 is EIP-3009, domain "Extended GAS"/"1". |
| [G126](csharp.md#g126) | C# testing | `csharp.md` | `Neo.SmartContract.Testing` repeats `Runtime.GetRandom()` for identical calls (same block nonce + same tx hash); set `Engine.PersistingBlock.Nonce` per call. |
| [G127](n3-protocol.md#g127) | N3 fees / randomness | `n3-protocol.md` | If gas depends on `GetRandom`, the test run (other rolls) under-estimates the system fee and the tx FAULTs (`GAS limit exceeded`); make every roll cost the same and add a small extra system fee. |
| [G128](n3-nodes-rpc.md#g128) | Neo-Express time travel | `n3-nodes-rpc.md` | `neoxp fastfwd <n> -t d.hh:mm:ss` moves chain time; after it blocks are 1 ms apart, and default `getnep17transfers` (ends at wall clock) hides post-jump transfers; tests: `PersistingBlock.Advance`. |
| [G129](dapp-wallets.md#g129) | dApp / NEP-21 `abortOnFail` | `dapp-wallets.md` | `abortOnFail` on a `void` method FAULTs (`ASSERT` on Null); use it only on boolean-returning calls. |
| [G130](tokens.md#g130) | C# tokens / escrow | `tokens.md` | A devpack NEP-17 minting into its own address FAULTs (no `onNEP17Payment`); add one that accepts only its own mints. |
| [G131](n3-nodes-rpc.md#g131) | N3 RPC batches | `n3-nodes-rpc.md` | C# Neo 3.11.3 nodes reject JSON-RPC batches over 10 (`-32600 Batch size exceeds the maximum of 10`); split batches or learn the limit from the error. |
| [G132](oracles.md#g132) | Oracle node (NeoGo) | `oracles.md` | NeoGo oracle nodes answer a slow server with `Error` (0xff), not `Timeout`; treat both as retry, and keep own failure codes ≥ 256. |
| [G133](go.md#g133) | NeoGo CLI | `go.md` | `neo-go contract testinvokefunction` prints only a `Warning: FAULT …` line, no JSON, when the run FAULTs. |
| [G134](bridge.md#g134) | Bridge / Neo X ABI | `bridge.md` | Live T4 `withdrawNative` returns no data; with the source ABI (`returns uint256`) viem's simulation throws. Use no outputs and read the nonce from the event. |
| [G135](dapp-wallets.md#g135) | WalletConnect (N3 SDK) | `dapp-wallets.md` | CoZ SDK `connect()` opens neon.coz.io in a new tab, no QR/URI; use `createConnection()` and draw the URI as a QR code. |
| [G136](dapp-wallets.md#g136) | WalletConnect (N3 SDK) | `dapp-wallets.md` | With sign-client ≥ 2.21 the asked chain is optional and CoZ wallets approve their own: check the session chain and `getNetworkVersion`. |
| [G137](dapp-wallets.md#g137) | WalletConnect (N3 SDK) | `dapp-wallets.md` | CoZ wallets reject with `{ code: 1, "rejected by the user" }`, not 10006/5000; failed requests are `-32000`. |
| [G138](neox.md#g138) | Neo X / WalletConnect | `neox.md` | Bundling `@walletconnect/ethereum-provider` inlines Reown AppKit (2.0 MB); `showQrModal: false` + `--external:@reown/appkit/core` = 0.5 MB. |
| [G139](oracles.md#g139) | Oracle node (NeoGo) | `oracles.md` | Oracle URLs must be `https://` or `neofs:` (`http://` → `ProtocolNotSupported` 0x10); a local test server also needs `AllowPrivateHost: true`. |
| [G140](oracles.md#g140) | Oracle node (NeoGo) / macOS | `oracles.md` | On macOS neo-go (Go 1.27, go.mod 1.26) ignores `SSL_CERT_FILE` unless `GODEBUG=x509sslcertoverrideplatform=1`. |
| [G141](go.md#g141) | neo-go CLI | `go.md` | `util convert`'s "BE ScriptHash" (and "BE ScriptHash to Address") is the stored byte order (use the "LE" lines, or the address); `calc-hash` prints no `0x`. GAS sent to the wrong one is lost. |
| [G142](n3-nodes-rpc.md#g142) | N3 RPC / indexing | `n3-nodes-rpc.md` | NeoGo's app log of a FAULTed tx still lists its notifications (C# clears them): index HALT executions only. |
| [G143](n3-nodes-rpc.md#g143) | N3 RPC / indexing | `n3-nodes-rpc.md` | Public N3 nodes: no WebSocket (COZ 400, C# none), `getblocknotifications` NeoGo-only; GAS also moves in OnPersist/PostPersist (container = block hash). |
| [G144](neofs.md#g144) | NeoFS / N3 side | `neofs.md` | The N3 NeoFS contract's `listConfig` (ContainerFee 1e9, EpochDuration 240) isn't what NeoFS charges: read fees from the FS chain (`/v1/network-info`); N3 `WithdrawFee` = 1 GAS. |
| [G145](dapp-wallets.md#g145) | NNS (names in dApps) | `dapp-wallets.md` | NNS has no address record (address goes in TXT, check it); `resolve` FAULTs for an unregistered top-level/expired/upper-case name (a missing sub-name HALTs null); stop if the address changed since it was shown. |
| [G146](dapp-wallets.md#g146) | NNS records | `dapp-wallets.md` | An NNS A record must be a public IPv4 (127/10/192.168… FAULT); `invokefunction --force` sends a FAULTing tx anyway. |
| [G147](neofs.md#g147) | NeoFS fees | `neofs.md` | Container and withdrawal fees are charged once per alphabet node (7): a container costs 0.035 GAS, not 0.005; a withdrawal 7 GAS. |
| [G148](neofs.md#g148) | NeoFS withdraw | `neofs.md` | N3 `withdraw` takes whole GAS (min 1) and needs signer scope CalledByEntry + CustomContracts[GAS]. |
| [G149](n3-nodes-rpc.md#g149) | N3 RPC | `n3-nodes-rpc.md` | RPC `Hash160` args take only the `0x` hash; an `N…` address is refused by NeoGo and C# nodes (signers' `account` accepts both). |
| [G150](n3-protocol.md#g150) | NEO governance | `n3-protocol.md` | `registerCandidate` can't be test-run (price counts as gas > MaxGasInvoke); register by sending exactly the price in GAS to NEO with the key as data. |
| [G151](n3-protocol.md#g151) | NEO governance | `n3-protocol.md` | `vote` returns false with HALT (not a candidate, no witness, no NEO): check the result. |
| [G152](n3-nodes-rpc.md#g152) | NeoGo privnet | `n3-nodes-rpc.md` | NeoGo's 4-node docker privnet configs have `MaxTimePerBlock: 20s`: empty blocks every 20 s; delete it for tests. |
| [G153](meshline.md#g153) | Meshline | `meshline.md` | `@meshline/sdk` 0.1.0-alpha.8: `client.start()` always throws `RangeError` (delay > 60000 ms); pass a clock that splits long waits. |
| [G154](meshline.md#g154) | Meshline / wallets | `meshline.md` | Meshline signatures cover the raw bytes: NEP-21 `signMessage` + `isBase64Encoded` works; NeoLine's salted/without-salt/V2 envelopes are rejected. |
| [G155](meshline.md#g155) | Meshline | `meshline.md` | Meshline is MainNet-only (registry `0x5979…8b70`, no TestNet registry, no open-source relay); keep a separate MainNet context; messaging sends no transactions. |
| [G156](csharp.md#g156) | C# testing | `csharp.md` | Neo 3.11: `IIterator.Value(IReferenceCounter)` → `Value(out int)`; tests on the `Neo` package fail with CS1620. |
| [G157](meshline.md#g157) | Meshline / browser | `meshline.md` | The public Meshline relay sends no CORS headers: a page can't call it; forward relay HTTP through your own origin (allow-listed hosts). |
| [G158](csharp.md#g158) | C# / security analysis | `csharp.md` | `nccs --security-analysis` flags read-only natives (CryptoLib, Ledger) as reentrancy and misses an owner `Verify`; 3.11.3 tells correctly guarded callbacks to add CheckWitness (wrong, G74), fixed on `master-n3` (#2452, #2460 for oracle callbacks with other names, unreleased); read it as a second opinion. |
| [G159](csharp.md#g159) | C# / devpack security docs | `csharp.md` | The devpack 3.11.3 security docs have unsafe examples (static pause flag, `Sha256(value + nonce)`, tx-constant "secure" random; seconds added to millisecond `Runtime.Time`, still on `master-n3`), fixed on `master-n3` (#2453–#2457, #2461; unreleased); the token templates' owner `Verify` (by design) is dangerous in contracts holding others' funds. |
| [G160](n3-nodes-rpc.md#g160) | N3 RPC / NEP-11 | `n3-nodes-rpc.md` | NeoGo `getnep11balances` lists NFTs the contract says don't exist (`lastupdatedblock: 0`); read ownership from the contract (`balanceOf`/`ownerOf`/`tokensOf`). |
| [G161](neox.md#g161) | Neo X / Nethereum | `neox.md` | Nethereum's SimpleFeeSuggestion gives a 2 gwei tip on Neo X (minimum 20, G7); set `MaxPriorityFeePerGas`/`MaxFeePerGas` yourself. |
| [G162](game-engines.md#g162) | Godot / .NET | `game-engines.md` | Godot C# can't export to the web (use GDScript + JavaScriptBridge); Godot 4.7 makes net8.0 projects but Neo 3.11 is net10.0-only: net10.0 + RollForward. |
| [G163](game-engines.md#g163) | Godot / GDScript | `game-engines.md` | `JSON.parse_string` makes numbers floats and `stringify` writes `894710606.0`: strict servers refuse it; `int()` integer fields, keep big values as strings. |
| [G164](csharp.md#g164) | C# / NeoVM integers | `csharp.md` | A 33-byte ByteString → Integer FAULTs (max 32 bytes): don't append 0x00 to a hash to make it positive; `% n` then fix the sign. Block/tx-hash randomness is predictable: draws use `GetRandom` + commit-reveal. |
| [G165](java.md#g165) | Java SDK / upgrade | `java.md` | neow3j client code from 3.24 breaks on 3.25+: `send()` returns `TransactionSubmission` (`tx.track()`/`getApplicationLog()` gone), and `Hash160.toString()` adds `0x` (use `toUnprefixedString()`; string compares break silently). |
| [G166](meshline.md#g166) | Meshline / devices | `meshline.md` | An account holds at most 8 devices; each new store or browser profile is one; a full list blocks setup, and devices that signed contact grants can't be removed: test with your own throwaway accounts, keep the store/profile between runs. |
| [G167](neox.md#g167) | Neo X / onesig | `neox.md` | An onesig session wallet = keccak(signature): same wallet on every chain (T4 = MainNet), v 0/1 or high-s → a different wallet, and the signer isn't checked: name the network in `app` (before launch: renaming strands funds), `verifyMessage` first, determinism check before funding. |
| [G168](neox.md#g168) | Neo X / onesig install | `neox.md` | onesig is GitHub-only and built by its `prepare` script at install: with scripts off the package has no `dist/` and the import fails. |
| [G169](neox.md#g169) | Neo X / Launa x402 | `neox.md` | Launa's buyer helpers (SDK, `launa pay url`, MCP `launa_pay_url`) take no spend controls: they refuse xGAS on @x402 2.33 and pay any amount on 2.14: use @x402/fetch with allowedAssets + cap + payee policy. |
| [G170](neox.md#g170) | Neo X / Agentory CLI | `neox.md` | Agentory's wizard-generated key isn't saved for Neo X projects (only the address is printed); `--config` makes none: use your own key file (`PRIVATE_KEY_FILE`, chmod 600). |
| [G171](neox.md#g171) | Neo X / Agentory CLI | `neox.md` | Managed metadata upload signs the API's challenge text unchecked with the registration key: use a dedicated key and the exact Agentory origin. |
| [G172](n3-nodes-rpc.md#g172) | Neo-Express | `n3-nodes-rpc.md` | `neoxp contract run` sends a tx whose test-run FAULTs, prints "submitted" and exits 0; the FAULT is charged. Test with `--results` or check the app log. |
| [G173](neox.md#g173) | Neo X / Agentory CLI | `neox.md` | An Agentory A2A project's `services` holds `https://YOUR_PUBLIC_HOST/…` and `active: true`; preflight doesn't flag it and register publishes it: edit `src/agent-config.ts` first. |
| [G174](neox.md#g174) | Neo X / Agentory CLI | `neox.md` | Agentory's generated A2A server reads `parts[].type` (A2A v0.3 `kind` messages arrive empty) and sends every message to OpenAI: a starting point, not a working agent. |
| [G175](neox.md#g175) | Neo X / onesig | `neox.md` | onesig's `useSessionWallet` caches the private key in `localStorage` by default: pass `storage: null` or cache only the address. |
| [G176](neofs.md#g176) | NeoFS static sites | `neofs.md` | No `Content-Type` attribute → the gateway guesses `text/plain` and sends `nosniff`, so browsers refuse the CSS/JS. Set it per file. |
| [G177](neofs.md#g177) | NeoFS static sites / security | `neofs.md` | All sites on a gateway share one origin: storage, and wallet approvals (NeoLine per hostname, MetaMask per origin, WalletConnect sessions) cover every container's pages. dApps with a wallet: own domain. Approvals span networks, so a TestNet demo there needs an account with no funds anywhere. Safety records in storage can be deleted or forged: re-check on chain. |
| [G178](neofs.md#g178) | NeoFS static sites / updates | `neofs.md` | A re-upload is a second object; the gateway serves the newest `Timestamp` (seconds, uploader's clock). Delete old objects after a deploy. |
| [G179](neofs.md#g179) | NeoFS static sites / gateway | `neofs.md` | No index page, JSON 404, no caching headers, no framing; container NNS names and CNAMEs don't work. Use a reverse proxy for a real domain. |
| [G180](neofs.md#g180) | NeoFS static sites / deploys | `neofs.md` | A deploy cleanup by deploy id alone deletes other sites in the container: tag objects with the site (`neofs_site_deploy.sh --site`), delete only that site's, refuse paths another site owns; never deploy a partial build. |
| [G181](n3-nodes-rpc.md#g181) | N3 RPC / public TestNet nodes | `n3-nodes-rpc.md` | Public TestNet RPCs (NSPCC) refuse connections for minutes, mid-session too: list several HTTPS + CORS nodes and fail over on every read; after paying, an unreachable node means "unknown", never pay again; a page asks the chain (stored tx, mempools, recent sends merged over nodes) before any resend, storage is a hint. |
| [G182](dapp-wallets.md#g182) | N3 dApp / fees | `dapp-wallets.md` | A NEP-21 page can't `calculatenetworkfee` its own tx (no verification script): price it with a stand-in single-sig signer; netfee = FeePerByte × (script + 158) + 2,331 TestNet / 32,784 MainNet pre-Huyao. |
| [G183](go.md#g183) | neo-go CLI / multi-call | `go.md` | The neo-go CLI sends one call per tx (transfer + call = two, not atomic): build the tx with `n3_multicall.py` and sign it with `neo-go wallet sign --in ctx.json`. |
| [G184](neox.md#g184) | Foundry / forge create | `neox.md` | `--constructor-args` swallows every flag after it; with a matching count it deploys wrong arguments silently (`b = "--json"`). Put it last. |
| [G185](n3-nodes-rpc.md#g185) | N3 RPC / NEP-17 | `n3-nodes-rpc.md` | NeoGo `getnep17balances` lists fake tokens named "GAS" (100,000,000 each, `lastupdatedblock: 0`) for every MainNet address; identify tokens by hash and read `balanceOf`. |
| [G186](n3-nodes-rpc.md#g186) | N3 RPC / iterators | `n3-nodes-rpc.md` | Most public NeoGo nodes (COZ testnet2, mainnet2, NSPCC; testnet1 switches) have sessions off and inline only 100 iterator items (`truncated`); a one-Array in-VM unwrap FAULTs at 2,048 stack items: read in windows (`iterate.py`). |
| [G187](tokens.md#g187) | N3 tokens / NEP conformance | `tokens.md` | Compilers check NEP manifests only for declared standards and never behaviour: a NEP-17 `transfer` that throws instead of returning false compiles. Declare the standard, run `review_n3.py` and `probes/nep17-conform/nep17_probe.py`. |
| [G188](neofs.md#g188) | NeoFS S3 gateway / old versions | `neofs.md` | `neofs-s3-gw` before v0.49.0 stored SSE uploads unencrypted and saved `Deny` policies that denied nothing; upgrading fixes new requests only: re-encrypt client-side and re-upload, treat those secrets as leaked (rotate), re-apply and test policies, check the container eACL still has its G108 deny records. Release notes, not run. |
| [G189](tokens.md#g189) | N3 tokens / payouts | `tokens.md` | A receiver's `onNEP17Payment` that throws, asserts, aborts or burns GAS FAULTs a whole batch payout; for GAS/NEO even try/catch can't catch it. Pay by withdrawal (pull); rule `N3-BATCH-PAYOUT`. Off-chain: one transaction per recipient (except known key accounts), not one `multitransfer`. |
| [G190](n3-nodes-rpc.md#g190) | Neo-Express / arguments | `n3-nodes-rpc.md` | In `neoxp` invoke files, `contract run` arguments and `contract deploy --data` a plain `"0x…"` is a byte array in written order (the byte-reversed account); use `"#0x…"`, `"#Name"` or `"@wallet"`. In 3.11.3 a `contract run` `0x` argument of ≤ 8 bytes arrives as an integer (reversed) and a typed odd-length `ByteArray` as base64. NeoGo `contract deploy` data: `0x…` is text, `bytes:` reversed; use the address or `hash160:<hex>`. Read deploy data back with a getter. |
| [G191](n3-nodes-rpc.md#g191) | Neo-WorkNet / NeoDebug | `n3-nodes-rpc.md` | NuGet has only WorkNet 3.10.1 (a TestNet branch runs pre-Huyao rules and gas); no WorkNet version can mint a block on a branch past Huyao (`NativePostPersist failed`); `create` fails with the default `--gas`; `Neo.Debug` isn't on NuGet. Test against the live network with `invokefunction`, build NeoDebug from source. |
| [G192](neox.md#g192) | Neo X / emptying an account | `neox.md` | An EIP-1559 send of `balance − gas × maxFeePerGas` leaves `gas × (cap − price paid)` behind (0.00042 GAS on T4), too little to send; empty an account with a legacy-type tx at an exact `gasPrice`. Rule `EVM-SWEEP-DUST`. |
| [G193](n3-protocol.md#g193) | N3 block time / deadlines | `n3-protocol.md` | `Runtime.Time` is the primary's clock: > parent by ≥ 1 ms, can lag real time by the gap since the parent and run up to 8 block times (24 s) ahead; off-chain actors reveal/settle only after a block stamped ≥ the deadline. |
| [G194](rust.md#g194) | Rust / NeoRust SDK | `rust.md` | `neo3` 7.1.1 needs Rust ≥ 1.100; `Neo::testnet()` uses only COZ `testnet1`, no failover; reads cached by default (balance 10 s, block count 5 s); `NEOCONFIG` defaults 15,000 ms. |
| [G195](n3-nodes-rpc.md#g195) | N3 RPC / error codes | `n3-nodes-rpc.md` | Unknown hash in `getapplicationlog`: C# 3.11.3 says `-32602`, NeoGo `-105`; only those two mean "not yet"; any other error → second node or "outcome unknown, don't re-send". |
| [G196](tokens.md#g196) | NFTs in explorers | `tokens.md` | Dora's NFT tab asks GhostMarket's API (TestNet API gone: 404; MainNet 502 on 2026-12-16), so TestNet NFTs never show; Blockscout shows a Neo X NFT's picture on `/token/<c>/instance/<id>`, not the address page. List NFTs in your page (`tokensOf` in the VM + `properties`). |
