# Template: Godot game with Neo N3 and Neo X (wallet login, owned items, paid actions)

A small Godot 4.7 game ("Neo Item Shop") with the three patterns most games need, on **both chains**:

1. **Wallet login by signed message.** The game server issues a challenge and the player's wallet signs it. N3 uses NEP-20 (what NeoLine's `authenticate` signs); Neo X uses a Sign-In with Ethereum message (`personal_sign`). The server checks the signature. Login costs nothing and sends no transaction.
2. **Owned items unlock things in the game.** The game reads NEP-11 / ERC-721 ownership straight from the chain, with no wallet: `balanceOf`, `tokensOf` + `properties` on N3, and `balanceOf` / `ownerOf` / `kindOf` on Neo X.
3. **Paid actions go through a game server**. The player signs only to pay: GAS to the `GameItems` contract, carrying an order id. The server checks the payment on chain and then calls `Grant` as the contract owner. The item is minted to whoever paid for that order; the contract stores the payer, so the server can't redirect it.

| Folder | What |
|---|---|
| `contracts/n3/GameItems` | C# NEP-11 (devpack 3.11.3): `onNEP17Payment` takes GAS only, at exactly the price, with an order id of 16–32 bytes, then emits `OrderPaid`. Owner-only `Grant` works once per order and emits `ItemGranted`. Also `SetPrice` (capped) and `Withdraw` (with `Assert`). There is no `Verify`, and the only permission is GAS `transfer`, plus `onNEP11Payment` for receivers. |
| `contracts/neox` | Solidity ERC-721 (OpenZeppelin 5.7.0, Foundry): `pay(bytes32)` payable, then `OrderPaid`; owner `grant(orderId, kind)`, then `ItemGranted`, with `_mint` (no callback). Also `setPrice` and `withdraw`; 5 forge tests. |
| `shared` | C# NEP-20 sign-data, sign and verify, plus the SIWE message and check, used by both the game and the server. |
| `server` | C# game server (`HttpListener`): `/config`, `/n3/challenge`, `/n3/login`, `/neox/challenge`, `/neox/login`, `/order`, `/fulfil`, and `--selftest`, which runs NeoLine's NEP-20 test vector and SIWE. It signs only through `neo-go --wallet-config` and `cast --account/--password-file`, so it never holds a key. |
| `game` | Godot 4.7 **.NET** project for desktop: `GameFlow.cs` holds the three patterns, `N3Chain.cs` uses Neo's `RpcClient` 3.11.3, and `NeoXChain.cs` uses Nethereum 7.1.0. `test/` holds the stand-in wallets and the headless test; it is left out of `ExportRelease` builds. |
| `web` | Godot 4.7 **GDScript** project for the browser (C# can't web-export, G162). `main.gd` has the same flow. `neo_bridge.js` connects to NeoLine (NEP-21: `authenticate`, `invoke` with `abortOnFail` and `CalledByEntry`) and to MetaMask (EIP-1193: chain check, switch or add, `personal_sign`, `eth_sendTransaction` with Neo X fees). `test/e2e.mjs` runs the exported build in headless Chromium with stand-in wallets. |

## Run it
`scripts/verify_godot_game.sh` does everything below on local chains (NeoGo privnet + Anvil, own ports). `scripts/verify_godot_game_live.sh t4|n3` runs it on T4 and on N3 TestNet. Steps by hand:
```
GODOT=/path/to/Godot_mono.app/Contents/MacOS/Godot
cd contracts/n3 && dotnet build GameItems
cd ../neox && git init && forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.7.0 && forge test
cd ../.. && dotnet run --project server -- --selftest
dotnet run --project server -- server.json
cd game && dotnet build && $GODOT --headless --path . --import
$GODOT --path .
```
Deploy both contracts first, with the server's account as owner, and write `server.json`. `scripts/verify_godot_game.sh` writes one you can copy. In it, `n3.mode` is `"contract"` (your own `GameItems`) or `"account"`: players pay GAS to the server's account, and the server rewards them with a token transfer. Use `"account"` when you don't want to spend 10 GAS deploying on TestNet.

The fourth command runs the server's self-test; the fifth starts the server. The last line opens the desktop build, which shows the shop screen.

Headless test: `$GODOT --headless --path game -- --test test.json`, where `test.json` contains `{"server":"http://127.0.0.1:18080/","chain":"n3","player":"N…"}`. It reads the stand-in wallet from environment variables: `GAME_TEST_N3_WALLET` and `GAME_TEST_N3_PASSWORD` (a NEP-6 file), `GAME_TEST_EVM_KEY` (local Anvil only), or `GAME_TEST_CAST_PASSWORD_FILE` together with `"castAccount"` (a Foundry keystore).

Web build:
1. In the standard (non-.NET) Godot, with the Web export templates installed, export the `web` project: `godot --headless --path web --export-release Web build/index.html`.
2. Copy `neo_bridge.js` into `build/` and serve it.
3. Open `index.html?chain=n3&server=http://…/` and use NeoLine. Use `chain=neox` with MetaMask.

## What a real game changes
- **Desktop and mobile wallets:** a real build never holds a player's key. The `IN3Wallet` and `IEvmWallet` interfaces (`game/scripts/Wallets.cs`) are where a wallet connection plugs in:
  - **Neo X:** WalletConnect through `Reown.Sign` (.NET, netstandard2.1 up to net10.0). Its CAIP-2 chain ids are `eip155:47763` and `eip155:12227332`.
  - **N3:** WalletConnect to Neon Wallet. There's no maintained .NET WalletConnect SDK for N3, so it has to be built on `Reown.Sign` with the `neo3` namespace methods (`n3-dapp-wallets.md` §4).
  - **Not built here:** it needs a WalletConnect project ID (cloud.reown.com) and a real wallet, so that click-through is left to you.
  - The stand-ins in `game/test/` exist only for headless tests. One signs with NeoGo's **public** test wallet; another uses `cast` with a keystore whose password is in a file.
- **Server keys:** the server signs through `neo-go` and `cast`, using wallet files the operator controls. For production, use a hardware or remote signer, and a **multisig contract owner**. `review.py` flags the owner powers `Update`, `Grant`, `SetPrice` and `Withdraw`; tell players what they let the owner do.
- **Orders:** the server keeps orders, sessions and used transaction ids in memory. Use a database, so a restart can't let a payment be used twice. The contract already refuses a second `Grant` for the same order.
- **Plain words:** every step reports what happens next, including the off-chain step ("the game server now checks it and creates your item"). Keep that in your UI.

## Tested (2026-12-08, macOS arm64)
Tools: Godot 4.7.2 (.NET and standard), .NET SDK 11.0.100 / runtime 11.0.0 (net10.0 + RollForward, G162), Neo.Network.RPC.RpcClient 3.11.3, Nethereum.Web3 7.1.0, devpack/nccs 3.11.3, Foundry 1.10.1 (solc 0.8.38), OpenZeppelin 5.7.0, neo-go 0.124.0, Playwright 1.65.2, neon-dappkit 1.0.0.

- **Local** (`scripts/verify_godot_game.sh`):
  - Server self-test.
  - Godot desktop headless: N3 and Neo X.
  - Web build in headless Chromium: N3 and Neo X, in-game checks plus the wallet-call checks.
  - `review.py`: 0 high/medium findings.
- **Neo X T4** (`verify_godot_game_live.sh t4`).
  - Contract `0x283fBddaADB6d01D631794C976528872634a5ce0`.
  - Cost: server 0.0641 GAS (deploy + grant), player 0.0029 GAS (0.001 price + fees).
- **N3 TestNet** (`verify_godot_game_live.sh n3`, account mode). The first attempt failed on G160 and the `calc-hash` flag.
  - A free dry-run deploy of GameItems succeeded (deploy alone would cost 10.00095 GAS).
  - The public test account paid 0.001 GAS to the server account, and the server sent 1 DEMO back: pay tx `0x8249093d…e6b9`, reward tx `0xbe0f0da0…2569`.
  - Cost: 0.0029 GAS per run for the player, 0.0012 GAS of fees for the server.
