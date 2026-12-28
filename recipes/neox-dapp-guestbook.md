# Recipe: a Neo X dApp (Solidity contract + web page + MetaMask/EIP-1193 or WalletConnect wallet)

**Status:** ✅ Tested 2026-12-03 (macOS arm64), unattended: `bash scripts/verify_neox_dapp.sh`, locally and on live T4, identical results; local part verified 2026-12-28 on Foundry **1.11.0**. Tools: Foundry **1.11.0** (T4 part 1.10.1; solc 0.8.38, `osaka`), Node 24.22.3, npm 11.19.1, viem **2.58.8**, esbuild 0.28.2, Playwright 1.65.2 (headless Chromium). Live **Neo X T4** (node v0.7.0): deployed with the Foundry keystore `t4-account`, one entry from `t4-account-2`. **Not yet run with a real MetaMask** (§6).
**WalletConnect:** ✅ 2026-12-07, unattended, over the real relay: step 4b of the same script, with a scripted Reown WalletKit wallet (§7). Tools: `@walletconnect/ethereum-provider` **2.26.1** (no QR modal), `@reown/walletkit` 1.7.0 + `@walletconnect/core` 2.26.1 in the test wallet, qrcode-generator 2.0.4, jsQR 1.4.0. **Real MetaMask mobile ✅ 2026-12-07 (T4).**
**Task it answers:** "build me a Neo X dApp where people connect MetaMask (desktop or phone) and use my contract", or the web page for any Neo X contract (the `SKILL.md` rule: apps other people use get a page with wallet connection).
**Code:** `templates/neox-dapp-guestbook` (contract, page, tests). Its README explains each part of the page.

## 1. Contract: build and test
```bash
cp -R templates/neox-dapp-guestbook /tmp/mydapp && cd /tmp/mydapp/contract
```
```bash
forge build && forge test
```
Expect `Suite result: ok. 11 passed`. No `forge install` step: the tests declare the few cheatcodes they need (like `templates/neox-foundry-erc20`), so a copied folder works without git (G76). `evmVersion: osaka` comes from solc ≥ 0.8.31 (G6).

## 2. Page: dependencies, viem bundle, helper tests
```bash
cd /tmp/mydapp/test && npm install && npm run vendor
```
```bash
node --test neox.test.mjs
```
`npm run vendor` bundles just the viem functions `web/app.js` imports into `web/vendor/viem.js` (esbuild, ~330 KB, minified ESM); `index.html` maps `viem` to it with an import map, so the page itself has no build step. npm 11.19 prints `install-scripts … esbuild@0.28.2 (postinstall)` as not approved. You can ignore it: esbuild runs from its platform package (`@esbuild/darwin-arm64`) without the postinstall. 9 helper tests, no network.

## 3. Local chain + deploy
```bash
cast chain-id --rpc-url http://127.0.0.1:8551 2>/dev/null && echo "port 8551 is taken: pick another" || anvil --port 8551 --hardfork osaka
```
Check the port first: if something already listens there, `anvil` exits with "Address already in use" and everything below would run against that other chain (G124; two parallel sessions on 8551, 2026-12-07). In a script, use a free port and check the `anvil` process is still alive before deploying.
In another terminal (Anvil signs for its public dev accounts, so no key is involved):
```bash
forge create src/Guestbook.sol:Guestbook --rpc-url http://127.0.0.1:8551 --unlocked --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --broadcast --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000
```
Deploy: **375,137 gas**. `sign("first")` with a 0.001 GAS tip: **49,095 gas** via `cast send` (49,953 on T4 for a longer message). Always pass the Neo X fee flags, even on Anvil (G60, G59).
Point the page at it in `web/config.json`: `{ "chainId": 31337, "contract": "<address>", "deployBlock": <block>, "chain": { "name": "Anvil", "rpcs": ["http://127.0.0.1:8551"] } }`.

## 4. The page, headless, with a stand-in wallet
```bash
cd /tmp/mydapp/test && npx playwright install chromium-headless-shell
```
```bash
node e2e.mjs local http://127.0.0.1:8551 <contract> <deployBlock> 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```
The script does steps 1–4 in one go and seeds 3 entries first (`scripts/verify_neox_dapp.sh`). The stand-in wallet is an EIP-1193 object injected before the page loads. It announces itself through EIP-6963 (its first announcement is deliberately lost, so the page has to ask with `eip6963:requestProvider`). It starts on chain 1, answers `wallet_switchEthereumChain` with **4902** until the chain is added, emits `chainChanged`/`accountsChanged`, and hands `eth_sendTransaction` to Anvil. **33 checks**, all passing:
- reads without a wallet; a dead first RPC and an RPC on the wrong chain are skipped; a node that refuses `eth_getLogs` ranges over 4 blocks still yields every entry (chunk halved to 3)
- wallet on the wrong network: warning, Sign disabled; Switch → 4902 → `wallet_addEthereumChain` (GAS, 18 decimals) → switch → enabled
- input checks never reach the wallet: a 71-emoji message (284 bytes > 280), `1e3`, a tip below the minimum
- the owner raises `minTip` behind the page's back: the simulation decodes **`TipTooSmall(sent, min)`** into "Tip too small: sent 0.001 GAS, the minimum is now 0.002 GAS." and the wallet isn't asked
- cancel (4001) → "Cancelled in the wallet."
- a real sign: receipt, `Signed` id, the list and counters refresh, the message is shown as text (an HTML tag in it stays text). On chain: **type 2, tip 20 gwei, cap 60 gwei**, gas limit 39,308 for 32,757 used
- `chainChanged` to another chain disables Sign; a wallet that changed chain **without an event** is caught by viem's chain check before anything is sent ("The current chain of the wallet (id: 1) does not match the target chain…")
- `accountsChanged` to the owner shows Withdraw; withdraw empties the contract; a second withdraw is decoded as `NothingToWithdraw`
- no console errors

