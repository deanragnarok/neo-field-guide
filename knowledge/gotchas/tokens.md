# Gotchas: Tokens: NEP-17, NEP-11, NEP-24 and the devpack token base classes

Read this when the task involves any token or NFT contract or client. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G30](../gotchas.md#g30), [G42](../gotchas.md#g42).

<a id="g31"></a>
### G31 · NFT
**Gotcha:** NEP-11 allows tokenIds up to 64 bytes, but the devpack's `Nep11Token` **throws above 43 bytes**. Storage keys are capped at **64 bytes** (`MaxStorageKeySize`), and the owner index key is `0x04` + 20-byte owner + tokenId.

**Fix:** Keep tokenIds ≤ 43 bytes (default `NewTokenId()` = 32-byte SHA-256). Any hand-written owner→token index has the same limit.

**Confirmed:** devpack `Nep11Token.cs` + core `ApplicationEngine.Storage.cs`, 2026-11-18

<a id="g32"></a>
### G32 · NFT
**Gotcha:** NEP-24 `royaltyInfo` shape: the spec text describes `[recipient, amount]` pairs; the devpack's `RoyaltyNep11Token` returns an array of **Maps** `{royaltyRecipient, royaltyAmount}` and supports **one recipient** only.

**Fix:** **Third convention:** the neo3-boa NEP-11 example exposes royalties as **`getRoyalties`** (GhostMarket style), not `royaltyInfo`. Marketplace/client code should accept both NEP-24 shapes and check for `getRoyalties`. Check the target marketplace before relying on either. Hand-write `royaltyInfo` if you need multiple recipients.

**Confirmed:** proposals `nep-24` + devpack source, 2026-11-18

<a id="g33"></a>
### G33 · C# tokens
**Gotcha:** Devpack token base classes use storage prefixes **`0x00`–`0x06`** (supply, balances, NFT counter/state/index, royalties). Templates use `0xff` (owner) and `0xfe` (pause). Reusing them silently corrupts token state.

**Fix:** Use your own prefixes from `0x10` upward.

**Confirmed:** devpack source, 2026-11-18

<a id="g67"></a>
### G67 · C# tokens
**Gotcha:** **`totalSupply` of devpack tokens (`Nep17Token`, `Nep11Token`) is returned as a `ByteString`, not an Integer, as soon as anything has been minted**: little-endian bytes while non-zero (NEP-17 after minting 1000.0: `ByteString "AOh2SBc="`), and **`ByteString ""`** once the supply drops back to 0. Only a token that has never minted returns Integer 0. `balanceOf` stays Integer. The devpack's `TokenContract` stores `TotalSupply` with `[Stored]`, and the getter returns the stored bytes without converting. The manifest says `Integer`, so strict clients (type-checked RPC decoding, generated bindings) can fail or misread. **Fixed in devpack 3.11.3** (NuGet 2026-12-02, #2344 "Fix stored integer property getters returning ByteString"): rebuilt contracts return Integer after mint and after burning everything. Contracts already deployed from ≤ 3.10.2 keep the old behaviour until updated, so clients should stay lenient.

**Fix:** Clients: decode Integer results leniently (`ByteString` = little-endian signed integer, empty = 0). neo-dev-kb test scripts do. Contracts that care can keep their own Integer counter.

**Confirmed:** Neo-Express 3.10.1 + devpack 3.10.2. NEP-11 2026-11-20 (`scripts/verify_csharp_nep11.sh`): `Integer 0` before mint, `ByteString ""` after mint + burn. **NEP-17 2026-11-21** (`scripts/verify_n3_e2e.sh` step 7, template `neocontractnep17`): `ByteString` 100000000000 after mint, `ByteString ""` after burning the whole supply. `Neo.SmartContract.Testing` hides it (its proxy converts). **2026-12-02, devpack 3.11.3** on Neo-Express 3.10.1: NEP-17 `Integer 100000000000` after mint, `Integer 0` after burning all (`verify_n3_e2e.sh` step 7); NEP-11 `Integer` 0 after burn (`verify_csharp_nep11.sh`). Same on Neo-Express 3.11.3, 2026-12-09 (both scripts, 2 runs)

<a id="g130"></a>
### G130 · C# tokens / escrow
**Gotcha:** **A devpack NEP-17 token that mints into its own address (escrow, vesting, treasury) FAULTs** with `Method "onNEP17Payment" with 3 parameter(s) doesn't exist`: `Nep17Token.Mint` → `PostTransfer` calls the receiver's `onNEP17Payment`, and the receiver is the token contract itself. Two dead ends: raising `OnTransfer` from your subclass to fake the event doesn't compile (CS0079, it's an event of the base class), and framework 3.11.3 has no `Runtime.Notify` (CS0117).

**Fix:** give the token an `onNEP17Payment(UInt160 from, BigInteger amount, object data)` that accepts only its own mints (`Runtime.CallingScriptHash == Runtime.ExecutingScriptHash && from is null`) and throws for anything else, so nobody can send tokens or other assets into the escrow by mistake. Also see the `verify` item in `token-standards.md` §7: a token holding funds at its own address must not have an owner `verify`.

**Confirmed:** 2026-12-07: devpack/nccs 3.11.3; the three error strings are from build and test output; the final contract mints team allocations into its own balance (HALT on Neo-Express 3.10.1) and refuses `transfer(admin → contract)` and a direct `onNEP17Payment` call (FAULT "this contract does not accept tokens", test invokes). The failing variants weren't rebuilt for a re-check.
