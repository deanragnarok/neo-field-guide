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

<a id="g187"></a>
### G187 · N3 tokens / NEP conformance
**Gotcha:** **The compilers check a token's manifest only for standards it declares, and none checks behaviour.** nccs 3.11.3 refuses a contract that declares NEP-17 with an unsafe `symbol`/`decimals`/`totalSupply`/`balanceOf` (`error NC3006: Incomplete or unsafe NEP standard NEP-17 implementation: balanceOf, it is not safe`), but compiles the same contract **without `[SupportedStandards]`** with no warning, and compiles a declared NEP-17 whose `transfer` **throws** on a missing witness or a low balance. NEP-17 says such a transfer **MUST return false** (only a negative amount or a malformed address may throw); a contract that calls the token and branches on the result (a router, vault or batch payer) FAULTs instead. Other MUSTs no compiler checks: `true` and exactly one `Transfer` event for an amount of 0 and for a self-transfer, `onNEP17Payment` called on a contract receiver. Old MainNet tokens break these often: [n3-conform](https://github.com/apeirs/n3-conform)'s scan of MainNet contract ids 1–1000 (3 Dec 2026) lists 87 NEP-17 and 41 NEP-11 contracts with unsafe read methods and 30 with wrong `Transfer` event types (its numbers, not re-counted here).

**Fix:**
- Inherit the devpack's `Nep17Token`/`Nep11Token` (C#) or copy `templates/n3-python-nep17/mytoken.py` (`return False` on auth and balance, `assert` only for arguments), and always declare the standard (C# `[SupportedStandards(NepStandard.Nep17)]`, NeoGo `supportedstandards:`, boa `supported_standards`, neow3j `@SupportedStandard`) so the compiler's check runs.
- Before MainNet, run `python3 scripts/review_n3.py <contract folder + built .manifest.json>` (rules `N3-TRANSFER-THROWS`, `N3-NEP-SAFE`, `N3-NEP-EVENT`, `N3-NEP-UNDECLARED`), then the behaviour probe on the deployed token (TestNet or a local chain; read-only test runs with an unsigned signer, nothing sent): `python3 scripts/probes/nep17-conform/nep17_probe.py <rpc> <token 0x…> <holder N… address>`. It checks no-witness → false, balance+1 → false, 0 and self-transfer → true + one `Transfer`, balance deltas, supply unchanged, negative → FAULT, receiver callback, 19-byte `balanceOf` → FAULT (a SHOULD). Exit 1 = a MUST failed.
- **A contract that calls a token it doesn't control can catch only some failures.** A `THROW` inside a (non-native) token's own code is caught by the caller's `try`/`catch` (TRY … ENDTRY), so treat it like `false`. An `ASSERT` (C# `ExecutionEngine.Assert`, Python `assert`) or `ABORT` stops the whole transaction and **can't be caught**.
- **A contract that holds other people's funds pays them by withdrawal (pull), not in one batch (push).** The token isn't the only thing that can stop a batch: the **receiver** can too, with GAS and NEO as well. Any transfer to a contract address runs its `onNEP17Payment`, and if that throws, asserts, aborts or burns the GAS, the whole batch FAULTs, and for GAS/NEO not even a `try`/`catch` around each transfer helps (G189). An allow-list of tokens that passed `nep17_probe.py` lowers only the token side, and only for now: a token can be updated in place (`ContractManagement.Update`, same hash) or pause and blacklist by design, so re-probe after any update and check its `update` method and owner powers (`review_n3.py` `N3-UPDATE-TRUST`). Rule `N3-BATCH-PAYOUT` flags a transfer inside a loop.
- **A dApp or script (off-chain):** test-run the transfer first (G30) and treat a FAULT like `false`.

**Confirmed:** 2026-12-11, nccs 3.11.3: `scripts/probes/nep17-conform/UnsafeNep17` (declared, unsafe getters) → 4 × NC3006, exit 1; with `[Safe]` added and `transfer` still throwing → compiles; `UndeclaredNep17` (no `[SupportedStandards]`, unsafe getters) → compiles. `nep17_probe.py` on TestNet DemoToken `0xd0f396d094bd56733ac27591fed9ce48410e8a6d` (current `templates/n3-dapp-nep17` build, devpack `Nep17Token`): 8/8 on a NeoGo node (COZ `testnet1`) and a C# node (`seed1t5`); GAS 8/8; MainNet contract id 5 `0x1302152aa39cbe37048569b17fb50e5756fc54a4` (C# compiler 3.0.0): 4 MUST failures (no-witness, balance+1 and 0 throw; self-transfer emits no `Transfer`) + 19-byte `balanceOf` returns 0, the same as n3-conform's published output for it. **Catching (2026-12-11, `invokescript` on MainNet, NeoGo `mainnet1` and C# `seed1.neo.org`):** a TRY around a call to id 5's `transfer` (it THROWs "No authorization.") HALTs in the catch block. TRY around `ASSERT` false and around `ABORT` FAULTs ("ASSERT failed" / "ASSERT is executed with false result.", "ABORT is executed."). The ASSERT and ABORT cases ran in the entry script, not inside a called contract. Both end the whole VM rather than throwing, so being in a called contract doesn't change that. The four `review_n3.py` rules: `scripts/tests/test_review.py` `test_transfer_throws_g187`, `test_nep_manifest_g187`; no finding on the Gallery and GameItems NEP-11 builds or DemoToken.

