# Recipe: a Godot game with N3 and Neo X (wallet login, owned items, paid actions)

**Status:** ✅ Verified (macOS arm64), unattended: the local part 2026-12-28, the live part 2026-12-09.
- **Local:** `scripts/verify_godot_game.sh` passes, web build included. That covers RPC failover, the fee preview and the "outcome unknown" case.
- **Live:** `scripts/verify_godot_game_live.sh t4` and `… n3` pass.

Tools: Godot 4.7.2 (.NET build for desktop, standard build + Web export templates for the browser), .NET SDK 11.0.100 / runtime 11.0.0, Neo.Network.RPC.RpcClient 3.11.3, Nethereum.Web3 7.1.0, devpack/nccs 3.11.6, Foundry 1.11.0 (solc 0.8.38, OpenZeppelin 5.7.0; the live run used 1.10.1), neo-go 0.125.0 (live run 0.124.0), Node 24 + Playwright 1.65.2 + neon-dappkit 1.0.0.

**Costs:**
- **Local:** nothing.
- **T4:** ≈ 0.055 GAS to deploy the contract (skip it with `T4_ITEMS=<address>`), ≈ 0.005 GAS per grant for the server, and 0.003–0.004 GAS for the player (0.001 price + fees).
- **N3 TestNet** (no own contract): 0.0029 GAS per run for the player (0.001 paid to the server), 0.0012 GAS of fees for the server's reward transfer.
- **N3 contract deploy:** 10.00095 GAS, measured with a free dry run and not spent.

**Template:** `templates/godot-neo-game`. **Background:** `knowledge/concepts/game-engines.md`; gotchas G160–G163, G181, G182, G7, G30, G42, G106, G123.

## 1. Install
- **Godot 4.7.2:** the .NET build `Godot_v4.7.2-stable_mono_macos.universal.zip` and the standard build `Godot_v4.7.2-stable_macos.universal.zip`, both from `github.com/godotengine/godot/releases/tag/4.7.2-stable`. Then run `xattr -dr com.apple.quarantine` on both apps.
- **Web export templates:** only for the browser build. The `.tpz` is 1.28 GB; keep only the web part, about 90 MB:
  ```sh
  curl -LO https://github.com/godotengine/godot/releases/download/4.7.2-stable/Godot_v4.7.2-stable_export_templates.tpz
  D="$HOME/Library/Application Support/Godot/export_templates/4.7.2.stable"; mkdir -p "$D"
  unzip -o -j Godot_v4.7.2-stable_export_templates.tpz "templates/web*" "templates/version.txt" -d "$D"
  ```
