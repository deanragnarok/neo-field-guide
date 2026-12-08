# Recipe: Build, test and deploy a C# NEP-11 NFT collection

**Status:** ✅ Tested end to end on Neo-Express, 2026-12-02, devpack/Testing 3.11.3: tests and all chain steps pass, `totalSupply` Integer after burn (G67), test iterators empty (G68).
**Tested on:** macOS arm64 · .NET SDK 11.0.100 with `DOTNET_ROLL_FORWARD=Major` (G24) · devpack packages + `nccs` **3.10.2** · `Neo.SmartContract.Testing` 3.10.2 + MSTest 4.4.1 · Neo.Express 3.10.1 (local tool) · RocksDB via Homebrew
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

**Starting from the official templates instead?** `dotnet new neocontractnep11` gives one project, no tests, and demo leftovers (`MyMethod`, `"Hello"` key). Scaffold `dotnet new neocontract`, bump everything to 3.10.2 (G25, G61), replace its contract with your NEP-11 code, and point `ContractArtifactsPath` in the test `.csproj` at `bin/sc/<DisplayName>.artifacts.cs` (G28).

## 2. What the tests cover (no NEP-11 test base exists, G34)
Metadata and supported standards; owner-only mint with `Transfer(null, to, 1, id)` event and stored properties; bad input; holder transfer (`ownerOf`, `balanceOf`, `tokensOf` both sides); non-holder transfer returns `false` with no state change (G30); transfer to a contract with no `onNEP11Payment` FAULTs; holder-only burn; unique ids; owner-only update; plus `OwnableTests`.
Two Testing-API traps: iterators come back empty (G68, use the in-VM unwrap helper) and `properties` keys are `ByteString`, not `string`.

## 3. Local chain
Same as `recipes/n3-neoexpress-deploy.md` §2–§4: `neoxp create`, `neoxp run -s 1`, wallets alice and bob, fund alice 1000 GAS **and bob 10 GAS** (bob signs transfers and burns), `neoxp policy sync MainNet --account genesis` (G18).

## 4. Deploy
```bash
neoxp contract deploy Gallery/bin/sc/GalleryNft.nef alice
```
**With Neo-Express 3.10.1 this reports success but the deploy FAULTs** (G58, hit every run so far). Check `neoxp contract list`. If `GalleryNft` is missing, deploy through ContractManagement with `--gas 1` exactly as in G58 (the script does it). Owner = alice, the deploy tx sender (G53).

## 5. Use it
`neoxp contract run GalleryNft <method> <args> -a <account>`. A tokenId is passed as `0x<64 hex chars>` in stored byte order (the hex of the base64 value the mint returns).

| Step | Signer | Expected | System fee (MainNet policy) |
|---|---|---|---|
| deploy | alice | HALT | 10.00132909 GAS (10 GAS minimum deployment fee) |
| `mint @bob "Sunrise" "first light" "https://example.com/1.png"` | alice | HALT, stack = 32-byte tokenId | 0.00800819 GAS |
| `transfer @alice 0x<id> ""` | alice (not holder) | **HALT with `false`**, nothing moves (G30) | 0.00128280 GAS |
| `transfer @alice 0x<id> ""` | bob (holder) | HALT `true`, `ownerOf` = alice | 0.00637192 GAS |
| `burn 0x<id>` | bob (no longer holder) | FAULT `only holder` | — |
| `burn 0x<id>` | alice | HALT, `totalSupply` 0 | 0.00486948 GAS |

Reads (`ownerOf`, `balanceOf`, `properties`, `totalSupply`) are free via `invokefunction` over RPC (port in the `.neo-express` file, default 50012). Pass the tokenId as `{"type":"ByteArray","value":"<base64>"}`.

**Listing an owner's tokens** (`tokensOf`, `tokens`) returns an iterator, which needs iterator sessions or an in-VM unwrap. Use the tested client (✅ 2026-11-21, 3 NFTs, `--page 2`, both modes):
```bash
python3 templates/n3-rpc-iterator-client/iterate.py http://127.0.0.1:50012 0x<nft-hash> tokensOf hash160:0x<owner>
```
Public nodes differ: some cache identical requests for ~2 s, so a client that reuses one JSON-RPC `id` gets the first page every time (G70). The client uses a new id per call and its default `auto` mode falls back to an in-VM unwrap.

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `contract "GalleryNft" not found` after a "successful" deploy | neoxp 3.10.1 deploy fee bug | G58 fallback |
| `totalSupply` returns a `ByteString` (`""` at 0) | Devpack `[Stored]` property returns raw bytes after the first mint | Decode leniently (G67) |
| `tokensOf` empty in unit tests but `balanceOf` is 1 | Testing iterator limitation | In-VM unwrap (G68) |
| RPC `tokensOf` returns duplicates or never ends | Same JSON-RPC `id` on every `traverseiterator` call, and the endpoint replays cached responses (G70) | New `id` per request; `iterate.py` does this |
| `KeyNotFoundException: 'name'` in tests | `properties` map keys are `ByteString` | Convert keys with `GetString()` |
| `Contract.artifacts.cs not found` | Contract renamed; artifacts are named after `DisplayName` | Fix `ContractArtifactsPath` (G28) |
| Transfer to a contract FAULTs | Receiver has no `onNEP11Payment` | Expected (NEP-26); implement it on the receiver |
