# Neo N3 Token Standards: NEP-17, NEP-11, NEP-24, NEP-26/27

**Sources:** `neo-project/proposals` master (2026-05-21): `nep-17`, `nep-11`, `nep-24`, `nep-26`, `nep-27`. `neo-devpack-dotnet` v3.10.2 source: `Nep17Token.cs`, `Nep11Token.cs`, `RoyaltyNep11Token.cs`, `TokenContract.cs`, templates. `neo-project/neo` v3.10.2: `ApplicationEngine.Runtime.cs`, `ApplicationEngine.Storage.cs`.
**Checked:** 2026-11-18. **Build-verified:** NEP-17: `templates/n3-dapp-nep17` (contract + `Nep17Tests<T>`); NEP-11: `templates/n3-csharp-nep11` and `recipes/n3-csharp-nep11.md` (devpack 3.11.3, run on Neo-Express).
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/tokens.md`](../gotchas/tokens.md).
**Neo X tokens** are plain ERC-20/721/1155: see [`neox-core.md`](neox-core.md), `templates/neox-foundry-erc20` and `templates/neox-foundry-erc721`.

---

## 1. NEP-17: fungible tokens

| Method | Safe | Params → return | Rules |
|---|---|---|---|
| `symbol` | ✓ | → String | ASCII, no whitespace, uppercase recommended, 3–8 chars. **Must never change.** |
| `decimals` | ✓ | → Integer | Must never change |
| `totalSupply` | ✓ | → Integer | |
| `balanceOf` | ✓ | `account: Hash160` → Integer | Must return 0 for unused addresses. Should throw if not 20 bytes. |
| `transfer` | ✗ | `from: Hash160, to: Hash160, amount: Integer, data: Any` → **Boolean** | See below |

**Event:** `Transfer(from: Hash160, to: Hash160, amount: Integer)`. **Mint** = `from` is `null`; **burn** = `to` is `null`. It must fire on zero-amount and self-transfers too.

### `transfer` rules (from the spec)
1. `from`/`to` must be 20 bytes and `amount ≥ 0`, otherwise **throw**.
2. Authorisation: if `from` is the calling contract, allow; otherwise `CheckWitness(from)`. If not authorised, **return `false`** (don't throw).
3. Insufficient balance: **return `false`**.
4. On success: fire `Transfer`, return `true`. This includes `amount == 0` and `from == to`.
5. If `to` is a deployed contract, call **`to.onNEP17Payment(from, amount, data)` after** firing the event. The receiver can `ABORT` to reject. If it doesn't implement the method, the call fails and **the whole transfer reverts**.

No compiler checks rules 2–4 (nccs checks only the manifest, and only when the standard is declared; G187). Check a hand-written token with `scripts/review_n3.py` and, once deployed, `scripts/probes/nep17-conform/nep17_probe.py` (read-only test runs).

> In N3, `Runtime.CheckWitness(hash)` returns `true` when `hash == CallingScriptHash` (core `CheckWitnessInternal`). So a single `CheckWitness(from)` covers both "caller is the contract" and "account signed". The devpack's `Nep17Token.Transfer` relies on this.

### ⚠️ `false` is not a failure the chain sees
A `transfer` that returns `false` still **HALTs**: the transaction succeeds, fees are spent, nothing moves.
- **Client code** must check the returned stack value is `true`, not just the VM state `HALT`.
- **Contract code** calling another token must assert the result:
  ```csharp
  bool ok = (bool)Contract.Call(token, "transfer", CallFlags.All, Runtime.ExecutingScriptHash, to, amount, data);
  ExecutionEngine.Assert(ok, "transfer failed");
  // native tokens have typed wrappers: ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, to, amount, data), "...");
  ```

---

## 2. NEP-11: non-fungible tokens

`decimals()` decides the variant: **0 = non-divisible** (normal NFTs), **>0 = divisible** (fractional ownership).

| Method | Safe | Variant | Params → return |
|---|---|---|---|
| `symbol`, `decimals`, `totalSupply` | ✓ | both | as NEP-17 |
| `balanceOf` | ✓ | non-divisible | `owner` → Integer (number of NFTs) |
| `balanceOf` | ✓ | divisible | `owner, tokenId` → Integer |
| `tokensOf` | ✓ | both | `owner` → **Iterator** of tokenIds |
| `transfer` | ✗ | **non-divisible** | `to, tokenId, data` → Boolean (**no `from`**: the current owner must witness) |
| `transfer` | ✗ | divisible | `from, to, amount, tokenId, data` → Boolean |
| `ownerOf` | ✓ | non-divisible | `tokenId` → Hash160 |
| `ownerOf` | ✓ | divisible | `tokenId` → **Iterator** of co-owners |
| `tokens` | ✓ | optional | → Iterator of all tokenIds |
| `properties` | ✓ | optional | `tokenId` → Map (metadata) |

**Reading iterator results from a client** (`tokensOf`, `tokens`, divisible `ownerOf`): over RPC they come back as an iterator `session` + `id` that you page with `traverseiterator`, or inline, depending on the node: most public nodes have sessions off and inline only the first 100 items (`truncated`, G186); some public endpoints cache identical requests for ~2 s, so send a new JSON-RPC `id` on every `traverseiterator` call or every page looks like the first (G70). Use `templates/n3-rpc-iterator-client/iterate.py` (sessions, falling back to an in-VM read in windows).

**Event:** `Transfer(from, to, amount, tokenId)`. Mint/burn use `null` like NEP-17. For non-divisible, `amount` is 1.
**Receiver:** contracts must implement `onNEP11Payment(from, amount, tokenId, data)` or **NFT transfers to them fail**.
**Token IDs:** the spec allows ByteString ≤ 64 bytes, **but see the 43-byte limit below**.

### `properties` metadata (NEO NFT Metadata JSON Schema)
Required: `name`. Optional: `description`, `image` (URI; 320–1080 px wide, aspect 1.91:1 to 4:5 suggested), `tokenURI` (RFC 3986). Marketplaces and wallets read these keys, so use exactly these names.

### ⚠️ Token ID length: 43 bytes in practice
The devpack's `Nep11Token` **throws for tokenIds over 43 bytes**, even though NEP-11 says 64. That's because it indexes `[0x04][owner 20 bytes][tokenId]`, and **N3 storage keys are capped at 64 bytes** (`MaxStorageKeySize`): 1 + 20 + 43 = 64. Any contract that indexes tokens by owner hits the same ceiling. **Keep tokenIds ≤ 43 bytes.** The default `NewTokenId()` returns a 32-byte SHA-256, which fits.

---

## 3. NEP-24: NFT royalties (optional, on top of NEP-11)

`royaltyInfo(tokenId: ByteString, royaltyToken: Hash160, salePrice: Integer) → Array` (safe)
- Returns one entry per recipient with `royaltyRecipient` (Hash160) and `royaltyAmount` (Integer).
- **`royaltyAmount` is an absolute amount, not a percentage**, in the same token as the sale.
- For secondary sales only, not minting or the first sale.
- **Marketplaces** pay in the same token as `salePrice` and **must emit `RoyaltiesTransferred` once per recipient** after paying.

### ⚠️ Spec vs devpack shape
- The spec text describes each entry as a 2-element array `[recipient, amount]`. The devpack's `RoyaltyNep11Token.RoyaltyInfo` returns an array of **Maps** `{ "royaltyRecipient": …, "royaltyAmount": … }`.
- The devpack also supports **only one recipient** (default or per-token), in basis points (`RoyaltyDenominator = 10000`).
- **Marketplace/client code should accept both shapes.** Check which one the target marketplace expects before writing a royalty-paying contract.

---

## 4. NEP-26 / NEP-27: receiver callbacks

| Standard | Callback | Called when |
|---|---|---|
| NEP-27 | `onNEP17Payment(from: Hash160, amount: Integer, data: Any)` | A NEP-17 token (including NEO and GAS) is sent to a contract |
| NEP-26 | `onNEP11Payment(from: Hash160, amount: Integer, tokenId: ByteString, data: Any)` | A NEP-11 token is sent to a contract |

**Security: these methods are public.** Anyone can call them directly with fake arguments. **Always check `Runtime.CallingScriptHash`** is a token you accept:
```csharp
public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
{
    ExecutionEngine.Assert(Runtime.CallingScriptHash == GAS.Hash, "only GAS accepted");
    ExecutionEngine.Assert(amount > 0, "amount must be positive");
    // credit `from` with `amount` here
}
```
- `data` carries caller intent (e.g. which order to fill). Validate its type and contents.
- Reentrancy: the callback runs *inside* the sender's `transfer`, after balances move. Update your own state before making further external calls.
- `from` is **null** when the token is minted to you (e.g. GAS claimed by a contract that holds NEO). Refuse or handle it.
- **Paying people back (refunds, outbid bids): credit and let them withdraw** rather than transferring inside someone else's payment. A transfer to a contract calls its `onNEP17Payment`, which can ABORT, and then your whole callback FAULTs: one hostile receiver could block every later payment. Clear the credit before the transfer and check the transfer's `bool` (G30). *Design reasoning, not run as an attack;* the pull version is run in `templates/n3-go-gas-auction` (2026-12-06).
- Testing a payment end to end with `neo-go`: `TO=$(python3 scripts/n3_contract.py address <rpc> <contract>)`, then `neo-go wallet nep17 transfer … --to "$TO" --token GAS --amount 2`, then `python3 scripts/n3_contract.py check-event <rpc> <txid> <contract> <YourEvent>`. Never type or convert the contract's address yourself (G71, G141). `nep17 transfer` won't send a transfer that your callback rejects (G112).

---

## 5. Building tokens in C# (devpack base classes)

### NEP-17
```csharp
[DisplayName("MyToken")]
[ContractPermission(Permission.Any, "onNEP17Payment")]   // needed so transfer can call receivers
[SupportedStandards(NepStandard.Nep17)]
public class MyToken : Nep17Token
{
    public override string Symbol { [Safe] get => "MYT"; }
    public override byte Decimals { [Safe] get => 8; }
    // add: owner storage (prefix 0xff), _deploy, owner-gated Mint/Burn wrappers calling Nep17Token.Mint/Burn, Update, Verify
}
```
Start from `dotnet new neocontractnep17`. It already has owner, mint, burn, update and verify wired (ABI verified in the recipe). **Remove its `Verify() => IsOwner()`** unless you need the contract to sign for itself (checklist below); `templates/n3-dapp-nep17` does, with a test.

What the base class gives you:
- `Transfer` (spec rules above), `BalanceOf`, `TotalSupply` (`[Stored]` at prefix `0x00`), `OnTransfer` event
- `protected Mint(account, amount)` / `Burn(account, amount)`, which fire `Transfer` with `null`
- `PostTransfer` calls `onNEP17Payment` on contract receivers with `CallFlags.All`

### NEP-11
```csharp
public class TokenState : Nep11TokenState { public string Description; public string Image; }   // Owner + Name come from the base

