# Template: C# oracle price feed (N3)

`PriceFeed`: the owner requests a price through the N3 Oracle; the callback stores it as fixed point (8 decimals). Built to exercise the oracle gotchas end to end.

- **Owner-only request**, authorised in `requestPrice` (CheckWitness doesn't work in the callback, G74).
- **One pending request at a time**, with a nonce passed as `userData`. A second request FAULTs `request pending` until `RetryAfterBlocks` (5) have passed; then a **retry** is allowed.
- **Late answers are ignored**: a callback whose nonce isn't the pending one emits `StaleResponse` and changes nothing.
- **Text parser, not `JsonDeserialize`** (G77): accepts `["12.345"]`, `[12.34]`, `[12]`, indented output; anything else (`[]`, negative, several values, exponent) is recorded as `lastCode = 256` (outside the 0–255 oracle codes, so it can't be confused with `Error` 0xff) and `RequestFailed`, so the callback still HALTs and the slot is freed.
- Non-success oracle codes are stored in `lastCode` and emitted as `RequestFailed`.
- `gasForResponse` = 1 GAS (G72). Each request costs ~1.65 GAS at Neo-Express genesis fees (0.5 GAS oracle price + 1 GAS response + execution). **At real policy that is far too much:** the unused part is burned, and a price callback uses ≈ 0.003 GAS (measured 2026-12-07: 0.2 GAS covered it with room to spare). Lower `GasForResponse` (or make it owner-settable) before TestNet/MainNet.
- `state()` returns `[price, updatedBlock, decimals, lastCode, pendingNonce, pendingAt]`. `update(nef, manifest, data)` is owner-only.
- URL/filter are constants (`api.binance.com … NEOUSDT`, `$.price`). Change them for your feed; the parser handles quoted and unquoted numbers.

| Status | Detail |
|---|---|
| ✅ Builds | devpack + nccs 3.11.3 (2026-12-02), .NET SDK 11 with `DOTNET_ROLL_FORWARD=Major` (G24) |
| ✅ Neo-Express run | `scripts/verify_oracle_pricefeed.sh` (Neo-Express 3.11.3, devpack 3.11.3, 2026-12-09). See `recipes/n3-oracle-pricefeed.md` |
| ✅ Unit tests | 25 tests in `PriceFeed.UnitTests` (`Neo.SmartContract.Testing` 3.11.3, MSTest 4.4.1, 2026-12-02): the callback is called directly with `Engine.OnGetCallingScriptHash` faking the Oracle as caller. Run by `verify_oracle_pricefeed.sh` before the chain steps |
| ✅ Web page | `web/`: price, update block + time, pending/failed state, owner-only **Request a new price** (NEP-21). Headless e2e on a NeoGo privnet with its oracle on: `scripts/verify_oracle_page.sh` (2026-12-07) |
| ⏳ Real oracle fetch | Neo-Express answers from a file. A real fetch was only run with the Go probe on NeoGo (`verify_go_privnet.sh oracle`) |

## Web page (`web/`)
No build step: serve the folder (`python3 -m http.server -d web 8080`) after setting `web/config.json`:
`{ "network": 894710606, "contract": "0x…", "rpc": "https://…", "symbol": "NEO/USDT" }` (TestNet T5 shown; `?config=other.json` picks another file).

- **Reads without a wallet:** `state()` and `owner()` through `config.rpc`, every 15 s and on Refresh. Shows the price (fixed point, `decimals` from `state()`), the block it was stored in and that block's time, the last oracle code by name (`NotFound (20)`, `Error (255)`, the contract's own `256` = unusable result), and the pending request.
- **Pending and failed are separate states:** "Waiting for the oracle (request #n, block b). A retry can go into block b+6 or later." The button stays disabled until then: a transaction in block B runs with `Ledger.CurrentIndex = B − 1`, so the contract's `CurrentIndex ≥ pendingAt + 5` means block `pendingAt + 6`. A failed answer keeps showing the last good price.
- **Owner only:** the Request box appears only when the connected account is `owner()`. Before asking the wallet the page re-reads `state()`; it refuses when the wallet is on another network (`config.network`).
- **The transaction:** `requestPrice` with no arguments, signer **`CalledByEntry`** (CheckWitness runs in the contract the tx calls), and **no `abortOnFail`**: the method returns nothing, so the ASSERT a wallet appends would always FAULT it (G129). The page then waits for the app log (HALT + `Requested(nonce, block)`) and polls `state()` until that nonce is answered or replaced. Cost ~1.59 GAS sysfee + ~0.003 netfee on NeoGo privnet (0.5 oracle fee + 1 GAS `gasForResponse` included).
- `web/n3.js` is a copy of `templates/n3-dapp-nep17/web/nep17.js` (address/hash conversion, amounts, NEP-21 errors); `web/pricefeed.js` holds the page logic and is unit-tested (`cd test && npm test`, 5 tests). WalletConnect isn't wired in here; copy it from `templates/n3-dapp-nep17` if the owner uses a phone wallet.

**Test:** `bash scripts/verify_oracle_page.sh` (~3 min after npm/NuGet): builds a copy of the contract with `Url = https://127.0.0.1:18766/price`, starts a NeoGo privnet with `Oracle.Enabled` + `AllowPrivateHost`, designates the node key as Oracle, deploys, and drives the page in headless Chromium with a mock NEP-21 wallet (NeoGo's public test wallet via neon-dappkit). The test serves the price itself over HTTPS (NeoGo's oracle fetches only `https://` and `neofs:`, G139; the node trusts the throwaway cert through `SSL_CERT_FILE` + `GODEBUG=x509sslcertoverrideplatform=1` on macOS, G140). Checks: no-wallet reads, non-owner, owner, network guard, cancel, a real fetch (`"12.34500000"` → 12.345), junk (`-1` → 256, old price kept), HTTP 404 → `NotFound (20)`, a server that never answers (pending state on screen, then NeoGo's `Error (255)`, G132), a JSON number (`12.5`), the request tx on chain (HALT, `CalledByEntry`, no trailing ASSERT), no console errors. Screenshots `e2e-*.png` in the work folder.
