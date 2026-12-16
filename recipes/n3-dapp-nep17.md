# Recipe: a NEP-17 token dApp (C# contract + web page + NEP-21 or WalletConnect wallet)

**Status:** ✅ Tested 2026-12-10 on macOS arm64, unattended: `bash scripts/verify_dapp_nep17.sh` (all steps pass, 91 checks, including the fee preview, RPC failover and WalletConnect steps). Tools: .NET SDK 11.0.100 (`DOTNET_ROLL_FORWARD=Major`, G24), devpack/Testing **3.11.3**, NeoGo **v0.124.0** single-node privnet, Node 24.22.3, Playwright 1.65.2 (headless Chromium), neon-dappkit 1.0.0 (neon-js 5.7.0) in the mock wallet. **Real wallet:** run with NeoLine 5.9.10 on TestNet on 2026-12-03 (§5; the NEP-21 calls also in `templates/n3-dapp-nep21-probe`, G101, G102).
**WalletConnect:** ✅ 2026-12-07, unattended, over the real relay: step 4b of the same script, with a scripted wallet on CoZ's wallet SDK (§6). Tools: `@cityofzion/wallet-connect-sdk-core` 3.3.4 with `@walletconnect/sign-client` **2.26.1** (npm override), `wallet-connect-sdk-wallet-core` 4.4.2 in the test wallet, esbuild 0.28.2, qrcode-generator 2.0.4, jsQR 1.4.0. **Real Neon Wallet ✅ 2026-12-07 (phone, TestNet).**
**Task it answers:** "build me a token and a web page where people connect their wallet, see their balance and send tokens" (from a browser extension or a phone wallet).
**Code:** `templates/n3-dapp-nep17` (contract, page, tests). Read its README for what each part of the page does and why.

## 1. Contract: build and unit-test
```bash
cp -R templates/n3-dapp-nep17 /tmp/mydapp && cd /tmp/mydapp/contract
```
```bash
DOTNET_ROLL_FORWARD=Major dotnet test DemoToken.sln -m:1
```
Expect `Passed! - Failed: 0, Passed: 12`. `-m:1` avoids the parallel-build race (G29). The NEF and manifest are in `DemoToken/bin/sc/`. The token is `dotnet new neocontractnep17` (3.11.3) with the placeholders filled in: symbol `DEMO`, 8 decimals, owner-only `mint`/`burn`, owner = deployer (G53), and the template's `Verify() => IsOwner()` removed so nobody can sign as the contract (`token-standards.md` §7). The tests inherit `Nep17Tests<T>`; two traps there (G105): its `TestTransfer` needs the token to be pre-minted to Alice, and `AssertTransferEvent` compares **every** Transfer since the last assert, so assert the mint first.