- **The rest:** the .NET 11 SDK (the C# contract needs it, G24), neo-go, Foundry, Node 22 or newer.

## 2. The .NET project (G162)
Godot 4.7 creates net8.0 projects, but Neo 3.11's client is net10.0 only. In the game's `.csproj` (`Sdk="Godot.NET.Sdk/4.7.2"`):
```xml
<TargetFramework>net10.0</TargetFramework>
<RollForward>Major</RollForward>
<EnableDynamicLoading>true</EnableDynamicLoading>
<PackageReference Include="Neo.Network.RPC.RpcClient" Version="3.11.3" />
<PackageReference Include="Nethereum.Web3" Version="7.1.0" />
```
Add `using Neo.Extensions;` for `EmitDynamicCall`, `ToHexString` and `ToArray`. Run `dotnet build`, then `godot --headless --path . --import` once. It printed `runtime 11.0.0` in-engine.

## 3. Run everything locally
```sh
GODOT=/path/Godot_mono.app/Contents/MacOS/Godot GODOT_STD=/path/Godot.app/Contents/MacOS/Godot scripts/verify_godot_game.sh
```
1. **Build:** the N3 contract, `forge test`, the server self-test (NeoLine's NEP-20 vector and SIWE), and the Godot project.
2. **Local chains:** a NeoGo privnet on 30433 and Anvil on 18545 (override with `N3_PORT`, `P2P_PORT`, `EVM_PORT`, `SRV_PORT`; the script refuses busy ports). Funds the accounts and deploys both `GameItems`.
3. **Game server and desktop game:** starts the server on 18080 and runs the Godot headless test per chain. N3 checks 11, Neo X 9:
   - a tampered or reused login is refused, then login succeeds;
   - items read as locked;
   - the player pays and the server grants;
   - the same order or payment can't be used again;
   - the item reads as unlocked, one more than before;
   - someone else stays locked.

   The N3 `rpc` list in `server.json` starts with a node that refuses connections (port `DEAD_PORT`, default 9), so the server, the desktop game and the page must fail over to the next node (G181).
4. **Web build:** exports the GDScript web build and runs it in headless Chromium with stand-in NEP-21 and EIP-1193 wallets. The N3 stand-in signs with NeoGo's public `wallet3.json`; the Neo X stand-in forwards to Anvil's dev account 2. The checks:
   - the 5 in-game checks;
   - one NEP-20 or `personal_sign` request;
   - N3: the payment uses `abortOnFail` and `CalledByEntry`, and "Fee about X GAS" was on screen before the wallet opened, equal to the sent transaction's system and network fee (G182);
   - Neo X: tip ≥ 20 and cap ≥ 40 gwei.

   A second pass per chain (`E2E_MODE=unknown`) has the stand-in wallet hand back a transaction id that no node ever sees. The page must say "Outcome unknown: don't pay again", and the next press of the button must re-check that transaction without asking the wallet again.
5. **Review:** `scripts/review.py` reports 0 high/medium findings. Two info notes are expected, owner powers and `Update`.

## 4. Live networks
`WORK=<folder of a passed local run> scripts/verify_godot_game_live.sh t4`:
- `chain-id` is checked first.
- Deploys `GameItems` with the `t4-account` keystore (`forge create … --priority-gas-price 20gwei --gas-price 40gwei`, G66). The server signs `grant` through `cast --account t4-account --password-file …`.
- The player is `t4-account-2` through the game's `CastWallet` stand-in.
- The server sends `grant` with tip 20 gwei and cap max(40 gwei, 2 × base fee + tip). If `cast` fails without a transaction id, the order stays open and `/fulfil` can be sent again: the contract refuses a second grant for the same order.
- Run 2026-12-09: contract `0xDfa220d337254A4BDa8a14AF108b1a3657B06a2f`, all checks pass, pay `0x8c8f058f…daba`, grant `0x5c054b12…c801`.

`… n3`, on N3 TestNet with no deploy (10 GAS, over the run budget). `N3_RPC` takes comma-separated nodes (default: NSPCC, `n3seed1.ngd.network:20332`, `testnet1.neo.coz.io`). Every node that answers must report TestNet's magic. The script's own reads, the server and the game fail over between them:
1. **Free dry-run deploy** of `GameItems` (`dryrun_deploy.py`, which needs `calc-hash --in`, not `-i`, G112): `getPrice` HALT, unpaid `grant` FAULTs `order not paid`.
2. **Account mode:**
   - The player is NeoGo's **public** test account `Nhfg3…` (SKILL.md rule: TestNet, small amounts, may vanish). It pays 0.001 GAS to the server account `n3-account` through the in-engine Neo `TransactionManager`.
   - The server checks the GAS `Transfer` event (payer, payee, amount, tx used once).
   - It test-runs `DEMO.transfer` (DemoToken `0xd0f396d094bd56733ac27591fed9ce48410e8a6d`), sends it with `neo-go contract invokefunction … --wallet-config`, and requires stack `true` plus the `Transfer` event (G30).
3. **Unlock rule:** reads NNS (NEP-11). The player holds no name, so it reads locked; `n3-account` holds `neodevkb.neo`, so it reads unlocked. The first run used a collection the NeoGo tracker lists for `Nhfg3…`, but the contract says those tokens don't exist (G160). Read ownership from the contract.
4. **Fee before the wallet:** the game showed "Fee about 0.00192083 GAS (system 0.00184432 + network 0.00007651)", equal to the sent transaction's fees (G182).
5. **Run 2026-12-09:** all checks pass, pay `0xcf944db1…d6c8`, reward `0x84f6c15d…556a`.

## 5. Make it yours
- **Item and price:** `kind` in `server.json`, `SetPrice`/`setPrice` on chain. The server reads the price from its config, so keep the two in step, or read the contract's `getPrice`/`price` at start.
- **Unlock rules:** `unlockCollection`/`unlockKind` (N3) or `kind` (Neo X). Any NEP-11 or ERC-721 works for `balanceOf`. Kinds need `tokensOf` + `properties` (N3) or a contract that exposes them.
- **Real wallets:**
  - Web: NeoLine and MetaMask through `neo_bridge.js`. The page must be served from the challenge's `domain` (NeoLine compares it to the hostname).
  - Desktop: WalletConnect (Reown.Sign for Neo X; Neon Wallet via the `neo3` namespace for N3). Not run here: it needs your WalletConnect project ID.
- **Production server:** keep orders, sessions and used txids in a database; use a multisig owner; show players the owner powers.

## 6. Problems seen
- **A public TestNet node drops out:** NSPCC refuses connections for minutes at a time (G181). Give `rpc` a list; the server, the game and the page fail over on every read. A payment whose log doesn't show up in time is **unknown**, not failed: the page says "don't pay again" and re-checks the same transaction.
- **Godot web `--import` can abort** at exit ("Parameter \"singleton\" is null"). The script ignores its exit code; the export and the page test fail if the import really didn't work.
- **POKIS on TestNet:** `getnep11balances` listed tokens the contract doesn't have (G160).
- **Nethereum fees:** the default suggestion was tip 2 gwei on T4, which Neo X refuses (G161). Set the fees yourself.
- **Web login refused:** GDScript JSON turned `network` into `894710606.0`, and the server refused the login (G163).
- **`calc-hash -i`:** fails in neo-go; use `--in` (G112).
- **`neo-go wallet nep17 transfer --token 0x<hash>`:** failed with `NEP-17 token was not found` for a token the wallet holds. Use `contract invokefunction <hash without 0x> transfer … nil -- <acct>:CalledByEntry` (as `recipes/n3-testnet-deploy.md`) and check the result yourself.
- **`godot --import` aborted at exit once** (`Parameter "singleton" is null`). Ignore its exit code.
- **A killed `dotnet run` left the server listening:** start the built DLL with `exec dotnet …dll` so `kill` stops it.
