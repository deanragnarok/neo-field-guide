# Template: Godot game with Neo N3 and Neo X (wallet login, owned items, paid actions)

A small Godot 4.7 game ("Neo Item Shop") with the three patterns most games need, on **both chains**:

1. **Wallet login by signed message.** The game server issues a challenge and the player's wallet signs it. N3 uses NEP-20 (what NeoLine's `authenticate` signs); Neo X uses a Sign-In with Ethereum message (`personal_sign`). The server checks the signature. Login costs nothing and sends no transaction.
2. **Owned items unlock things in the game.** The game reads NEP-11 / ERC-721 ownership straight from the chain, with no wallet: `balanceOf`, `tokensOf` + `properties` on N3, and `balanceOf` / `ownerOf` / `kindOf` on Neo X.
3. **Paid actions go through a game server**. The player signs only to pay: GAS to the `GameItems` contract, carrying an order id. The server checks the payment on chain and then calls `Grant` as the contract owner. The item is minted to whoever paid for that order; the contract stores the payer, so the server can't redirect it.

| Folder | What |
|---|---|
| `contracts/n3/GameItems` | C# NEP-11 (devpack 3.11.6): `onNEP17Payment` takes GAS only, at exactly the price, with an order id of 16–32 bytes, then emits `OrderPaid`. Owner-only `Grant` works once per order and emits `ItemGranted`. Also `SetPrice` (capped) and `Withdraw` (with `Assert`). There is no `Verify`, and the only permission is GAS `transfer`, plus `onNEP11Payment` for receivers. |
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
Deploy both contracts first, with the server's account as owner, and write `server.json`. `rpc` (under `n3` and `neox`) is one URL or a list. With a list, the server, the desktop game (N3) and the web page fail over between the nodes on every read and keep the one that answered (G181: public N3 TestNet nodes refuse connections for minutes at a time). On N3 TestNet the web page also adds the public HTTPS nodes from G181 after yours. The desktop game's Neo X side uses the first URL only. `scripts/verify_godot_game.sh` writes one you can copy. In it, `n3.mode` is `"contract"` (your own `GameItems`) or `"account"`: players pay GAS to the server's account, and the server rewards them with a token transfer. Use `"account"` when you don't want to spend 10 GAS deploying on TestNet.

The fourth command runs the server's self-test; the fifth starts the server. The last line opens the desktop build, which shows the shop screen.