[DisplayName("MyNFT")]
[ContractPermission(Permission.Any, Method.OnNEP11Payment)]
[SupportedStandards(NepStandard.Nep11)]
public class MyNFT : Nep11Token<TokenState>
{
    public override string Symbol { [Safe] get => "MNFT"; }
    // owner-gated: ByteString id = NewTokenId(); Mint(id, new TokenState { Owner = to, Name = ..., ... });
    // override Properties(tokenId) to return name/description/image/tokenURI
}
```
- The base gives `Decimals => 0` (sealed, so **non-divisible only**), `OwnerOf`, `Tokens`, `TokensOf`, `Transfer(to, tokenId, data)`, `Properties` (returns `name` only by default), `NewTokenId()` (sequential counter → SHA-256), `Mint`, `Burn`.
- **The base `Burn(tokenId)` does no authorisation check.** Wrap it: `ExecutionEngine.Assert(Runtime.CheckWitness(OwnerOf(tokenId)), "only holder")`.
- **Tested starting point:** `templates/n3-csharp-nep11` (owner mint with name/description/image, holder transfer/burn, 13 unit tests, Neo-Express run) and `recipes/n3-csharp-nep11.md`. Cost at MainNet policy (2026-11-20): deploy ≈ 10.0013 GAS, mint ≈ 0.0080, transfer ≈ 0.0064, burn ≈ 0.0049 GAS (system fee).
- With the devpack base classes, `totalSupply` comes back as a **`ByteString`** (little-endian, `""` = 0) once anything has been minted, not an Integer (G67, NEP-17 and NEP-11 confirmed). Decode Integer results leniently.
- For **divisible** NFTs, write the contract by hand. There's no base class.
- For royalties, inherit **`RoyaltyNep11Token<TokenState>`** and call `SetDefaultRoyalty(recipient, basisPoints)` / `SetTokenRoyalty(...)` from owner-gated methods.

### ⚠️ Reserved storage prefixes
The base classes use these storage prefixes. **Don't reuse them for your own data:**

| Prefix | Used by |
|---|---|
| `0x00` | `TotalSupply` |
| `0x01` | balances (`TokenContract`) |
| `0x02` | NFT id counter |
| `0x03` | NFT token state |
| `0x04` | NFT owner → token index |
| `0x05`, `0x06` | royalties (default, per-token) |

Templates use `0xff` for owner (and `0xfe` for pause, per the `WhenNotPaused` default). Pick your own prefixes from `0x10` up.

---

## 6. Calling tokens from client code (any SDK)

- **Read:** test-invoke `balanceOf`/`symbol`/`decimals`. These are free and need no signer.
- **Transfer:**
  1. Build `transfer(from, to, amount, data)` with signer `from`, scope **`CalledByEntry`**. That's enough when your script calls the token directly.
  2. Test-invoke first and check the returned **stack value is `true`**. Use `gasconsumed` as the system fee.
  3. Send, then confirm via the application log: VM state `HALT`, **stack `true`**, and a `Transfer` notification from the token's hash.
- **Amounts are integers** in the smallest unit: `display × 10^decimals`. GAS has 8 decimals; NEO has 0.
- **Indexing:** treat `Transfer` with `from == null` as mint and `to == null` as burn. Never infer balances from your own counting alone. Call `balanceOf`.
- **NEO and GAS are NEP-17 tokens.** Use the same calls with the native hashes (`n3-core.md` §7).
- **Showing a user their NFTs:** read them in your own page, don't link to an explorer. `tokensOf(owner)` is an iterator that most public nodes can't page by session, so read it inside the VM with a cap, then `properties` per token (`templates/n3-csharp-nep11/web/nft.js`, G186). On N3 TestNet Dora lists no NFTs at all; on Neo X link to Blockscout's `/token/<contract>/instance/<id>` page, not the address (G196).

## 7. Security checklist for tokens
The whole-project review is `knowledge/security-review.md` (`python3 scripts/review.py <project>` checks the items below that can be automated). Also: **owners shouldn't be able to burn holders' tokens** (the devpack template's `Burn(account, amount)` is owner-gated; `templates/n3-dapp-nep17` and `n3-python-nep17` now let holders burn only their own).
- [ ] Mint/Burn wrappers are owner- or role-gated (`CheckWitness`).
- [ ] `symbol`/`decimals` are constants.
- [ ] `ContractPermission` allows `onNEP17Payment` / `onNEP11Payment` (or transfers to contracts fault).
- [ ] Receivers check `CallingScriptHash`.
- [ ] Contracts that call `transfer` assert the boolean result.
- [ ] **A contract that pays many users (dividends, refunds, prizes) lets each user withdraw (pull)** instead of paying them in one loop: one receiver contract whose `onNEP17Payment` throws or asserts FAULTs the whole batch, and `try`/`catch` can't stop it for GAS/NEO (G189, rule `N3-BATCH-PAYOUT`).
- [ ] **A contract that holds tokens at its own address (escrow, vesting, pools) has no owner `verify`** (and no owner `update`, or a timelock on it). `Verify() => IsOwner()`, as in the devpack NEP-17 template, lets the owner witness *as the contract* and `transfer` its balance out (checked against the template source, 2026-12-07). `templates/n3-dapp-nep17` has no `verify` (test: no `verify` in the ABI, and `invokecontractverify` with the owner as signer → "Invalid verification function" on NeoGo 0.124.0). Its TestNet deployment `0xd6df…d446` is a build with the owner verify (→ `true`), but it can't receive and holds no tokens. **Don't test this with a test run:** `invokefunction`/`testinvokefunction` and `Neo.SmartContract.Testing` treat every listed signer as witnessed without running `verify` (seen: `GAS.transfer(contract → Alice)` with the contract as signer returned `true` on a contract with no `verify`). Check the ABI, `invokecontractverify`, or send a real tx. Minting into its own address needs an `onNEP17Payment` (G130).
- [ ] No storage prefix collisions with `0x00–0x06`.
- [ ] NFT tokenIds ≤ 43 bytes.
- [ ] Unit tests: for NEP-17, inherit `Nep17Tests<T>` (and `OwnableTests<T>` if ownable) from `Neo.SmartContract.Testing.TestingStandards` for standard-compliance tests. **There's no NEP-11 test base** (checked v3.10.2), so write NEP-11 compliance tests by hand. Always add unauthorised-caller and zero-amount cases.