**Bug found on the way (G119):** right after a receipt the entry count went to 4 but the list didn't show the new entry. viem had cached the block number for 4 s, so the log scan stopped one block short. The page reads it with `getBlockNumber({ cacheTime: 0 })`.

## 5. T4: deploy, then read + simulate from the page
Deploy with a Foundry keystore (throwaway T4 accounts; the password file is only passed to Foundry):
```bash
NEOX_ACCOUNT=t4-account T4_DEPLOY=1 bash scripts/verify_neox_dapp.sh
```
Run 2026-12-03:

| Tx | Hash | Gas | Price | Cost |
|---|---|---|---|---|
| Deploy (`t4-account`) → **`0xe2cE9D16a741b01e6779C16641247eC117010fDb`**, block 11,425,429 | `0x4dcdb3158ec58e18e3e505030e624eac04e33a8e8a44b4a72c15d196488e8bdd` | 375,137 | 40 gwei (tip 20) | **0.01500548 GAS** |
| `sign("Hello from the neo-dev-kb dApp template 👋")` + 0.001 GAS tip (`t4-account-2`) | `0x207b81dfe2394c280c585f76444ce44d22ea4dc9289342e0d99d8a69cc56ff70` | 49,953 | 40 gwei | 0.00199812 GAS + 0.001 tip |

