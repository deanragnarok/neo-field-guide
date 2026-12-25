# Recipe: Build, test and deploy a C# NEP-11 NFT collection

**Status:** ✅ Tested end to end on Neo-Express **3.11.3**, 2026-12-09: tests and all chain steps pass, `totalSupply` Integer after burn (G67), test iterators empty (G68).
**Tested on:** macOS arm64 · .NET SDK 11.0.100 (nccs with `DOTNET_ROLL_FORWARD=Major`, G24) · devpack packages + `nccs` **3.11.3** · `Neo.SmartContract.Testing` 3.11.3 · Neo.Express 3.11.3 (local tool, node `/Neo:3.11.3/`, Huyao on) · RocksDB via Homebrew
**Automated check:** `scripts/verify_csharp_nep11.sh` runs every step in a temp folder (~2–3 min).
**Starts from:** `templates/n3-csharp-nep11/`. Chain basics (install, RocksDB, wallets): `recipes/n3-neoexpress-deploy.md`.

## 1. Build and test
From a copy of the template:
```bash
dotnet build -m:1
```
```bash
dotnet test -m:1
```
Expected: `GalleryNft.nef` (2,378 bytes) in `Gallery/bin/sc/`, then `Passed! - Failed: 0, Passed: 13`.
- `-m:1` avoids the parallel-build race (G29). A first build that fails with `… already exists` passes on a rerun.
- Without a .NET 10 runtime, `export DOTNET_ROLL_FORWARD=Major` first (G24).

**Starting from the official templates instead?** `dotnet new neocontractnep11` gives one project, no tests, and demo leftovers (`MyMethod`, `"Hello"` key). Scaffold `dotnet new neocontract` from the 3.11.3 templates (keep every `Neo.*` package and `nccs` on one version, G25, G61), replace its contract with your NEP-11 code, and point `ContractArtifactsPath` in the test `.csproj` at `bin/sc/<DisplayName>.artifacts.cs` (G28).

## 2. What the tests cover (no NEP-11 test base exists, G34)
Metadata and supported standards; owner-only mint with `Transfer(null, to, 1, id)` event and stored properties; bad input; holder transfer (`ownerOf`, `balanceOf`, `tokensOf` both sides); non-holder transfer returns `false` with no state change (G30); transfer to a contract with no `onNEP11Payment` FAULTs; holder-only burn; unique ids; owner-only update; plus `OwnableTests`.
Two Testing-API traps: iterators come back empty (G68, use the in-VM unwrap helper) and `properties` keys are `ByteString`, not `string`.

## 3. Local chain
Same as `recipes/n3-neoexpress-deploy.md` §2–§4: `neoxp create`, `neoxp run -s 1`, wallets alice and bob, fund alice 1000 GAS **and bob 10 GAS** (bob signs transfers and burns), `neoxp policy sync MainNet --account genesis` (G18).

## 4. Deploy
```bash
neoxp contract deploy Gallery/bin/sc/GalleryNft.nef alice --gas 0
```
Owner = alice, the deploy tx sender (G53). Without `--gas 0`, Neo-Express 3.11.3 charges ~1.1 GAS more system fee than the deploy uses (G58). On Neo-Express 3.10.1 the deploy can report success while it FAULTs: check `neoxp contract list` and use the G58 fallback (the script does it).

## 5. Use it
`neoxp contract run GalleryNft <method> <args> -a <account>`; add `--results` to test-run a write first, because without it `contract run` sends even a FAULTing call and exits 0 (G172). A tokenId is passed as `0x<64 hex chars>` in stored byte order (the hex of the base64 value the mint returns).

Gas used at MainNet policy. **Huyao on** = Neo-Express 3.11.3 (2026-12-09), the rules MainNet and TestNet run; **Huyao off** = the prices before MainNet's fork of 2026-12-24 (measured on Neo-Express 3.10.1, Neo 3.10, which matches 3.11.3 with Huyao off, G69).

