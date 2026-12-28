# Recipe: oracle price feed with pending state and retries (C#, Neo-Express)

**Status:** ✅ Tested end to end, 2026-12-29 (`verify_oracle_pricefeed.sh`: 25 unit tests, then the chain checks).
**Tested on:** macOS arm64 · .NET SDK 11.0.100 · devpack + nccs **3.11.6** · Neo.Express **3.11.3** (node `/Neo:3.11.3/`, Huyao on).
**Web page ✅ 2026-12-29**: `bash scripts/verify_oracle_page.sh` (fee preview, RPC failover and the unknown outcome included), NeoGo v0.125.0 privnet with its oracle fetching from the test's HTTPS server, headless Chromium (Playwright 1.65.2) + mock NEP-21 wallet (neon-dappkit 1.0.0), .NET SDK 11.0.100, devpack 3.11.6, Node 24.22.3.
**Automated check:** `bash scripts/verify_oracle_pricefeed.sh` (~2 min after NuGet; no internet needed for the oracle).
**Template:** `templates/n3-csharp-oracle-pricefeed/`. Chain + `oracle enable` + `oracle response` mechanics: `recipes/n3-oracle-neoexpress.md` §2–§4 (same commands; contract name `PriceFeed`, method `requestPrice` with no arguments).

## Design (why each part is there)
| Problem | What the contract does | Gotcha |
|---|---|---|
| Answers can be lost (callback FAULT, out of gas, oracle never answers) | One pending request (nonce + block); retry allowed after `RetryAfterBlocks` | G72, G77 |
| A late answer to an old request arrives after a retry | Nonce in `userData`; callback ignores any nonce that isn't pending (`StaleResponse`) | — |
| Prices come as JSON numbers | Parse the `result` text; never `StdLib.JsonDeserialize` a decimal | G77, G55 |
| Bad data must not FAULT the callback | Unparseable → `lastCode 256` (outside 0–255, so not confused with `Error` 0xff), `RequestFailed`, pending cleared | — |
| Who may request | `CheckWitness(owner)` in `requestPrice`, not in the callback | G74 |
| Callback spoofing | `Runtime.CallingScriptHash == Oracle.Hash` | — |
| Callback gas | `gasForResponse` 1 GAS (netfee comes out of it) | G72 |

## Unit tests (no chain)
```bash
cd PriceFeed.UnitTests
```
```bash
dotnet test -m:1
```
25 tests, ~0.4 s once built: `parsePrice` (14 cases), owner-only request and update, pending + retry after 5 persisted blocks, callback only from the Oracle, price stored, late answer after a retry ignored, duplicate answer ignored, oracle error code recorded, unusable result → 256, and G77 itself (`StdLib.JsonDeserialize("[12.34]")` throws). The test engine has no oracle node, so tests call `OnOracleResponse` directly with `Engine.OnGetCallingScriptHash` set to return `Oracle.Hash` (see `csharp-contracts.md` §6). Two deliberate bugs (retry window 4, nonce check removed) each made a test fail. Needs `--generate-artifacts source` in the contract's `nccs` line, and `<Compile Remove="PriceFeed.UnitTests/**" />` so the contract build skips the tests. The response tx, its gas and witness scopes are only covered by the Neo-Express run below.

## Deploy
```bash
dotnet neoxp contract deploy bin/sc/PriceFeed.nef alice --gas 0 -i chain.neo-express
```
`_deploy` writes the owner, which is where the RPC estimate falls short; Neo-Express 3.11.3 pads it (0.1 GAS, plus `--gas`, default 1 GAS, burned: G58). **On Neo-Express 3.10.1** this deploy FAULTed while printing "submitted": check `contract list`, and if it's missing deploy through ContractManagement with a **small** pad (the pad is added to the estimate, and over 20 GAS total the node refuses it):
```bash
dotnet neoxp contract run 0xfffdc93764dbaddd97c48f252a53ea4643faa3fd deploy "file://$PWD/bin/sc/PriceFeed.nef" "$MANIFEST_PARAM" -a alice --gas 1 -i chain.neo-express
```
(`MANIFEST_PARAM` as in G58.) `contract run` exits 0 even when this FAULTs (G172), so check the vmstate (`dotnet neoxp show transaction <hash>`) or confirm with `dotnet neoxp contract list -i chain.neo-express` that `PriceFeed` is there. `scripts/verify_oracle_pricefeed.sh` falls back to this automatically.

## Measured (genesis fees, Neo-Express 3.11.3, 2026-12-09)
| Step | Result |
|---|---|
| `requestPrice` (owner) | HALT, 1.586 GAS used (incl. 0.5 oracle price + 1 GAS gasForResponse) |
| `requestPrice` (bob) | FAULT `not owner` |
| `requestPrice` while pending | FAULT `request pending` |
| Response `{"price":"12.34500000"}` | callback HALT, 0.100 GAS, price 1234500000 (Huyao off, as on MainNet before its Huyao: 0.148, measured on Neo-Express 3.10.1) |
| `{"price":12.34}` / `{"price":12}` | HALT, 1234000000 / 1200000000 |
| `{"price":"-1"}` | HALT, `RequestFailed(nonce,256)`, pending cleared |
| `{"symbol":"NEOUSDT"}` (filter matches nothing) | **Neo-Express sends no response** (`Property 'price' does not exist on JObject`); request stays pending until retry |
| Retry after 6 blocks, then one answer file | 2 response txs: old nonce → `StaleResponse`, new nonce → `PriceUpdated` (7.5 → 750000000) |
| `onOracleResponse` called by a user | FAULT `only oracle` |
| A variant that parses with `JsonDeserialize(result)[0]` | `{"price":12.34}` → callback FAULT `Decimal value is not allowed`, answer lost, pending stuck (G77) |