Headless test: `$GODOT --headless --path game -- --test test.json`, where `test.json` contains `{"server":"http://127.0.0.1:18080/","chain":"n3","player":"N…"}`. It reads the stand-in wallet from environment variables:
- **N3:** `GAME_TEST_N3_WALLET` and `GAME_TEST_N3_PASSWORD`, pointing at one of NeoGo's **public** test wallets (`.docker/wallets` in the neo-go repo; their keys are published). The stand-in refuses every other account before it opens the file. On N3 TestNet it signs only for `Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn`, on a local private network also for that repo's `wallet2`/`wallet3` accounts, and never on MainNet. So the test code never decrypts a key that guards real funds. Top the public account up with only what a run needs (≤ 0.05 GAS): anyone can spend from it. For runs that cost more, or for a wallet of your own, sign through `neo-go wallet sign --wallet-config` instead (`scripts/n3_multicall.py`, `recipes/n3-neogo-multicall.md`), so the key stays inside neo-go.
- **Neo X:** `GAME_TEST_EVM_KEY` (Anvil's published dev key, local only), or `GAME_TEST_CAST_PASSWORD_FILE` together with `"castAccount"` (a Foundry keystore signed by `cast`, which never shows the key to the test).

The web test (`web/test/e2e.mjs`) runs against local chains only and signs N3 with the same public NeoGo accounts.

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
- **Fee before the wallet opens (N3, G182):** the page and the desktop game test-run the payment script and price it with `calculatenetworkfee` and a stand-in signer. They show "Fee about X GAS (system + network)" before asking the wallet, and refuse to send when the test run FAULTs (it would still cost its fees).
- **Payment outcome:** only a log with `vmstate` other than `HALT` (N3) or a receipt with status `0x0` (Neo X) counts as failed, and the page says the fee was still spent. If no log or receipt shows up within the wait (90 s), or no node answers, the outcome is **unknown**. The page then says "Outcome unknown: don't pay again" with the transaction id (on N3 the ValidUntilBlock, when a node still holds the transaction). The Buy button becomes "Check my payment", which looks at the same transaction again and never asks the wallet for a new payment. On N3 the page asks for a lifetime of 40 blocks (≈ 2 min); once nodes past the transaction's own last valid block don't know it (two nodes, or one if only one is configured), the page says that nothing was paid and allows a new payment (`gone_for_good`, G216). A wallet error other than a cancel or a failing test run may come after the wallet sent the payment: the page says so and sends the player to the wallet's own list. The pending payment is kept in memory only, so a page reload forgets it and Buy makes a new order. A real game should ask the chain (or its server) before it takes a new payment, not keep the record in browser storage alone (on a shared origin such as a NeoFS gateway other sites can delete or forge it, G177): on N3 the player's pending transactions in the nodes' mempools and their recent payments to `payTo` (`getnep17transfers` merged over nodes), on Neo X the `pending` nonce and the contract's `OrderPaid` events for the player; or have `/order` return the player's unpaid order and check it on chain. `templates/n3-dapp-nep17` (`priorSendVerdict`) and `templates/neox-dapp-guestbook` (`priorSign`) show the check (G181). Not built into this template yet.
- **Server `/fulfil`:** if the payment isn't in a block yet, or no node answers, `/fulfil` returns 504 and the order stays open; send the same txid again later. Once the server has sent the grant (or the reward transfer), it never sends a second one. If that transaction's outcome isn't known, the order is `unknown` and `/fulfil` with the same txid re-checks that transaction. A grant that is in a block and failed leaves the order `failed`, for the operator to settle.

## Tested
Tools: Godot 4.7.2 (.NET and standard), .NET SDK 11.0.100 / runtime 11.0.0 (net10.0 + RollForward, G162), Neo.Network.RPC.RpcClient 3.11.3, Nethereum.Web3 7.1.0, devpack/nccs 3.11.6, Foundry 1.11.0 (solc 0.8.38), OpenZeppelin 5.7.0, neo-go 0.125.0, Playwright 1.65.2, neon-dappkit 1.0.0; macOS arm64.

- **Local:** verified 2026-12-09 with `scripts/verify_godot_game.sh`.
  - Server self-test.
  - Godot desktop headless: N3 and Neo X. The N3 `rpc` list starts with a node that refuses connections, so the server, the desktop game and the page all have to fail over.
  - Web build in headless Chromium: N3 and Neo X, with the in-game checks and the wallet-call checks. On N3, the fee shown before the wallet opened equals the sent transaction's system and network fee.
  - "Payment never seen" case for both chains: the page says "Outcome unknown" and doesn't ask the wallet again.
  - `review.py`: 0 high/medium findings.
- **Neo X T4:** verified 2026-12-09 with `scripts/verify_godot_game_live.sh t4`.
  - Contract `0xDfa220d337254A4BDa8a14AF108b1a3657B06a2f`: pay `0x8c8f058f…daba`, grant `0x5c054b12…c801`.
  - Cost: deploy ≈ 0.055 GAS. Per run, the server pays ≈ 0.005 GAS for the grant and the player ≈ 0.003–0.004 GAS (0.001 price + fees).
- **N3 TestNet** (account mode): verified 2026-12-09 with `scripts/verify_godot_game_live.sh n3`, using three public nodes (NSPCC, `n3seed1.ngd.network`, `testnet1.neo.coz.io`).
  - A free dry-run deploy of GameItems succeeded (deploy alone would cost 10.00095 GAS).
  - The public test account paid 0.001 GAS to the server account, and the server sent 1 DEMO (`0xd0f396d094bd56733ac27591fed9ce48410e8a6d`) back: pay `0xcf944db1…d6c8`, reward `0x84f6c15d…556a`.
  - The fee shown before signing (0.00184432 + 0.00007651 GAS) equalled the sent transaction's system and network fee.
  - Cost per run: 0.0029 GAS for the player (0.001 paid + 0.0019 fees), 0.0012 GAS of fees for the server.
