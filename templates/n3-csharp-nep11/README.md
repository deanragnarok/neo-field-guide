# n3-csharp-nep11: NEP-11 NFT collection in C#

Non-divisible NEP-11 (`Nep11Token<TokenState>`): the contract owner mints tokens with `name` / `description` / `image`, holders transfer and burn them.

| Check | Result |
|---|---|
| Build (devpack **3.11.3**, `nccs` 3.11.3) | ✅ 2026-12-02 (`scripts/verify_csharp_nep11.sh`, .NET SDK 11 with `DOTNET_ROLL_FORWARD=Major`, G24) |
| `dotnet test` | ✅ 2026-12-08 (devpack 3.11.3: 11 NEP-11 tests incl. `Nobody_can_sign_as_the_contract` + 3 from `OwnableTests`; its `TestVerify` has nothing to test, as the contract has no `Verify`) |
| Neo-Express **3.11.3** (MainNet policy, Huyao on) | ✅ 2026-12-09 deploy, mint, `ownerOf`/`balanceOf`/`properties`, holder transfer, non-holder transfer → `false`, non-holder burn FAULT, holder burn |

Re-run everything: `bash scripts/verify_csharp_nep11.sh` (~2–3 min). Step by step: `recipes/n3-csharp-nep11.md`.

## Layout
```
Gallery.sln
.config/dotnet-tools.json      nccs 3.11.3 (keep in step with the packages, G25/G61)
Gallery/GalleryNft.cs          the contract
Gallery.UnitTests/             Neo.SmartContract.Testing 3.11.3 + MSTest 4.4.1
```
Built from `dotnet new neocontract` (for the test wiring), with the token code from `dotnet new neocontractnep11`, all packages and `nccs` on 3.11.3.

## Contract interface
| Method | Who | Notes |
|---|---|---|
| `symbol` `decimals` `totalSupply` `balanceOf` `ownerOf` `tokens` `tokensOf` `transfer(to, tokenId, data)` | NEP-11 | from the base class. `totalSupply` returns an Integer with devpack 3.11.3 (builds from ≤ 3.10.2 return a `ByteString`, G67) |
| `properties(tokenId)` | anyone | `{name, description, image}`. FAULTs for an unknown id |
| `mint(to, name, description, image) → tokenId` | owner | 32-byte SHA-256 ids (limit 43 bytes, G31). Name 1–64 chars |
| `burn(tokenId)` | holder | the base `Burn` has no auth check, so this wrapper adds one |
| `getOwner` `setOwner` `update` | owner | owner = deploy tx sender, or the Hash160 passed as deploy `data` (G53). **No `verify`** (removed 2026-12-08 after a security review: `Verify() => CheckWitness(owner)` let the owner sign as the contract; test `Nobody_can_sign_as_the_contract`) |

Storage: base prefixes `0x00`–`0x04`, owner at `0xff` (G33).

## Making it yours
1. Rename `[DisplayName("GalleryNft")]` and `Symbol`. **Also change `ContractArtifactsPath` in `Gallery.UnitTests.csproj`** to `bin/sc/<NewName>.artifacts.cs` and the `Neo.SmartContract.Testing.GalleryNft` references in the tests (G28).
2. Add fields to `TokenState` and return them from `properties`. Use the NEP-11 metadata keys (`name`, `description`, `image`, `tokenURI`).
3. Royalties: inherit `RoyaltyNep11Token<TokenState>` instead (see `knowledge/concepts/token-standards.md` §3, G32).

## Test notes
- `TokensOf` in the tests unwraps the iterator **inside the VM**, because iterators returned to the test are empty (G68).
- `Properties` comes back with `Neo.VM.Types.ByteString` keys; the `Props` helper converts them to strings.
- Gas from these tests is at genesis fees, 30× live (G19).
