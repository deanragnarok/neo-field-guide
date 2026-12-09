# Game engines and Neo (Godot first; Unity parked)

**Sources:** GitHub API, the NuGet API, the Godot Asset Library, Godot source and docs (survey 2026-12-08).
**Checked:** 2026-12-08. **Run-verified:** the Godot patterns in `templates/godot-neo-game` and `recipes/godot-neo-game.md`.
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/game-engines.md`](../gotchas/game-engines.md); G160 (NeoGo NEP-11 balances) and G161 (Nethereum tip on Neo X) also apply.

## 1. What exists (survey, 2026-12-08)
**No maintained Neo N3 integration exists for Godot or Unity.** Every Neo game-engine SDK found is from the Neo 2 (Legacy) era, so don't use them (SKILL.md: no Neo Legacy material):
| Project | Last activity | Chain | Notes |
|---|---|---|---|
| CityOfZion/neo-lux (+ Relfos/neo-lux, NuGet `NeoLux` 0.8.4) | 2020-05 / 2018-02 / 2019-03 | Neo 2 | Had a "Unity Support" section; uses Neon DB (Neo 2) |
| FunJumping/NeoGameSDK_Unity (+ _Cocos, _TS, _Android) | 2018-08 | Neo 2 (BlaCat) | Predates N3 |
| neo-ngd/NEO.Game-Developer-Guide | 2019-11 | Neo 2 | A guide, not an SDK |
| Godot: none | | | Searched GitHub repos and code ("neo3"/"NEOLineN3"/`Neo.Network.RPC` + godot), the Asset Library ("neo", "web3", "wallet", "blockchain"), and the orgs neo-project, CityOfZion, nspcc-dev, AxLabs, neo-ngd, NeoResearch, neow3j, bane-labs. CoZ `NeoX-RPS-Game` (2026-06) is a TypeScript web dApp. |

**EVM side, usable for Neo X:**
| Library | Version / date | Maintained | Neo X notes |
|---|---|---|---|
| Nethereum.Web3 | 7.1.0, 2026-11-10 | yes | netstandard2.0 to net10.0. Works inside Godot. **Set the fees yourself:** its default suggestion is a 2 gwei tip (G161). |
| Reown.Sign / Reown.Sign.Nethereum (WalletConnect, .NET) | 1.7.1, 2026-09-03 | yes | netstandard2.1 to net10.0, same repo as Reown AppKit Unity. CAIP-2 `eip155:47763` / `eip155:12227332`. No Godot UI. **Not run here** (needs a project ID). |
| WalletConnectSharp (`WalletConnect.Sign`) | 2.4.3, 2024-09 | no (archived) | Replaced by Reown |
| thirdweb .NET | 3.1.2, 2026-01 | unclear | README says "tested in Godot .NET" |
| Godot-specific web3 plugins (GodotEthersV3/Web, godot-web3, GodotEthereum, Godot-WalletConnectV2-CSharp, Asset Library 3396/3098) | 2022 – 2026-03 | no (archived or stale) | |

**N3 from .NET:** the official `Neo.Network.RPC.RpcClient` 3.11.3 (2026-11-30) pulls in the `Neo` core package. That brings Akka, BouncyCastle, LZ4 and Serilog, but no RocksDB or other native storage. Both packages are **net10.0 only**. The last net8.0 build was 3.7.5 (2024-06), which predates current hardforks. Nothing lighter is maintained.

**Godot itself:** 4.7.2 is the stable release (2026-08-18) and 4.8-rc2 came out 2026-12-04. 4.7 creates net8.0 projects; 4.8 requires net10.0. **A C# project can't be exported to the web** in any release: PR #106125 is still open (G162).

## 2. Architecture that works
```
            reads (no wallet): balanceOf / tokensOf / properties     ┌──────────┐
  Game ──────────────────────────────────────────────────────────▶ │  chain   │
   │  login: sign challenge (wallet)          pay: wallet signs     │ GameItems│
   │  ─────────────▶ Game server ◀── checks payment event ───────── │ contract │
   │                    │  Grant(orderId, kind) as owner ─────────▶ │          │
   └── desktop: C# + Neo RpcClient / Nethereum + WalletConnect      └──────────┘
       web:     GDScript + JavaScriptBridge → NeoLine (NEP-21) / MetaMask (EIP-1193)