<a id="g189"></a>
### G189 · N3 tokens / payouts
**Gotcha:** **An exception in a callback that a native contract makes can't be caught by the contract that started it.** When GAS or NEO `transfer` pays a contract, the native contract calls the receiver's `onNEP17Payment`. If that callback throws (even a plain C# `throw`, Go `panic`, Python `raise`), the C# node turns it into `VMUnhandledException` when the callback's context ends (`ApplicationEngine.ContextUnloaded`, neo v3.11.3; NeoGo: "context unload callback failed: unhandled exception"), and no `try`/`catch` in the paying contract runs. `ASSERT`, `ABORT` and running out of GAS stop the transaction anyway. So a contract that pays many addresses in one transaction (dividends, refunds, prize splits, airdrops) can be stopped by **any one** receiver that is a contract: it FAULTs, nobody is paid, and if the list comes from storage, every later attempt FAULTs too until the receiver is removed. A receiver can also change behaviour later (an owner switch, or `update` in place with the same hash). The same rule covers the other native callbacks (`_deploy` called by `ContractManagement.deploy`, an oracle callback), from the source, not run.

**Fix:**
- Pay by withdrawal: record each user's share (`credit`), let each user call `withdraw` for themselves (clear the credit before the transfer, security review §2.3), as `templates/n3-go-gas-auction` does for outbid bidders. A hostile receiver then blocks only its own share. The N3↔Neo X bridge does the same for contract recipients: the payment becomes a claimable (G43, G116).
- Don't count on `try`/`catch` around `GAS.Transfer`/`NEO.Transfer` to skip a bad receiver: it doesn't. For a non-native token, a receiver's `throw` travels through the token's code and is caught like any other `throw` (from the source and the G187 run, not run with a receiver), but `ASSERT`/`ABORT`/out of GAS still aren't.
- Keep a batch only when every receiver is a fixed address you trust, and say why next to it (`review-ok: N3-BATCH-PAYOUT <why>`). **"No contract at this address today" doesn't count:** a contract's hash is worked out from the deployer, the NEF checksum and the name (`n3-core.md` §contract lifecycle, `Helper.GetContractHash`), so anyone can register an address that is empty now and deploy a blocking contract there later (from how hashes are made; not run).
- **Off-chain payouts have the same problem.** A script or agent that pays many people in **one transaction** (`neo-go wallet nep17 multitransfer`, an `n3_multicall.py` script with several transfers) FAULTs as a whole when one receiver contract rejects its payment: nobody is paid and the fees are still charged. A test run first (G30) only helps if nothing changes before the transaction is included, and a receiver can change in between. Send to contract recipients one per transaction (plain accounts can share one), or test-run each recipient alone and leave out any that FAULT. A FAULTed batch is a failed payment for every receiver in it: check its `vmstate` before sending anything again (G172), and treat a missing result as unknown, not failed (G181). This follows from the run below (a receiver FAULT ends the whole transaction); not run with `multitransfer`.
- Rule `N3-BATCH-PAYOUT` (`review_n3.py`, medium) flags a token transfer inside a loop. Security review §2.3.

**Confirmed:** 2026-12-13 with `scripts/verify_batch_payout.sh` (two runs, identical results): `scripts/probes/batch-payout` (C#, nccs 3.11.3): `Batcher` pays `[user1, HostileReceiver, user2]` 1 GAS each with `payAll` (no try), `payAllWrapped` (each transfer in try/catch) and `credit` + `withdraw`; `HostileReceiver.onNEP17Payment` accepts, THROWs, ASSERTs, ABORTs or loops. Test runs (`batch_probe.py`) on Neo-Express 3.11.3 (C# node) and a NeoGo v0.124.0 privnet, same NEFs, same results and gas on both: accept → all three paid; THROW → push and wrapped FAULT ("An unhandled exception was thrown. receiver throws"); ASSERT, ABORT, out of GAS → push and wrapped FAULT; pull → user1 and user2 get 1 GAS each in every mode. On chain (Neo-Express): the wrapped batch with a THROWing receiver FAULTed and left the batcher's 10 GAS untouched; after `credit`, bob's own `withdraw` paid him 1 GAS while the receiver still threw. Source: neo v3.11.3 `src/Neo/SmartContract/ApplicationEngine.cs` (`CallFromNativeContractAsync`, `ContextUnloaded`).