## 2. Page helpers: unit tests
```bash
cd /tmp/mydapp/test && node --test nep17.test.mjs
```
30 tests, no dependencies. On Node 24 give the file, not the folder (`node --test test/` fails with "test failed" for a directory). Address ↔ hash vectors come from `neo-go util convert` (G71 for NeoGo's reversed labels).

## 3. Local chain
A NeoGo v0.124.0 privnet from NeoGo's own config and public test wallet, as in `recipes/n3-go-contract-setup.md` §7, with **one change: `EnableCORSWorkaround: true`** under `ApplicationConfiguration.RPC`, or the page can't read history from it (G106). Then fund the deployer (`Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn`) with 1000 GAS from the committee account, as in §7.
Note G100: a v0.124.0 privnet runs with Huyao on, so fees are post-Huyao.

## 4. Deploy and mint
From the folder with `wc.yml` (§7 of the Go recipe):
```bash
neo-go contract deploy -r http://127.0.0.1:30333 --wallet-config wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn -i /tmp/mydapp/contract/DemoToken/bin/sc/DemoToken.nef -m /tmp/mydapp/contract/DemoToken/bin/sc/DemoToken.manifest.json --force --await
```
Prints `Contract: 9514fd5c52910350a73061e4605dad5049aa3ed6` (same deployer and NEF give the same hash). Mint 1000 DEMO (amounts in raw units, 8 decimals):
```bash
neo-go contract invokefunction -r http://127.0.0.1:30333 --wallet-config wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --force --await 9514fd5c52910350a73061e4605dad5049aa3ed6 mint Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn 100000000000 -- Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn:CalledByEntry
```

**Measured (genesis policy, Huyao on):** deploy sysfee 10.03256817 + netfee 0.03603911 GAS; mint 0.06748426 + 0.00294911; the page's 1.5 DEMO transfer 0.06044666 + 0.00318911. Genesis policy executes ~30× dearer than MainNet (G18/G19).

**On TestNet:** follow `recipes/n3-testnet-deploy.md` (a deploy costs ≈ 10.0024 GAS; mint ≈ 0.0038 GAS, transfer ≈ 0.0035 GAS at MainNet-equal policy before Huyao). The current build is live at `0xd0f396d094bd56733ac27591fed9ce48410e8a6d` (no `verify` method), which `web/config.testnet-demo.json` uses. Don't use the older `0xd6df456c…d446` for anything that holds funds: it keeps the template's `Verify() => IsOwner()`, so its owner can sign as the contract.

## 5. The page
Put the chain's magic, the contract hash and the RPC nodes in `web/config.json` (for the privnet: `56753`, `0x9514…3ed6`, `http://127.0.0.1:30333`). `rpc` takes one URL or a list; on a public network give several: every read fails over on a refused connection, timeout, 5xx or non-JSON reply, mid-session too (G181). Then:
```bash
cd /tmp/mydapp/web && python3 -m http.server 8000 --bind 127.0.0.1
```
- **Unattended (what was run):** `test/e2e.mjs` serves `web/` with a generated config and drives it in headless Chromium. A mock NEP-21 provider, shaped like NeoLine 5.9.10 (announces on load, `hash` without `0x`, errors `{ code, message }`), forwards to Node, which signs with the public test wallet via neon-dappkit. `scripts/verify_dapp_nep17.sh` runs steps 1–5 and this in one go.
- **With NeoLine (run 2026-12-03, NeoLine 5.9.10, Chrome, TestNet T5, page on :8001: connect, balance, info, self-send `Done: sent 0.00000001 GAS. Tx (tx omitted), Cancel → "Cancelled in the wallet." ✅):** a privnet isn't in NeoLine's network list, so use **TestNet with GAS as the token**: the shipped `web/config.json` points at GAS (`0xd2a4…cf`) on TestNet T5 (`894710606`) with three RPC nodes, NSPCC's `https://rpc.t5.n3.nspcc.ru:20331` first for history (COZ `testnet1` leaves out every transaction-level transfer, G111). Connect, check the GAS balance matches the wallet, send 0.00000001 GAS to yourself, confirm the status line says `Done` and the transfer is listed. (NeoLine can add a custom RPC network, which would allow the privnet; not tried.)

**Expected in the e2e run:** provider caught on load; with no WalletConnect project ID the wallet list has no WalletConnect entry (the page's optional fetch of `walletconnect.local.json` gets a 404, which Chromium logs; the test ignores only that one); connect passes the network guard; `DEMO`/8, supply 1000, balance 1000; switching the wallet to MainNet disables Send and says "switch it to …"; a bad address checksum and a 9-decimal amount are refused without a wallet prompt; a cancel (code 10006) shows "Cancelled in the wallet." as a normal state; before the wallet opens the page shows `Fee about … GAS (system … + network …)`, and both numbers equal the sent transaction's fees (G182); an over-balance amount shows "the test run fails" before the wallet opens; 1.5 DEMO to `NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP` → `Done`, the wallet received `abortOnFail: true`, `CalledByEntry`, `Integer "150000000"`, balance 998.5, listed; 100000 DEMO → error `ASSERT failed` (the mock wallet's test run FAULTs and nothing is sent); 0.5 DEMO to yourself → `Done`; after a reload the history (from `getnep17transfers`) shows the transfer, the mint (labelled `(mint)`) and the self-transfer **once** (the node returns it in `sent` and `received`) with its real tx, times end in `UTC` or `UTC±hh:mm`, nothing marked "app log"; through a proxy that drops every transaction-level row (like COZ `testnet1`), with `localStorage` cleared, the 1.5 transfer and the self-transfer come back from app logs via the GAS fee rows; on a GAS page, 0.00000001 GAS to yourself → `Done`, then the fee row says `(fees: system + network)` and points at that tx (the node gives the block hash), block rewards show `block N`, and through the proxy the self-send is recovered; a mock wallet that sends 0.7 DEMO and then loses its answer → "Outcome unknown: the wallet gave no transaction id"; pressing Send again, then `localStorage` cleared and a reload, then a forged record (same recipient and amount, pointing at the 1.5 transfer) and a reload → "Already sent: 0.7 DEMO … in tx <the lost one>" with no wallet request; with `getnep17transfers` refused → "Couldn't check your recent transfers", no wallet request; a second press after "Already sent" sends once (G181, G177); with two RPC nodes in the config and the first answering 503 mid-session, reads continue on the second (G181); no console errors. On chain: owner 997.1, recipient 2.9, 11 transactions after the whole run (8 without the NNS stand-in), the page's tx has signer scope `CalledByEntry` and its script ends with `ASSERT` (0x39).

## 6. WalletConnect (Neon Wallet and other phone/desktop wallets)
**Set up once** (the bundle and the project ID file are git-ignored):
```bash
cd templates/n3-dapp-nep17/test && npm install && npm run vendor && npm run wc-config
```
`npm run vendor` bundles `test/wc-entry.mjs` (CoZ's dApp SDK + sign-client 2.26.1 + a QR library) into `web/vendor/walletconnect.js` (~470 KB). `npm run wc-config` writes `web/walletconnect.local.json` from `$WALLETCONNECT_PROJECT_ID` or `~/.config/neo-dev-kb/walletconnect-project-id` (a Reown project ID: cloud.reown.com, free). Without both, the page simply doesn't offer WalletConnect. A project can also put `walletConnectProjectId` in its `config.json`.

**How the page does it** (`web/walletconnect.js`, `web/app.js`): "WalletConnect" is the last entry in the wallet list (or the only way in when no NEP-21 wallet is installed) → `createConnection(wcChainFor(magic), ["invokeFunction", "getNetworkVersion"])`, **not** `connect()` (G135) → QR code + copyable link → `approval()` → account from the session (`neo3:<chain>:N…`) → network guard: session chain and `getNetworkVersion` magic must match `config.network` (G136) → reads and app logs through `config.rpc` (required for WalletConnect) → transfer through `invokeFunction` with the same `abortOnFail` + `CalledByEntry` as NEP-21 → Disconnect button. A reload restores the session (a `localStorage` flag says there was one). Rejections (`code 1`/`5000`) show as "Cancelled in the wallet." (G137).

**Unattended test** (`test/e2e-wc.mjs`, run by `scripts/verify_dapp_nep17.sh` step 4b on the same privnet; skipped without a project ID): the page in headless Chromium, the wallet in Node on `wallet-connect-sdk-wallet-core` 4.4.2 with an adapter signing via neon-dappkit with the public NeoGo test key, both on the real relay `wss://relay.walletconnect.org`. **Checked 2026-12-07 ✅:** WalletConnect offered; URI `wc:<64 hex>@2?…relay-protocol=irn&symKey=…&wccv=3`; **the on-screen QR code decodes (jsQR) to exactly that URI**; wallet pairs → connected; proposal asks for `neo3:private` and only the two methods (as *optional*, G136); `getNetworkVersion` asked (auto-accepted); account shown "… via WalletConnect"; DEMO read through the RPC; wallet rejects → "Cancelled in the wallet."; **1.5 DEMO sent through the wallet** (`Done`, wallet got `scriptHash`, `abortOnFail`, signer = hash without `0x` + `CalledByEntry`, no fee fields; on chain `CalledByEntry` + trailing `ASSERT`; sysfee 0.0364–0.0604, netfee 0.0032 GAS); 100000 DEMO → the wallet's test run FAULTs, error `-32000 Execution state is FAULT … ASSERT failed`, nothing sent; reload → session restored, no QR; Disconnect → wallet sees `session_delete`, nothing restored after a reload; wallet approves `neo3:testnet` → refused; right chain but another magic → refused; wallet disconnects → page notices; wallet rejects the session → "Cancelled"; Cancel on the QR → box closed; no console errors besides sign-client's own logging of the two error answers. Takes ~40 s, most of it the relay.

✅ **2026-12-07** (Neon Wallet on a phone, TestNet T5, page on :8001): paired by QR, sent 0.00000001 GAS to the same account → `Done`, tx `0xacdc78931ac8e609d3c5c4eaef75d5669dc6b468e78d568a9bb25de90175b861` (checked read-only: HALT, Transfer event, signer `CalledByEntry`, script ends with `ASSERT`, sysfee 0.0018443 + netfee 0.0000723 GAS). So Neon accepts sign-client 2.26.1's optional-only proposal (G136). How: serve `web/` (`python3 -m http.server 8001 --bind 127.0.0.1`), open `http://localhost:8001/` in a desktop browser, pick "WalletConnect", scan the QR code with Neon on a phone set to TestNet, approve, then send 0.00000001 GAS to yourself. The phone only needs the internet (the relay), not the computer's network.

## Notes
- **CORS:** public TestNet/MainNet RPCs (COZ `testnet1/2`, `mainnet1`; `seed1t5.neo.org:20332`) answer the browser's preflight with `Access-Control-Allow-Origin: *` (checked 2026-12-03), and `testnet1` and `seed1t5` both answer `getnep17transfers`. Your own NeoGo node doesn't by default (G106).
- **History source:** NEP-21 has no event query. The page lists transfers it sent itself plus `getnep17transfers` from `config.rpc`. For a full history use an indexer. **Nodes differ (G111):** NeoGo adds block-level GAS rows (fees burned, block rewards) whose `txhash` is the **block hash**; C# TokensTracker leaves those out; self-transfers come back in both lists (0-amount ones twice in `sent` on NeoGo); COZ `testnet1` (NeoGo 0.123.0) returned no transaction-level transfers at all on 2026-12-03; and right after a transaction the node's transfer log can lag a moment behind its app log. The page handles all of these (`historyEntries`, `transferKind`, `feeTransaction` in `web/nep17.js`).
- **No `call` for transfers:** NEP-21 `call` has no signers, so the wallet can't test-invoke a transfer. The page test-runs it through `config.rpc` instead (`invokescript` with the user as `CalledByEntry` signer), which also gives the fee it shows before the wallet opens (G182, `n3-dapp-wallets.md` §6, pattern 1). `abortOnFail` makes a failing transfer FAULT instead of HALTing with `false`.
- **WalletConnect:** added 2026-12-07, see §6. The page builds NEP-21 arguments once and `wcInvocationMulti` maps them (`scriptHash`, signer account as a script hash, `Rules`, G40).

## NNS names (2026-12-07)
The To field accepts NNS names; how and why: template README "NNS names in the To field", `recipes/n3-nns.md`, G145. Tested by `verify_dapp_nep17.sh` §3b (privnet stand-in) and `test/nns-live.mjs` (TestNet, read-only).
