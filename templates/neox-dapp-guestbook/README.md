# neox-dapp-guestbook: Neo X dApp (Solidity contract + web page + EIP-1193 wallet)

The Neo X counterpart of `templates/n3-dapp-nep17`. A small Solidity contract and a static web page built on **viem**, working with **MetaMask or any EIP-1193 / EIP-6963 wallet**, and with **phone wallets through WalletConnect** (QR code). Anyone signs the guestbook with a short message and a tip in GAS; the owner withdraws the tips.

The page works out the network from `web/config.json` and switches the wallet to it (adding the chain if needed). It reads through its own RPC list with fallback, simulates before it opens the wallet (so custom errors are decoded), sends with Neo X fees and confirms from the receipt and event. It lists entries from `eth_getLogs` in chunks.

**Live demo (TestNet):** <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/guestbook/index.html> (Neo X T4 guestbook `0xe2cE9D16a741b01e6779C16641247eC117010fDb`; MetaMask or WalletConnect). Use an account that holds no funds on any network, not your normal account switched to TestNet. This page shares its web address with other sites. Another page on the shared NeoFS gateway can reuse your wallet connection, switch the wallet to MainNet and ask for a real transfer ([G177](../../knowledge/gotchas/neofs.md#g177)). Checked 2026-12-10: this template's T4 e2e run against the deployed copy (`scripts/verify_neofs_demos.sh`).

| Check | Result |
|---|---|
| `forge build` + `forge test` (solc 0.8.38, `osaka`, no dependencies) | ✅ 11 tests incl. a fuzz test, Foundry 1.10.1, 2026-12-03 |
| Page helpers `node --test test/neox.test.mjs` | ✅ Node 24.22 |
| End to end on Anvil: headless Chromium (Playwright 1.65.2) + a stand-in EIP-1193 wallet, viem 2.58.8 | ✅ 2026-12-03 (page checks listed in the recipe); 2026-12-16 with the earlier-signing check (lost answer, reload, tx held in the mempool), Foundry 1.10.1, Node 24.22.3, plus the read-only T4 run |
| Live **T4**: deploy with a keystore, one entry, page reads + simulates against it (wallet cancels, nothing sent) | ✅ 2026-12-03: `0xe2cE9D16a741b01e6779C16641247eC117010fDb` (block 11,425,429) |
| WalletConnect over the real relay: `@walletconnect/ethereum-provider` 2.26.1 (no modal) + a scripted Reown WalletKit 1.7.0 wallet on Anvil | ✅ 2026-12-07 (`scripts/verify_neox_dapp.sh` step 4b: QR decodes to the URI, cancel 4001, an entry with tip 20 / cap 60 gwei, reload restore, a chain-1 wallet → 4902 → add → switch → entry, disconnects, rejected session) |
| Real MetaMask click-through | ⏳ not yet (left to the user) |
| Real phone wallet over WalletConnect (MetaMask mobile, T4) | ✅ 2026-12-07: QR pairing, Switch network, entry #1 tx `0x4826f529e237cd4a1b61d272971e8e0826427ade7d9cb33c2944fca89c13ea75`; MetaMask kept tip 20 / cap 60 gwei |

Re-run everything: `bash scripts/verify_neox_dapp.sh` (~20 s after the first npm/Chromium download). Step by step: `recipes/neox-dapp-guestbook.md`.

## Layout
```
contract/foundry.toml                 solc 0.8.38 (osaka, G6), RPC aliases, no deps
contract/src/Guestbook.sol            sign(message) payable, setMinTip, withdraw; custom errors; events only for messages
contract/test/Guestbook.t.sol         11 tests (minimal cheatcode interface instead of forge-std)
web/index.html, style.css             the page; EIP-6963 discovery in a classic <head> script; import map for viem
web/app.js                            wallet, network switch, reads, simulate → fees → send → receipt, events, owner withdraw
web/neox.js                           pure helpers: chains + RPC lists, fees (G7), GAS amounts, message bytes, revert text, chunked logs
web/config.json                       { chainId, contract, deployBlock, rpcs?, chain?, logChunk?, maxEvents? }; ?config=<file>.json picks another
web/config.t4-demo.json               the live T4 deployment (config.json is a copy, so the page opens on it by default)
web/vendor/viem.js                    built, not committed: `npm run vendor` in test/ (esbuild bundle of what app.js imports, ~330 KB)
web/walletconnect.js                  WalletConnect: lazy-loads vendor/walletconnect.js, EthereumProvider without the modal, QR, chains (G138)
web/vendor/walletconnect.js           built, not committed: `npm run vendor` (EIP-1193 provider + QR, ~500 KB)
web/walletconnect.local.json          not committed: { projectId } from `npm run wc-config`; without it, browser wallets only
test/neox.test.mjs                    helper unit tests
test/e2e.mjs, package.json            headless end-to-end test with a stand-in wallet (playwright, viem, esbuild)
test/e2e-wc.mjs                       WalletConnect end to end: page + scripted Reown WalletKit wallet over the real relay (Anvil)
test/wc-entry.mjs, wc-config.mjs      what `npm run vendor` bundles for WalletConnect; writes web/walletconnect.local.json
```

## Run the page
```bash
cd templates/neox-dapp-guestbook/test && npm install && npm run vendor
```
```bash
cd ../web && python3 -m http.server 8002 --bind 127.0.0.1
```
Open `http://localhost:8002/` (the T4 demo) in a browser with MetaMask. Wallets inject into `http(s)` pages only, not `file://`. Reading works without a wallet.

**WalletConnect** (phone wallets): `npm run wc-config` in `test/` once (Reown project ID from `$WALLETCONNECT_PROJECT_ID` or `~/.config/neo-dev-kb/walletconnect-project-id`), then pick "WalletConnect" in the wallet list and scan the QR code. Details: `recipes/neox-dapp-guestbook.md` §7.

## What the page does (and why)
| Step | How | KB |
|---|---|---|
| Find wallets | EIP-6963: listen for `eip6963:announceProvider` and dispatch `eip6963:requestProvider` in a classic `<head>` script; `window.ethereum` only if nobody announces; "WalletConnect" last when a project ID is set up | |
| WalletConnect | `EthereumProvider.init({ showQrModal: false, optionalChains: [page chain, other Neo X chain], rpcMap })`, QR from `display_uri`; then the same code as for MetaMask (switch/add, simulate, fees, receipt). A wallet without T4 connects on its own chain and gets the switch → 4902 → add flow. Cancel `4001`, rejected session `5000`. Session restored on reload; Disconnect | G138, `neox-core.md` §11 |
| Reads | its own RPC list (built in: T4 `neoxt4seed1→2→3` + `testnet.rpc.banelabs.org`; MainNet `mainnet-1→2→3`): the first that answers `eth_chainId` with the right id, then viem `fallback` over all of them. Works before connecting and while the wallet is on another network | `neox-core.md` §1, §9 (CORS `*`) |
| Network guard | `eth_chainId` must equal `config.chainId`; `chainChanged` re-checks; Sign is disabled otherwise. **Switch:** `wallet_switchEthereumChain` → on **4902** (also nested in `data.originalError`) `wallet_addEthereumChain` (GAS, 18 decimals, 2 RPCs, explorer) → switch again → re-read `eth_chainId` | |
| Input | message 1–280 **UTF-8 bytes** (emoji = 4), tip parsed with BigInt (≤ 18 decimals) and ≥ `minTip` | |
| Simulate | `simulateContract` from the user's address before the wallet opens: custom errors (`TipTooSmall(sent, min)`, …) become sentences; "insufficient funds" → "Not enough GAS" | G79 |
| Fees | tip = max(`eth_maxPriorityFeePerGas`, 20 gwei), cap = 2 × max(base fee, 20 gwei) + tip → 20 / 60 gwei on T4 today; gas = estimate × 1.2. Never from `eth_feeHistory` | G7, G66 |
| Send | `walletClient.writeContract` over `custom(provider)`. viem checks the wallet's chain id first, so a wallet that switched without an event is caught. Cancel (4001) → a quiet message | |
| Confirm | `waitForTransactionReceipt`, status `success` and the `Signed` event's id; fee = gasUsed × effectiveGasPrice | |
| Earlier signing (outcome unknown) | before the wallet opens, `priorSign` asks the chain: the account's `pending` nonce above its `latest` → "still waiting for a block, don't sign again"; a `Signed` event by this author with the same message in the last 20,000 blocks → "Already signed: entry #n … (tx)", and only a second press signs again. If the wallet's answer is lost (any error but a rejection or a chain mismatch) or no receipt comes within `config.receiptSeconds` (default 120), the page says "Outcome unknown: don't sign again" and checks the chain on the next press. Nothing is kept in browser storage (on the shared demo origin another site could delete or forge it, G177). e2e: lost answer, second press, reload, the tx held in Anvil's mempool (automine off), then mined, deliberate repeat | G181, G177 |
| Entries | `getLogs` for `Signed` from `deployBlock` to the latest block, newest chunk first (default 100k blocks), halving the chunk when a node refuses a range; latest block read with `cacheTime: 0` | G119 |
| Owner | withdraw button only when the account is `owner()`; `accountsChanged` re-checks | |

## Making it yours
1. Contract: change `Guestbook.sol` and the ABI strings at the top of `web/app.js` (keep the custom errors in both, or viem can't decode them). Add a case to `describeRevert` in `web/neox.js` for each new error.
2. Deploy on T4 (keystore + fee flags; never a raw private key):
   ```bash
   forge create src/Guestbook.sol:Guestbook --rpc-url neox_t4 --account <name> --broadcast --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000
   ```
   Put the address and the deploy block in `web/config.json`. For MainNet use `"chainId": 47763`. Only with the user's go-ahead.
3. Local chain: `"chainId": 31337, "chain": { "name": "Anvil", "rpcs": ["http://127.0.0.1:8545"] }`. Anvil doesn't enforce Neo X fees (G60); the page sends them anyway.
4. Tests: `scripts/verify_neox_dapp.sh` copies this folder to a temp dir, so edits here are what it tests.