| Step | Signer | Expected | Huyao on | Huyao off |
|---|---|---|---|---|
| deploy | alice | HALT | 10.00059561 GAS used (10 GAS minimum deployment fee) | 10.00132909 |
| `mint @bob "Sunrise" "first light" "https://example.com/1.png"` | alice | HALT, stack = 32-byte tokenId | 0.00459007 GAS | 0.00800819 |
| `transfer @alice 0x<id> ""` | alice (not holder) | **HALT with `false`**, nothing moves (G30) | 0.00036648 GAS | 0.00128280 |
| `transfer @alice 0x<id> ""` | bob (holder) | HALT `true`, `ownerOf` = alice | 0.00337886 GAS | 0.00637192 |
| `burn 0x<id>` | bob (no longer holder) | FAULT `only holder` | — | — |
| `burn 0x<id>` | alice | HALT, `totalSupply` 0 | 0.00210449 GAS | 0.00486948 |

Reads (`ownerOf`, `balanceOf`, `properties`, `totalSupply`) are free via `invokefunction` over RPC (port in the `.neo-express` file, default 50012). Pass the tokenId as `{"type":"ByteArray","value":"<base64>"}`.

**Listing an owner's tokens** (`tokensOf`, `tokens`) returns an iterator, which needs iterator sessions or an in-VM unwrap. Use the tested client (✅ 2026-11-21, 3 NFTs, `--page 2`, both modes):
```bash
python3 templates/n3-rpc-iterator-client/iterate.py http://127.0.0.1:50012 0x<nft-hash> tokensOf hash160:0x<owner>
```
Public nodes differ: some cache identical requests for ~2 s, so a client that reuses one JSON-RPC `id` gets the first page every time (G70). The client uses a new id per call and its default `auto` mode falls back to an in-VM unwrap.

## 6. Show users their NFTs (the page)
Explorers won't do it: on N3 TestNet Dora's NFT tab depends on GhostMarket's TestNet API, which is gone, so it lists nothing (G196). The template has a read-only page, `templates/n3-csharp-nep11/web/` (no build step, no wallet): enter an address, or open `?owner=N…`, and it lists that address's tokens with name, description and picture.
- Set `contract` and `rpc` (a list: the page fails over between nodes, G181) in `web/config.json`, `max` (≤ 100) for how many it reads, and `neofsGateway` for `neofs:<container>/<object>` pictures. Serve `web/` over http (`python3 -m http.server -d templates/n3-csharp-nep11/web 8004`). `?config=<file>` picks another config, e.g. one with a local chain's RPC (the node must send CORS headers to a page on another origin).
- `web/nft.js` `listNfts` reads `tokensOf` inside the VM with one `invokescript` that stops after `max` ids (no RPC sessions, which most public nodes don't have, G186), then `properties` per token, each its own call.
- Chain text is shown with `textContent`. A picture loads only from `https:` or `neofs:` (through your gateway); `javascript:`/`data:`/`http:` values are listed as "picture not loaded".
- Tests: `node test/nft-test.mjs` (offline), plus `<rpc> <contract> <owner> <count>` to read a chain; `test/page-test.mjs` drives the page in headless Chromium. `scripts/verify_csharp_nep11.sh` runs both against Neo-Express with three tokens (an https picture, none, and a `javascript:` one). `nft.js` was also run against N3 TestNet with NNS as the NEP-11 contract (2026-12-16).

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `contract "GalleryNft" not found` after a "successful" deploy | neoxp 3.10.1 deploy fee bug | Upgrade Neo-Express, or the G58 fallback |
| `totalSupply` returns a `ByteString` (`""` at 0) | Contract built with devpack ≤ 3.10.2 (`[Stored]` getter returned raw bytes) | Rebuild with 3.11.3; decode leniently (G67) |
| `tokensOf` empty in unit tests but `balanceOf` is 1 | Testing iterator limitation | In-VM unwrap (G68) |
| RPC `tokensOf` returns duplicates or never ends | Same JSON-RPC `id` on every `traverseiterator` call, and the endpoint replays cached responses (G70) | New `id` per request; `iterate.py` does this |
| `KeyNotFoundException: 'name'` in tests | `properties` map keys are `ByteString` | Convert keys with `GetString()` |
| `Contract.artifacts.cs not found` | Contract renamed; artifacts are named after `DisplayName` | Fix `ContractArtifactsPath` (G28) |
| Transfer to a contract FAULTs | Receiver has no `onNEP11Payment` | Expected (NEP-26); implement it on the receiver |