It writes `web/config.t4-demo.json` (`web/config.json` is a copy). Without `T4_DEPLOY=1`, step 6 of the script runs the page against that contract on live T4 (`node e2e.mjs t4 <contract> <deployBlock> <user>`). The stand-in wallet already knows T4 and **cancels every send**, so nothing is broadcast. 8 checks: ready, fallback past a dead RPC to `neoxt4seed1`, state + entries (1 `eth_getLogs` call for the whole range), switch without an add, simulate + gas estimate pass and the wallet is asked for **tip 20 gwei, cap 60 gwei, gas 39,122** (T4's `eth_maxPriorityFeePerGas` = 20 gwei, base 20 gwei), an empty account gets "Not enough GAS" from the simulation without the wallet being asked, no console errors.

## 6. Real MetaMask (not run yet)
Serve `web/` (`python3 -m http.server 8002 --bind 127.0.0.1`) and open `http://localhost:8002/` in Chrome with MetaMask. Expected: MetaMask listed by name (EIP-6963); if T4 isn't in MetaMask, Switch shows MetaMask's "add network" prompt with GAS and `neoxt4seed1/2`; Sign shows a contract interaction with value 0.001 GAS and a network fee from **tip 20 / max 60 gwei**. One open question: MetaMask may replace the page's fees with its own estimate ("site suggested" vs "market"). If it does and picks a tip below 20 gwei on T4, the send fails with `minGasTipCap` (G7).

## 7. WalletConnect (MetaMask mobile and other phone wallets)
**Set up once** (bundle and project ID file are git-ignored): `cd templates/neox-dapp-guestbook/test && npm install && npm run vendor && npm run wc-config`. `npm run vendor` builds two files: `web/vendor/viem.js` and `web/vendor/walletconnect.js` (the EIP-1193 provider + a QR library, ~500 KB with `--external:@reown/appkit/core`, G138). `npm run wc-config` writes `web/walletconnect.local.json` from `$WALLETCONNECT_PROJECT_ID` or `~/.config/neo-dev-kb/walletconnect-project-id`. Without them the page offers browser wallets only.

**How the page does it** (`web/walletconnect.js`, `web/app.js`): "WalletConnect" is the last entry in the wallet list → `EthereumProvider.init({ showQrModal: false, optionalChains: [page chain, other Neo X chain], rpcMap })` → `display_uri` → QR code + copyable link → `connect()` → from there the provider is treated exactly like MetaMask's (`eth_requestAccounts`, `eth_chainId`, the network switch with 4902 → add, simulate → Neo X fees → `writeContract` over `custom(provider)` → receipt). Disconnect button; the provider's `disconnect` event when the wallet ends it; a reload restores the session (the provider does it; a `localStorage` flag says to look).

**Unattended test** (`test/e2e-wc.mjs`, `scripts/verify_neox_dapp.sh` step 4b on the same Anvil; skipped without a project ID): the page in headless Chromium, the wallet in Node on Reown WalletKit 1.7.0, forwarding `eth_sendTransaction` to Anvil (which signs for its dev account, no keys), both on the real relay. **2026-12-07, ✅** (the test reads the minimum tip from the page, because the other e2e raises it on the same Anvil): WalletConnect offered; URI `wc:…@2?…relay-protocol=irn&symKey=…`; **the on-screen QR code decodes to exactly that URI**; wallet approves → connected on the page's chain; proposal has the chain only as *optional* with `eth_sendTransaction` and the switch/add methods; account "… via WalletConnect"; wallet rejects with `4001` → "Cancelled in the wallet."; **an entry signed through the wallet** (`Done`, `count()` +1, the wallet got **tip 20 gwei, cap ≥ 40 gwei** (60 on this Anvil), `from` = user, value = the tip; on chain tip 20 gwei); reload → session restored, Sign enabled, no QR; Disconnect → the wallet's session ends, nothing restored; **a wallet that only knows chain 1** → warning + Switch → `wallet_switchEthereumChain` sent to the wallet on `eip155:1` → `4902` → `wallet_addEthereumChain` (GAS) → switch (the wallet updates the session) → a second entry signed; wallet ends the session → page notices; wallet rejects the session (`5000`) → "Connection cancelled in the wallet."; Cancel on the QR → closed; no console errors besides WalletConnect's logging of the rejections. ~50 s.

✅ **2026-12-07** (MetaMask mobile, T4, page on :8002): paired by QR; MetaMask connected on another chain, so the page's **Switch network** was needed; signed with tip 0.001 → `Done: entry #1 signed`, tx `0x4826f529e237cd4a1b61d272971e8e0826427ade7d9cb33c2944fca89c13ea75`, block 11,489,673. **MetaMask mobile kept the page's fees** (read from chain: type 2, tip **20 gwei**, cap **60 gwei**, gas limit 38,977 = the page's estimate × 1.2; base fee 20 → effective 40 gwei; 32,127 gas = 0.00128508 GAS). How: serve `web/` on :8002, open it in a desktop browser, pick "WalletConnect", scan with MetaMask mobile, approve; if MetaMask doesn't have Neo X T4, press **Switch network** on the page and approve MetaMask's add-network prompt; sign with a 0.001 GAS tip. Answered: MetaMask mobile keeps the page's fees, and after the switch it updates the session so the send goes through.

## Pitfalls
- **Time periods (design check before writing the contract):** for any deadline, round or weekly period, decide and write in the README: (1) **`block.timestamp`, not `block.number`**: block intervals vary (G37, rule `SOL-BLOCK-PERIOD`); (2) **how the period is laid out**: rolling from the first action, or fixed windows from a start time (say "Monday 00:00 UTC"), and which window an action that straddles a boundary belongs to; (3) **who triggers the end**: nothing runs on-chain by itself, so make `settle` callable by anyone after the deadline, or settle the old period at the start of the next action; (4) **the margin**: the primary stamps the block with its own clock, so a timestamp can lag real time by the gap since the parent (more than a block after a stall; never ahead), and two blocks can share a timestamp; don't pay out on a single-second race, handle `elapsed == 0`, and have the page, keeper or agent reveal or settle only after a block stamped past the deadline (the next block can repeat a timestamp), not by wall clock, and the contract closes the deadline itself (`< endTime` to act) (G37); (5) **tests at the edges** with `vm.warp`: at the deadline, one second before, one second after.
- **Gas limit:** the page sends `estimateContractGas × 1.2`. Keep a margin in any write you add: `eth_estimateGas` runs in the latest block's context, so a write whose storage changes depend on `block.timestamp` (a deadline moved, a period rolled over) can be estimated short and run out of gas a block later (G208, from source).
- **Fees:** never take the tip from `eth_feeHistory`, which is 0 on Neo X (G66); the page uses `eth_maxPriorityFeePerGas` floored at 20 gwei, cap = 2 × base + tip.
- **Logs:** the public Neo X RPCs had no `eth_getLogs` range cap and allow CORS `*` (`neox-core.md` §9), but don't rely on that for other providers: start at the deploy block and chunk.
- **Simulation from a dummy or empty account** fails with "insufficient funds" because of `value` (G79 explains the fee-cap variant); the page turns that into "Not enough GAS".
- **Anvil RPC ids:** Anvil answers `Invalid request` (-32600) to a fractional JSON-RPC `id` (seen with `Date.now() + Math.random()`); use integers.
- **Testing the page's "still confirming" state:** Anvil mines each transaction at once, so a local browser test never sees a pending transaction. Call `evm_setAutomine` with `[false]`, send, check the page's pending UI, then `evm_mine` (and `evm_setAutomine [true]` after). Until `evm_mine`, `eth_getTransactionReceipt` returns `null` and the pending block holds the transaction. Checked 2026-12-16 with anvil 1.5.1-stable: receipt `null` before, `status 0x1` in block 1 after `evm_mine`.
