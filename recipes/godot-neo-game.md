# Recipe: a Godot game with N3 and Neo X (wallet login, owned items, paid actions)

**Status:** ✅ Tested 2026-12-08 (macOS arm64), unattended.
- **Local:** `scripts/verify_godot_game.sh` passes, web build included.
- **Live:** `scripts/verify_godot_game_live.sh t4` and `… n3` pass (an earlier N3 run failed on G160 plus a flag).

Tools: Godot 4.7.2 (.NET build for desktop, standard build + Web export templates for the browser), .NET SDK 11.0.100 / runtime 11.0.0, Neo.Network.RPC.RpcClient 3.11.3, Nethereum.Web3 7.1.0, devpack/nccs 3.11.3, Foundry 1.10.1 (solc 0.8.38, OpenZeppelin 5.7.0), neo-go 0.124.0, Node 24 + Playwright 1.65.2 + neon-dappkit 1.0.0.

**Costs:**
- **Local:** nothing.
- **T4:** 0.064 GAS for the server (deploy 1 contract + 1 grant) and 0.0029 GAS for the player (0.001 price + fees).
- **N3 TestNet** (no own contract): 0.0029 GAS per run for the player (0.001 paid to the server), 0.0012 GAS of fees for the server's reward transfer.
- **N3 contract deploy:** 10.00095 GAS, measured with a free dry run and not spent.

**Template:** `templates/godot-neo-game`. **Background:** `knowledge/concepts/game-engines.md`; gotchas G160–G163, G7, G30, G42, G106, G123.

## 1. Install
- **Godot 4.7.2:** the .NET build `Godot_v4.7.2-stable_mono_macos.universal.zip` and the standard build `Godot_v4.7.2-stable_macos.universal.zip`, both from `github.com/godotengine/godot/releases/tag/4.7.2-stable`. Then run `xattr -dr com.apple.quarantine` on both apps.
- **Web export templates:** only for the browser build. The `.tpz` is 1.28 GB; keep only the web part, about 90 MB:
  ```sh
  curl -LO https://github.com/godotengine/godot/releases/download/4.7.2-stable/Godot_v4.7.2-stable_export_templates.tpz
  D="$HOME/Library/Application Support/Godot/export_templates/4.7.2.stable"; mkdir -p "$D"
  unzip -o -j Godot_v4.7.2-stable_export_templates.tpz "templates/web*" "templates/version.txt" -d "$D"
  ```
- **The rest:** .NET SDK 10 or newer, neo-go, Foundry, Node 22 or newer.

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
4. **Web build:** exports the GDScript web build and runs it in headless Chromium with stand-in NEP-21 and EIP-1193 wallets. The N3 stand-in signs with NeoGo's public `wallet3.json`; the Neo X stand-in forwards to Anvil's dev account 2. The checks: the 5 in-game checks, one NEP-20 or `personal_sign` request, the payment with `abortOnFail` and `CalledByEntry` (N3), and tip ≥ 20 / cap ≥ 40 gwei (Neo X).
5. **Review:** `scripts/review.py` reports 0 high/medium findings. Two info notes are expected, owner powers and `Update`.

## 4. Live networks
`WORK=<folder of a passed local run> scripts/verify_godot_game_live.sh t4`:
- `chain-id` is checked first.
- Deploys `GameItems` with the `t4-account` keystore (`forge create … --priority-gas-price 20gwei --gas-price 40gwei`, G66). The server signs `grant` through `cast --account t4-account --password-file …`.
- The player is `t4-account-2` through the game's `CastWallet` stand-in.
- Run 2026-12-08: contract `0x283fBddaADB6d01D631794C976528872634a5ce0`, all checks pass, pay `0x7aa1cb43…d6f8`, grant `0x2d86f3f1…b6d3`.

`… n3`, on N3 TestNet with no deploy (10 GAS, over the run budget):
1. **Free dry-run deploy** of `GameItems` (`dryrun_deploy.py`, which needs `calc-hash --in`, not `-i`, G112): `getPrice` HALT, unpaid `grant` FAULTs `order not paid`.
2. **Account mode:**
   - The player is NeoGo's **public** test account `Nhfg3…` (SKILL.md rule: TestNet, small amounts, may vanish). It pays 0.001 GAS to the server account `n3-account` through the in-engine Neo `TransactionManager`.
   - The server checks the GAS `Transfer` event (payer, payee, amount, tx used once).
   - It test-runs `DEMO.transfer`, sends it with `neo-go contract invokefunction … --wallet-config`, and requires stack `true` plus the `Transfer` event (G30).
3. **Unlock rule:** reads NNS (NEP-11). The player holds no name, so it reads locked; `n3-account` holds `neodevkb.neo`, so it reads unlocked. The first run used a collection the NeoGo tracker lists for `Nhfg3…`, but the contract says those tokens don't exist (G160). Read ownership from the contract.
4. **Run 2026-12-08:** all checks pass, pay `0x8249093d…e6b9`, reward `0xbe0f0da0…2569`.

## 5. Make it yours
- **Item and price:** `kind` in `server.json`, `SetPrice`/`setPrice` on chain. The server reads the price from its config, so keep the two in step, or read the contract's `getPrice`/`price` at start.
- **Unlock rules:** `unlockCollection`/`unlockKind` (N3) or `kind` (Neo X). Any NEP-11 or ERC-721 works for `balanceOf`. Kinds need `tokensOf` + `properties` (N3) or a contract that exposes them.
- **Real wallets:**
  - Web: NeoLine and MetaMask through `neo_bridge.js`. The page must be served from the challenge's `domain` (NeoLine compares it to the hostname).
  - Desktop: WalletConnect (Reown.Sign for Neo X; Neon Wallet via the `neo3` namespace for N3). Not run here: it needs your WalletConnect project ID.
- **Production server:** keep orders, sessions and used txids in a database; use a multisig owner; show players the owner powers.

## 6. Problems seen
- **POKIS on TestNet:** `getnep11balances` listed tokens the contract doesn't have (G160).
- **Nethereum fees:** the default suggestion was tip 2 gwei on T4, which Neo X refuses (G161). Set the fees yourself.
- **Web login refused:** GDScript JSON turned `network` into `894710606.0`, and the server refused the login (G163).
- **`calc-hash -i`:** fails in neo-go 0.124.0; use `--in` (G112).
- **`neo-go wallet nep17 transfer --token 0x<hash>`:** failed with `NEP-17 token was not found` for a token the wallet holds. Use `contract invokefunction <hash without 0x> transfer … nil -- <acct>:CalledByEntry` (as `recipes/n3-testnet-deploy.md`) and check the result yourself.
- **`godot --import` aborted at exit once** (`Parameter "singleton" is null`). Ignore its exit code.
- **A killed `dotnet run` left the server listening:** start the built DLL with `exec dotnet …dll` so `kill` stops it.