## On TestNet
**Run 2026-12-28** (neo-go 0.125.0, devpack 3.11.3; NSPCC NeoGo 0.125.0 and a Neo 3.11.6 node; four oracle nodes): contract `0x216d2a3d85e2f493609517805654baac5c098322`.

| Step | Cost (GAS) | Result |
|---|---|---|
| Free dry run of deploy + `requestPrice` (`scripts/probes/n3-testnet/dryrun_deploy.py`) | 0 | HALT, same figures as below on both nodes |
| `neo-go contract deploy` | 10.00061184 + 0.00074991 | `0x96ec17a4…94a3` |
| `requestPrice` | 1.10228749 + 0.00006351 (0.1 oracle price + 1 `gasForResponse`) | answer 3.0–3.4 s later, in the next block |
| Answer from `data-api.binance.vision` | paid from `gasForResponse` | `["1.38500000"]` → `PriceUpdated(3, 138500000, …)`, `0x8c43d7e3…9e50` |
| Answer from `api.binance.com` (two requests) | the same | `RequestFailed(n, 255)`: this host fails for the live oracle nodes (G212) |
| `update` to another URL | 0.03457243 | HALT |

Commands: `recipes/n3-testnet-deploy.md` §4–§5 with this contract; the request is `neo-go contract invokefunction … <hash> requestPrice -- <owner>:CalledByEntry`. The unused part of `gasForResponse` isn't refunded (G72): the callback used 0.0027 of the 1 GAS, so 0.1 GAS (the minimum) would do at today's fees. The contract keeps 1 GAS so that a fee rise doesn't lose answers; lower it if you request often.

## Web page (`web/`)
What it does and why: template README "Web page". Measured on the NeoGo privnet (2026-12-09):

| Step | Result |
|---|---|
| Fee preview before the wallet opens (G182) | "Fee about 1.5887345 GAS (system 1.58602539 + network 0.00270911)": the test run's system fee includes the oracle request price (0.5) and `gasForResponse` (1) |
| `requestPrice` from the page (NEP-21, `CalledByEntry`, no `abortOnFail`) | HALT, sysfee 1.58602539 + netfee 0.00270911 GAS, equal to the preview |
| Test run FAULTs (forced by the test's RPC proxy) | "The test run fails (…) … Not sending."; the wallet isn't asked |
| First of two RPC nodes answers 503 mid-session (G181) | reads and the next requests go through the second node |
| No node returns the app log after sending | "Outcome unknown: don't send again until the tx's ValidUntilBlock (n) has passed; tx 0x…", Request disabled; after a reload the contract's state shows the request: "Your earlier request went through" |
| The wallet sends but its answer is lost; then the stored record is deleted, or forged | "Outcome unknown: the wallet gave no transaction id…", Request disabled; after deleting or forging the record, Request still follows the chain (the lost request pending, or answered), never a fresh invitation (G181, G177) |
| Server answers `{"price":"12.34500000"}` | oracle fetched once, price 12.345 on screen within ~2 blocks |
| Server answers `{"price":"-1"}` | `RequestFailed(n, 256)`, page: "unusable result (256)", 12.345 kept |
| Server answers 404 | `NotFound (20)` |
| Server never answers (NeoGo `RequestTimeout` 5 s) | page shows "Waiting for the oracle … retry from block b+6", then `Error (255)` (G132) |
| `{"price":12.5}` (JSON number) | 12.5 (text parser, G77) |
| Contract built with `http://127.0.0.1…` | `ProtocolNotSupported (16)`, no fetch (G139) |
| Node started with only `SSL_CERT_FILE` (macOS) | `Error (255)`, `x509: certificate signed by unknown authority` (G140) |

To test your own oracle contract the same way: copy `scripts/verify_oracle_page.sh` §1 and §3 (self-signed cert with `subjectAltName=IP:127.0.0.1`, `Oracle.Enabled: true` + `AllowPrivateHost: true`, `designateAsRole(8, [node key])` signed by the committee multisig).

## Not verified
- This contract on a C# node when the filter matches nothing. The node sends **`[]` with code Success** (neo-cli 3.11.6 with the real plugin, `scripts/verify_oracle_csharp.sh`, 2026-12-28, G55), which this contract records as 256; Neo-Express refuses to answer instead.
- Multi-node oracle response netfee (MainNet), see G72.
- The page with a real wallet (NeoLine/OneGate): only the mock wallet and a local HTTPS server were used.
- MainNet's oracle nodes with this URL: make one request there before you rely on it (G212).