```
- **The game never holds a player's key.**
  - Desktop and mobile builds connect a wallet app over WalletConnect.
  - Web builds call the browser wallet through `JavaScriptBridge`.
  - Headless tests use stand-ins, kept out of release builds: on N3 a throwaway TestNet wallet signing through neo-go (`scripts/n3_multicall.py` + `neo-go wallet sign`) or NeoGo's public test account for cheap runs (SKILL.md, *Headless page tests*); on Neo X Anvil's dev keys or a `cast` keystore. Never a key in test or game code.
- **Login:**
  - **N3:** NEP-20. The server issues `{action, grant_type, allowed_algorithms, domain, networks, nonce, timestamp}`; NeoLine's `authenticate()` (≥ 5.9.7) signs the bytes in `n3-dapp-wallets.md`. The C# server verifies with `Neo.Cryptography.Crypto.VerifySignature`, and NeoLine's published test vector passes (`server --selftest`). NeoLine checks `domain` against the page's hostname, so a web build must be served from the domain in the challenge. A desktop build uses the NEP-33 `neoauth://` flow or WalletConnect `signMessage` instead.
  - **Neo X:** an EIP-4361 message and `personal_sign`. The server keeps the exact text it issued and checks the recovered address (`Nethereum.Signer.EthereumMessageSigner`).
  - On both chains the challenge is single use and expires after 5 minutes.
- **Owned items:** read them from the contract, never from an indexer's balance list (G160). Desktop reads use Neo's RpcClient (`invokefunction`, and one `invokescript` that reads `tokensOf` inside the VM, because most public nodes have RPC sessions off, G186) or Nethereum's query handlers. Web reads use `HTTPRequest` to the RPC (N3 node CORS: G106; public Neo X RPCs send `*`).
- **Paid actions:** the player pays the contract with an **order id from the server**. The contract stores who paid for that order and refuses a wrong price, a non-GAS token and a reused order. The server checks the `OrderPaid` event in the tx (HALT / status 1), test-runs the grant, sends it, and requires `ItemGranted`. Replays are refused three ways: the server's order state, the server's used-txid set, and the contract's one-`Grant`-per-order rule.
- **Before paying, check:**
  - The network: N3 `getversion` magic; Neo X `eth_chainId`, with an offer to switch or add the chain.
  - That the payee is a contract (`getcontractstate` / `eth_getCode`); in a script, `python3 scripts/n3_contract.py address <rpc> <contract>` (refuses a byte-reversed hash, G71, G141).
  - After paying: the contract's own event (`OrderPaid`) in the app log or receipt, as the server does; for a script, `n3_contract.py check-event`. No log or receipt yet means the outcome is unknown: don't pay again (G181).
  - A free test run: N3 `invokescript`; Neo X `eth_call` with `value`.
  - On N3: `abortOnFail` (or `ASSERT` after the call) and `CalledByEntry`.
  - On Neo X: tip ≥ 20 gwei and cap ≥ 40 gwei (G7, G161).

## 3. Godot specifics
- **.NET:** `TargetFramework net10.0` plus `RollForward Major` in a 4.7 project (G162). `Neo` 3.11 helper extensions live in `Neo.Extensions` (`EmitDynamicCall`, `ToHexString`, `ISerializable.ToArray`), so add `using Neo.Extensions;`. Exclude test code from export builds with `<Compile Remove="test/**" Condition="'$(Configuration)' == 'ExportRelease'" />`.
- **Headless:** `godot --headless --path game -- --test cfg.json`. `OS.GetCmdlineUserArgs()` returns what comes after `--`. Quit with `GetTree().Quit(code)` and the process exit code is the test result. `--import` once after a fresh checkout; it aborted at exit once in four runs (`Parameter "singleton" is null`), so ignore its exit code.
- **Web build (GDScript):** `JavaScriptBridge.get_interface("neoGameBridge")` and `JavaScriptBridge.create_callback(...)` (keep a reference until it fires) work with `await` on a signal. Godot's JSON makes every number a float (G163). Use `variant/thread_support=false` for a plain static host. The build is 38 MB, mostly wasm. Headless Chromium needs `--use-angle=swiftshader --enable-unsafe-swiftshader` for WebGL 2.
- **What wasn't done:** WalletConnect from a desktop build (needs a project ID), Godot 4.8, mobile exports, and Unity (not covered yet).
