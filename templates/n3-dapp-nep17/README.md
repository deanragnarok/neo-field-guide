# n3-dapp-nep17: NEP-17 token dApp (contract + web page + NEP-21 or WalletConnect wallet)

A complete small dApp: a C# NEP-17 token, and a static web page that connects a NEP-21 wallet (NeoLine, OneGate) or a WalletConnect wallet (Neon Wallet on a phone or desktop, by QR code), shows token info and the user's balance, sends transfers with `abortOnFail`, confirms them from the application log and lists transfers. The page works with **any** NEP-17 contract (set its hash in `web/config.json`); by default it points at **GAS on TestNet T5**.

**Live demo (TestNet):** <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/nep17/index.html> (DEMO token on N3 TestNet, history from `rpc.t5.n3.nspcc.ru`; NEP-21 wallet or WalletConnect). Use an account that holds no funds on any network, not your normal account switched to TestNet. This page shares its web address with other sites. Another page on the shared NeoFS gateway can reuse your wallet connection, switch the wallet to MainNet and ask for a real transfer ([G177](../../knowledge/gotchas/neofs.md#g177)). Checked 2026-12-10 in headless Chromium with a stand-in wallet (`scripts/verify_neofs_demos.sh`).

| Check | Result |
|---|---|
| Contract build + `dotnet test` (devpack/Testing **3.11.3**, `Nep17Tests<T>` + 6 own tests) | ✅ 2026-12-07 (.NET SDK 11 + `DOTNET_ROLL_FORWARD=Major`, G24), incl. tests that the ABI has no `verify` and that nothing can be minted or sent to the contract's own address. With `Verify() => IsOwner()` put back, `Nobody_can_sign_as_the_contract` fails |
| Page helpers `node --test test/nep17.test.mjs` (address/hash vectors from `neo-go util convert`) | ✅ Node 24.22 (incl. history shapes from C# and NeoGo TestNet nodes, G111) |
| End to end on a NeoGo v0.124.0 privnet: deploy, mint, page in headless Chromium with a mock NEP-21 wallet signing via neon-dappkit 1.0.0 (Playwright 1.65.2) | ✅ 2026-12-07: page checks + on-chain balances and tx shape, self-transfers, an RPC that leaves transfers out, a GAS page with fee rows (G111), and `invokecontractverify` with the owner as signer → "Invalid verification function" (nobody can witness as the contract) |
| WalletConnect over the real relay with a scripted wallet on CoZ's wallet SDK 4.4.2 (what Neon builds on); dApp SDK 3.3.4 on sign-client 2.26.1 | ✅ 2026-12-07 (`scripts/verify_dapp_nep17.sh` step 4b; on-screen QR decodes to the URI, network guard both ways, cancel, 1.5 DEMO transfer, over-balance FAULT, reload restore, disconnect from either side, rejected session). The NEP-21 e2e also checks: no project ID → WalletConnect not offered |
| Real WalletConnect wallet (Neon on a phone, TestNet) | ✅ 2026-12-07: QR pairing, 0.00000001 GAS self-send, tx `0xacdc78931ac8e609d3c5c4eaef75d5669dc6b468e78d568a9bb25de90175b861` |
| Real wallet (NeoLine in Chrome, TestNet, GAS) | ✅ 2026-12-03 (NeoLine 5.9.10): connect, balance, info, 0.00000001 GAS self-send, cancel. History for nodes that leave transfers out (G111) checked read-only against TestNet (NSPCC NeoGo 0.124.0 and a C# 3.11.3 seed) with the same address |

Re-run everything: `bash scripts/verify_dapp_nep17.sh` (~2 min after the first npm/Chromium download). Step by step: `recipes/n3-dapp-nep17.md`.

## Layout
```
contract/DemoToken.sln
contract/.config/dotnet-tools.json   nccs 3.11.3 (keep in step with the packages, G25)
contract/DemoToken/DemoToken.cs      the token: `dotnet new neocontractnep17` 3.11.3, symbol DEMO, 8 decimals, owner mint, holder burn only (no owner burn: the owner can't take anyone's balance); no `Verify` (the devpack template's owner `Verify` lets the owner sign as the contract)
contract/DemoToken.UnitTests/        Nep17Tests<T> + owner/transfer tests + nobody signs for the contract (Testing 3.11.3, MSTest 4.4.1)
web/index.html, style.css            the page (no build step, no npm packages)
web/app.js                           wallet connection, reads, transfer, confirmation, history
web/nep17.js                         pure helpers: hashes/addresses (G12, G101), amounts (G102), invocation, app-log parsing (G30), the chain check before a resend (G181)
web/walletconnect.js                 WalletConnect: lazy-loads vendor/walletconnect.js, QR pairing, session restore, network guard (G135–G137)
web/vendor/walletconnect.js          built, not committed: `npm run vendor` in test/ (CoZ dApp SDK + sign-client 2.26.1 + QR, ~470 KB)
web/walletconnect.local.json         not committed: { projectId } from `npm run wc-config`; without it the page is NEP-21 only
web/config.json                      { network, contract, rpc (one URL or a list, failover G181), walletConnectProjectId?, waitSeconds? }; ?config=<other>.json picks another file
test/nep17.test.mjs                  helper unit tests (no dependencies)
test/e2e.mjs, package.json           headless end-to-end test with a mock wallet (playwright, neon-dappkit)
test/e2e-wc.mjs                      WalletConnect end to end: page + scripted wallet (wallet-connect-sdk-wallet-core) over the real relay
test/wc-entry.mjs, wc-config.mjs     what `npm run vendor` bundles; writes web/walletconnect.local.json
test/outcome-live.mjs                read-only TestNet check of the "earlier send" calls on the demo's nodes (no wallet, nothing sent)
```

## Run the page
```bash
cd templates/n3-dapp-nep17/web && python3 -m http.server 8000 --bind 127.0.0.1
```
Open `http://localhost:8000` in a browser with NeoLine (≥ 5.8.1) installed. Wallets only inject into `http(s)` pages, not `file://`.

**WalletConnect** (phone/desktop wallets such as Neon), once: `cd templates/n3-dapp-nep17/test && npm install && npm run vendor && npm run wc-config` (needs a Reown project ID in `$WALLETCONNECT_PROJECT_ID` or `~/.config/neo-dev-kb/walletconnect-project-id`). Then pick "WalletConnect" in the wallet list, scan the QR code and approve. Reads go through `config.rpc`. Details: `recipes/n3-dapp-nep17.md` §6.

## What the page does (and why)
| Step | How | KB |
|---|---|---|
| Find wallets | listener for `Neo.DapiProvider.ready` in a **classic `<head>` script** (NeoLine announces on page load, before a deferred module runs), then `Neo.DapiProvider.request` | `n3-dapp-wallets.md` §2 |
| Account | `getAccounts()[0].hash` normalised to `0x…` (NeoLine leaves out the `0x`) | G101 |
| Network guard | `provider.network` must equal `config.network`, re-checked on `networkchanged`; Send is disabled otherwise | §6.6 |
| Token info, balance | `provider.call` (test invoke) of `symbol`, `decimals`, `totalSupply`, `balanceOf`; amounts formatted with BigInt | G102 |
| Transfer | recipient as `N…` address (checksum checked) or hash; amount parsed with BigInt (rejects more decimals than the token has); `invoke` with `abortOnFail: true`, signer scope `CalledByEntry`, `Integer` as a string | G30, §6.2–6.4 |
| Fee preview | before the wallet opens: `invokescript` of the wallet's exact script (calls + ASSERT) with the user as `CalledByEntry` signer → system fee; `calculatenetworkfee` of the same script with a stand-in single-signature signer → network fee (NEP-21 gives no verification script). Shown as "about"; a FAULTing test run is shown as "the test run fails". Needs `config.rpc`; e2e checks it equals the sent tx's fees | G182 |
| Earlier send (outcome unknown) | before the wallet opens, the page asks the chain whether this exact transfer (token, recipient, amount) was already sent: the remembered tx on every node in `config.rpc`, every node's mempool for a tx from the account, and the account's recent sent transfers (`getnep17transfers`, merged over all nodes because COZ `testnet1` leaves transfers out). Still pending, or a remembered tx not seen yet within its ValidUntilBlock window → "Outcome unknown: don't send again", no wallet request. Found on chain → "Already sent … in tx …", and only a second press sends again. No node gives a history → it says it can't tell; a second press goes ahead. A wallet error other than cancel or a failing test run (a timeout, a dropped WalletConnect session) counts as "may have been sent". The page remembers such sends in memory and `localStorage`, but only as a hint: on the shared demo origin another site can delete or forge storage (G177), so the chain decides. `config.waitSeconds` (default 60) is how long it waits for the app log after sending. e2e: lost wallet answer, second press, record deleted, record forged, no history node, deliberate repeat; `test/outcome-live.mjs` checks the same calls read-only on the TestNet nodes | G181, G177 |
| RPC nodes | `config.rpc` may list several; every read fails over on a refused connection, timeout, 5xx or non-JSON reply and keeps the node that answered (mid-session too). Reads only: the wallet sends | G181 |
| Confirm | poll `getApplicationLog(txid)` every 3 s (60 s max); success = `HALT` **and** a matching `Transfer` event | G30 |
| Cancel | code `10006` or type `CANCELED` (NEP-21), `1` or `5000` (WalletConnect) → quiet message, not an error | G39, G137 |
| WalletConnect | `createConnection` → own QR code (not `connect()`, G135); session account `neo3:<chain>:N…`; guard on the session chain **and** `getNetworkVersion` magic (G136); same invocation mapped by `wcInvocationMulti` (`scriptHash`, signer hash without `0x`, `Rules`, G40; fee fields in datoshi if any, G38); session restored on reload; Disconnect | `n3-dapp-wallets.md` §4 |
| History | optional `getnep17transfers` on `config.rpc` (NeoGo nodes have it; C# nodes need TokensTracker) plus this session's transfers. Rows are labelled by kind: transfer, to yourself, mint, burn, **fee** (NeoGo's block-level GAS burn; the page finds the paying tx in the block, because the node gives the block hash), block reward. Transactions sent from the page (kept in `localStorage`) or found through fee rows whose transfers the node left out are read from their app logs and marked "app log". Times are shown in the viewer's zone with the offset. Default `rpc` is NSPCC's NeoGo TestNet node, because COZ `testnet1` returned no transaction-level transfers on 2026-12-03. NeoGo nodes never list a transfer made in the token's deploy block (G199): DemoToken mints after the deploy is in a block, so its history is complete; if you mint in `_deploy`, that first mint shows only on a C# node or in the deploy tx's app log. A local NeoGo node needs `EnableCORSWorkaround: true` | G106, G111, G199 |

`provider.call` takes no signers, so a transfer can't be test-invoked through the wallet (G30, `n3-dapp-wallets.md` §6.1); with `config.rpc` the fee preview test-runs it with signers through the RPC instead (G182); `abortOnFail` makes a failing transfer FAULT instead of HALTing with `false`. In the e2e run the mock wallet (neon-dappkit) refused to send an over-balance transfer because its test run FAULTed on the ASSERT; what NeoLine does there is not tested yet.

## Making it yours
1. Contract: rename the class, `[DisplayName]` and `Symbol`; also change `ContractArtifactsPath` and the `Neo.SmartContract.Testing.DemoToken` references in the tests (G28).
2. Deploy it (`recipes/n3-dapp-nep17.md` §4 locally; on TestNet follow `recipes/n3-testnet-deploy.md`), then put its hash and the network magic in `web/config.json`. This DemoToken is live on TestNet at `0xd0f396d094bd56733ac27591fed9ce48410e8a6d` (current build, deployed 2026-12-08 by `<agent N3 address>`, which owns it; deploy tx `0xf24e139a41e23af1dcd0aa322c02212f17a1315bfe9622a6b4096b81bf88ce40`); `?config=config.testnet-demo.json` points the page at it. It has no `verify` method, so nobody can witness as the contract (`invokecontractverify` → "missing `verify` method", checked read-only 2026-12-08). An older build at `0xd6df456ceba6ce48ba9168489999e8da86afd446` (2026-12-03) still exists with `Verify() => IsOwner()`; don't use it for anything that holds funds.
3. Tests: if the token has no initial supply, keep the `TestTransfer` override (G105).
4. **Don't add a `verify` that checks the owner** (`Verify() => IsOwner()` from `dotnet new neocontractnep17` is already removed here): it lets the owner sign as the contract and move anything at its address. **If the contract will hold tokens at its own address** (escrow, vesting, a pool; needs an `onNEP17Payment`, G130), also remove the owner `Update` or put it behind a timelock or multisig, because new code can do anything (`token-standards.md` §7). The test `Contract_address_cannot_receive_tokens` will then need changing.

## NNS names in the To field (2026-12-07)
Type `alice.neo` (any case) instead of an address: the page lower-cases it, calls the NameService's `resolve(name, 16)` (TXT record) read-only through `config.rpc` (or the wallet's test invoke), checks the answer is an N3 address, shows `name → address` under the field, and resolves again when you press Send; the wallet gets the plain address hash, and the status line names both. Unregistered, expired or malformed names and names without an address record are refused before the wallet is asked (G145). MainNet and TestNet use the public NNS (`0x50ac1c37…46de`, same hash on both); for other networks set `"nns": "0x…"` in `config.json`.
- Unit tests: `nnsName`, `nnsFor`, `nnsAddressFrom` with TestNet-shaped results (22 tests in `test/nep17.test.mjs`).
- Privnet: `scripts/verify_dapp_nep17.sh` §3b builds and deploys the real NameService source (`scripts/probes/nns-standin`), registers `demo-recipient.neo`, and the e2e sends 1.5 DEMO to `Demo-recipient.Neo`. If Send is pressed before the name's address is shown, `nameSendCheck` stops, shows the address, and the user presses Send again (security review, 2026-12-08). Unit tests (`nep17.test.mjs`) and an e2e step "Send before the name was shown" cover it (`verify_dapp_nep17.sh`). Contract: holders burn their own tokens (owner burn of any balance removed), with unit tests.
- Live: `cd test && node nns-live.mjs [rpc]` resolves `neodevkb.neo` (registered by the KB's TestNet account, expires 2027-12-07), its `www` CNAME, `neo.neo` (no TXT) and an unregistered name: checked on COZ and seed1t5.

## Paying contracts (2026-12-07)
When the To field holds a contract's address, the page says so (`getcontractstate` through `config.rpc`): "Contract NeoFS (0x…)", or "Plain account". It refuses an address whose byte-reversed hash is a contract (the wrong-byte-order mistake that cost the KB 0.9 TestNet GAS, G141). After a transfer to a contract it reports that contract's own events from the app log, or warns if there are none (`recipientKind`, `contractEvents` in `nep17.js`). Tests: 2 unit tests on the real TestNet app logs (`test/fixtures`), 4 e2e steps on the privnet NameService (`verify_dapp_nep17.sh`).
