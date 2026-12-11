# Gotchas: C# contracts: devpack, build, testing

Read this when the task involves any C# contract (the default N3 language). Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G24](../gotchas.md#g24), [G58](../gotchas.md#g58).

<a id="g3"></a>
### G3 · C#
**Gotcha:** Old guides say .NET 6/7/8.

**Fix:** devpack v3.10.x and v3.11.3 need **.NET SDK 10.0.400** or a later 10.0 patch (`global.json`, `rollForward: latestPatch`), C# 14.

**Confirmed:** devpack `global.json`, 2026-11-17; re-read at tag v3.11.3, 2026-12-09 (10.0.400, projects target `net10.0`)

<a id="g19"></a>
### G19 · C# testing
**Gotcha:** `Neo.SmartContract.Testing` starts from **genesis defaults**: ExecFeeFactor 30 (pico 300,000), FeePerByte 1000, StoragePrice 100,000, NEO RegisterPrice 1,000 GAS, MillisecondsPerBlock 15,000, and **every hardfork including Huyao at height 0** (like Neo-Express, G9). Gas from unit tests is then **30× the live execution cost** (template `myMethod`: 1,967,370 vs 65,579 datoshi). Also: `engine.FeeConsumed` holds the fee of the **last** call, not a running total.

**Fix:** Use test gas for *relative* comparisons, or set live values first: `engine.SetTransactionSigners(engine.CommitteeAddress); engine.Native.Policy.ExecFeeFactor = 10000; engine.Native.Policy.FeePerByte = 20; engine.Native.Policy.StoragePrice = 1000;` (the 10000 is **pico**, see G65). Real cost: Neo-Express after `neoxp policy sync MainNet`, a NeoGo privnet after three committee Policy calls (`recipes/n3-go-contract-setup.md` §7), or TestNet `invokefunction`.

**Confirmed:** 2026-11-20, `Neo.SmartContract.Testing` 3.10.2: values read from `engine.Native.Policy` / `ProtocolSettings`; fee of the same call measured at default and live policy (ratio 30.0)

<a id="g20"></a>
### G20 · C#
**Gotcha:** The devpack's own `guidance/GETTING-STARTED-GUIDE.md` recommends the NEO Blockchain Toolkit (stale, G1) and builds from a hand-edited `classlib` instead of the templates.

**Fix:** Scaffold with `dotnet new neocontract` (template pins one matching version for framework, analyzer and `nccs`).

**Confirmed:** devpack source, 2026-11-17.

<a id="g21"></a>
### G21 · C#
**Gotcha:** Static fields look like state but **reset on every invocation**.

**Fix:** Persist with `Storage`/`StorageMap` or `[Stored]` properties. Use static fields only for constants or compile-time values (`[Hash160]`, `[InitialValue]`).

**Confirmed:** Neo execution model

<a id="g22"></a>
### G22 · C#
**Gotcha:** Lambdas created in a `foreach` see the **last** iteration's value (captured locals are shared fields).

**Fix:** Avoid capturing the loop variable; compute eagerly. Analyzer warns `NC4063`.

**Confirmed:** devpack `SemanticDifferences.md`, 2026-11-17

<a id="g25"></a>
### G25 · C#
**Gotcha:** A project scaffolded with devpack template **3.10.1 or 3.10.2** pins the *previous* version's packages and tool: template 3.10.1 writes 3.10.0, template 3.10.2 writes 3.10.1, and with 3.10.2 the mismatch breaks the tests (G61). **Fixed in 3.11.3** (NuGet 2026-12-02): template 3.11.3 writes 3.11.3 packages and `nccs` 3.11.3.

**Fix:** After scaffolding, bump **all** `Neo.*` `PackageReference` versions in every `.csproj` **and** the `neo.compiler.csharp` version in `.config/dotnet-tools.json` to the NuGet latest, together. **Verified:** after bumping to 3.10.1, solution build, unit tests and NEP-17 build all pass.

**Confirmed:** nuget.org and a scaffolded project, 2026-11-17/18. **2026-12-02** (`NEO_VERSION=3.11.3 verify_csharp.sh`): scaffolded versions all 3.11.3

<a id="g26"></a>
### G26 · C#
**Gotcha:** NEP-17 template build warns `CS8632` (nullable annotation outside a nullable context) because its csproj doesn't enable nullable but the code uses `object?`.

**Fix:** Harmless. Add `<Nullable>enable</Nullable>` to the csproj to silence it (the solution template already passes `--nullable enable`).

**Confirmed:** NEP-17 template build, 2026-11-17

<a id="g27"></a>
### G27 · C#
**Gotcha:** The manifest ABI contains an `_initialize` method you never wrote.

**Fix:** Normal: the compiler generates it to initialise static fields. Don't call or document it as part of your API.

**Confirmed:** NEP-17 template build, 2026-11-17

<a id="g28"></a>
### G28 · C#
**Gotcha:** The `neocontract` solution template outputs `bin/sc/Contract.nef` / `Contract.manifest.json` / `Contract.artifacts.cs` / `Contract.nefdbgnfo`, named after the contract, **not** the `-n` project name. The NEP-17 template outputs `<ProjectName>.nef`.

**Fix:** Find artifacts with `find . -path '*/bin/sc/*.nef'` instead of assuming a filename.

**Confirmed:** template builds, 2026-11-17

<a id="g29"></a>
### G29 · C#
**Gotcha:** First `dotnet build` of a fresh `neocontract` solution can fail with `MSB4018: The "GenerateDepsFile" task failed unexpectedly … IOException: The process cannot access the file '…/bin/Debug/net10.0/<Name>.deps.json' because it is being used by another process`, even though `.nef`/manifest were produced. It's a parallel-build race: the contract project gets built twice at once (likely once directly and once through the test project's reference). (Also seen 2026-11-19, intermittently, on the first build after a version bump: `NuGet.targets … error : The file '…/obj/<Name>.csproj.nuget.g.props' already exists`, even with `-m:1`; a rerun passes.)

**Fix:** Build sequentially: `dotnet build -m:1` (**verified passes**), or just run `dotnet test`, which built cleanly. A retry usually passes too. Don't treat the artifacts from a "failed" build as trustworthy without a clean rebuild.

**Confirmed:** 2026-11-18 (parallel fail, `-m:1` pass)

<a id="g34"></a>
### G34 · C# testing
**Gotcha:** `Neo.SmartContract.Testing.TestingStandards` has `Nep17Tests<T>` and `OwnableTests<T>`, but **no NEP-11 test base**.

**Fix:** Write NEP-11 compliance tests by hand (`transfer` returns/events, `ownerOf`, `tokensOf`, `onNEP11Payment` to a contract). **Ready-made set:** `templates/n3-csharp-nep11` (10 tests + `OwnableTests`, 2026-11-20; see G68 for `tokensOf`).

**Confirmed:** devpack v3.10.2 tree, 2026-11-18

<a id="g61"></a>
### G61 · C# testing
**Gotcha:** **Template 3.10.2 as shipped: unit tests fail** with `Could not load file or assembly 'Microsoft.VisualStudio.TestPlatform.TestFramework, Version=14.0.0.0'` (`Unable to create instance of class …SmartContractTests`). The 3.10.2 template's test project uses **MSTest 4.4.1** but still references `Neo.SmartContract.Testing` **3.10.1**, which is built against **MSTest 3.9.3**. The build succeeds; only `dotnet test` fails. **Fixed in 3.11.3:** the 3.11.3 template as shipped passes its tests.

**Fix:** Bump all `Neo.*` packages and `nccs` to **3.11.3** together (G25); the 3.11.3 test project and `Neo.SmartContract.Testing` 3.11.3 both use MSTest 4.4.1, and the tests pass. Don't stop at 3.10.2: its template has the same mismatch. Generally: keep `Neo.SmartContract.Testing` and the MSTest major version in step.

**Confirmed:** 2026-11-19 (.NET SDK 11.0.100, roll-forward): fresh `dotnet new neocontract` → build OK, tests fail; after bump → tests pass. Dependency versions read from the two `.nuspec` files in `~/.nuget/packages/neo.smartcontract.testing/`. **2026-12-02:** template 3.11.3 as shipped → tests pass (`verify_csharp.sh` step 3)

<a id="g68"></a>
### G68 · C# testing
**Gotcha:** **Iterators returned to a test are always empty** in `Neo.SmartContract.Testing` 3.10.2: `Contract.TokensOf(owner)` / `Contract.Tokens` give an `InteropInterface` whose `IIterator.Next()` is false straight away, even when `balanceOf` is 1. Casting it straight to `IIterator` throws `InvalidCastException` (use `.GetInterface<IIterator>()`). The devpack's own NEP-11 template tests only `Assert.IsNotNull` them. **Same in Testing 3.11.3.**

**Fix:** Unwrap the iterator **inside the VM** with a script and `Engine.Execute` (see `TokensOf` helper in `templates/n3-csharp-nep11/Gallery.UnitTests/GalleryNftTests.cs`), or assert via `ownerOf`/`balanceOf`.

**Confirmed:** 2026-11-20: 2 NFTs minted, iterator counts 0/0/0 for `tokensOf(bob)`, `tokensOf(alice)`, `tokens`; in-VM unwrap returns the right ids. Devpack test usage checked in `v3.10.2` `tests/…/Nep11ContractTests.cs`. **Re-checked 2026-12-02 on Testing 3.11.3:** probe test in a copy of the NEP-11 template, 2 NFTs minted, `balanceOf` 2, `TokensOf`/`Tokens` iterators count 0/0

<a id="g105"></a>
### G105 · C# testing
**Gotcha:** **`Nep17Tests<T>` (Neo.SmartContract.Testing 3.11.3) fails out of the box for a token that starts with no supply, and its event assert is cumulative.** The inherited `TestTransfer` asserts `Alice needs at least 5 tokens` (`Assert.IsTrue(fromBalance > 5)`), so a `neocontractnep17` token (no premint) fails it. `AssertTransferEvent(from, to, amount)` compares against **all** Transfer events since the last assert, so an unasserted mint makes the next assert fail with `Expected transfer events: [(…)]; actual: [(from: null, …), (…)]`.

**Fix:** Override it: `[TestMethod] public override void TestTransfer() { Engine.SetTransactionSigners(Alice); Contract.Mint(Alice.Account, 10 * One); AssertTransferEvent(null, Alice.Account, 10 * One); base.TestTransfer(); }`, and assert (or consume) every mint before the next `AssertTransferEvent`. That includes the Transfer of a call that **FAULTed** after raising it (e.g. a mint to a contract without `onNEP17Payment`): the test engine still lists it, though on chain a FAULTed transaction's notifications are dropped.

**Confirmed:** **Run** 2026-12-03 (`templates/n3-dapp-nep17`, `dotnet test`: both failures seen, tests pass after the fix). FAULTed-call event: 2026-12-07 (`Contract_address_cannot_receive_tokens` in the same template failed with `actual: [(from: null, to: <contract>, …), (…)]` until it was consumed)

<a id="g126"></a>
### G126 · C# testing
**Gotcha:** **`Runtime.GetRandom()` gives the same numbers on every identical call in `Neo.SmartContract.Testing` 3.11.3.** The engine reuses one persisting block (same nonce) and builds an identical transaction for identical calls (same hash), and `GetRandom` is seeded from those two. Within one call successive values differ, so a contract that rolls 5 cards gets a mix, but *every* call rolls the *same* mix: a 70/25/5 rarity roll over 80 packs gave exactly 240 common / 160 rare / 0 legendary (3 commons + 2 rares per pack).

**Fix:** Before each call that should look like a new block, set `Engine.PersistingBlock.Nonce = <new value>` (a counter is fine). With that the same contract gave 290 / 94 / 16 over 400 cards. Same nonce + same call still repeats, which is handy for a determinism test. On a real chain every transaction has its own hash, so this is a test-only effect.

**Other ways to change the value (checked 2026-12-08):** a fresh signer per call also changes it (`Engine.SetTransactionSigners(TestEngine.GetNewSigner())`: the tx hash changes), while `Engine.PersistingBlock.Persist()` between two identical calls does **not** (same value twice). Probe: a `Rand() => Runtime.GetRandom()` method in a copy of the NEP-11 template, Testing 3.11.3: same signer twice → equal; new signer each → different; nonce 7 vs 8 → different; `Persist()` between → equal.

**Confirmed:** **Run** 2026-12-07 (trading-card contract, `Neo.SmartContract.Testing` 3.11.3, .NET SDK 11 + roll-forward): distribution test failed with 240/160/0, passed after setting `PersistingBlock.Nonce` per pack; `SameSeedSamePack_DifferentSeedDifferentPack` test: same nonce → same pack, 10 nonces → > 5 distinct packs

<a id="g156"></a>
### G156 · C# testing (Neo 3.11)
**Gotcha:** **Neo 3.11 changed `IIterator.Value`.** Tests that drive the `Neo` package directly (an `ApplicationEngine` instead of `Neo.SmartContract.Testing`) and read an iterator with `iterator.Value(engine.ReferenceCounter)` stop compiling after a bump to 3.11.x: `error CS1620: Argument 1 must be passed with the 'out' keyword`. 3.11.3's signature is `StackItem Value(out int bytesDeserialized)`.

**Fix:** `iterator.Value(out _)` (or keep the count if you meter deserialisation). The contract itself needs no change for this.

**Confirmed:** **Run** 2026-12-08: Meshline's registry tests (`meshline-network/contracts` `fbcbdd3`, written for Neo 3.9.1) failed to build on nccs/Framework/Neo 3.11.3 with CS1620 at both `iterator.Value(engine.ReferenceCounter)` calls; after the one-line change all tests passed (`scripts/verify_meshline.sh` step 1). Source: neo v3.11.3 `src/Neo/SmartContract/Iterators/IIterator.cs`.

<a id="g158"></a>
### G158 · C# / security analysis
**Gotcha:** **`nccs --security-analysis` is noisy and misses an owner `verify`, which lets the owner sign as the contract.** Behaviour depends on the nccs version: the latest release is **3.11.3**; fixes merged on `master-n3` (2026-12-08 and 2026-12-09) are not in a release yet.
- **False re-entrancy alarms (3.11.3 and `master-n3`):** every native call before a storage write is reported as "Potential Re-entrancy vulnerability", except pure StdLib methods (an allowlist). That includes `CryptoLib` and `Ledger`, which can't call any contract. `GAS`/`NEO` `transfer` and `ContractManagement` reports are real: the recipient's `onNEP17Payment` or `_deploy` runs. Locations point into the framework, not your code (e.g. `Ledger.cs:19:6`, `Storage.cs:115:10`). No upstream fix yet.
- **Wrong advice for callbacks (3.11.3):** callbacks that correctly check `CallingScriptHash` (`onOracleResponse`, `onNEP17Payment`) are listed under "public methods write to storage without CheckWitness verification", with the advice to add `CheckWitness`. That is wrong there: authorise in the request and check the caller is the Oracle (G74), or the token (G130). An unguarded `onOracleResponse` gets the same `CheckWitness` advice instead of a caller check.
  - **Fixed on `master-n3`** by neo-devpack-dotnet PR #2452: `onNEP17Payment`, `onNEP11Payment` and `onOracleResponse` are left out of the CheckWitness list, and the callback check now covers `onOracleResponse` ("validate the calling contract hash … the oracle contract for `onOracleResponse`").
  - **An oracle callback with another name** (whatever `Oracle.Request(…, "onPrice", …)` passes): on 3.11.3 a correctly guarded `onPrice` is told to add `CheckWitness`, and an unguarded one gets that advice instead of a caller check. **Fixed on `master-n3`** by PR #2460: both analyzers read the constant callback name from the contract's `Oracle.Request` calls, so a guarded `onPrice` gets no report and an unguarded one is named by the callback check. A callback name computed at runtime can't be read and is still checked like any public method.
- **Misses (3.11.3 and `master-n3`):** it says nothing about `Verify() => Runtime.CheckWitness(GetOwner())`, which lets the owner sign as the contract.
- **Weak checks:** any `CheckWitness` call counts as a guard, even of the wrong account; a payment callback passes if it compares `CallingScriptHash` with anything. It prints to stdout and never changes the exit code. The templates' build doesn't run it.

**Fix:** Run it as a second opinion and read the output: `dotnet tool run nccs <project>.csproj --security-analysis` (no `--debug` needed). Treat reentrancy reports on read-only natives as noise. Don't follow its `CheckWitness` advice for any callback, whatever its name. Rely on the review in `knowledge/security-review.md` and `scripts/review.py` for `verify`, owner powers and payment callers.

**Confirmed:** **Run** 2026-12-08, nccs 3.11.3 on three C# contracts (the templates' contracts, one of them with an owner `Verify`):
- `DemoToken`: 2 reentrancy (ContractManagement, Contract.Call) + "can be updated".
- `GalleryNft`, with an owner `Verify`: reentrancy on `CryptoLib`/`TokenContract` writes + "can be updated"; **nothing about `Verify`**.
- `PriceFeed`: reentrancy on `Ledger`; "write to storage without CheckWitness: onOracleResponse"; one "unbounded operation" (the parser loop); "can be updated".

Analyzer behaviour read in `src/Neo.Compiler.CSharp/SecurityAnalyzer/*.cs` at tag `v3.11.3` (`9cc6a85`).

**Run** 2026-12-09 with `scripts/probes/devpack-security` (see its README), nccs 3.11.3 and nccs built from `master-n3` `df72862d` (includes #2452; .NET SDK 10.0.404):
- `Probe` (Ledger, CryptoLib and GAS before a write): three reentrancy reports with framework locations on both versions.
- `Probe2` (both callbacks guarded): listed with CheckWitness advice on 3.11.3; nothing on `master-n3`.
- `Probe3` (both callbacks unguarded): on 3.11.3 the callback check names only `onNEP17Payment`, and both get CheckWitness advice. On `master-n3` both are named by the callback check, and neither gets CheckWitness advice.
- `Probe4` (oracle callbacks `onPrice` guarded, `onRate` unguarded): both listed with CheckWitness advice on 3.11.3 and on `df72862d`.

**Run** 2026-12-10 with nccs built from `master-n3` `ad3100b1` (includes #2460; .NET SDK 10.0.404), same probes: `Probe4` reports only `onRate`, under the callback check ("write storage without validating Runtime.CallingScriptHash"), and nothing for `onPrice`; `Probe`, `Probe2` and `Probe3` give the same output as on `df72862d` (the re-entrancy reports on read-only natives are unchanged).
- The NEP-17 project from the `master-n3` template (owner `Verify`): two reentrancy reports and "can be updated", nothing about `Verify`.

<a id="g159"></a>
### G159 · C# / devpack security docs
**Gotcha:** **The devpack's security docs (`docs/security/`, `guidance/security-guide.md`, `guidance/PRODUCTION-DEPLOYMENT-GUIDE.md`) list the right topics, but in the 3.11.3 release several code examples are unsafe or don't compile, and the token templates' owner `Verify` is not explained.** Neo core fixed the examples and comments on `master-n3` on 2026-12-08; they are not in a release yet. Check the version a developer copied from.
- **Pause flag in a static field (3.11.3):** the emergency pause in `PRODUCTION-DEPLOYMENT-GUIDE.md` keeps it in `private static bool _paused`. Static fields reset every invocation (G21), so the pause does nothing. **Fixed on `master-n3`** (PR #2453): the flag is in storage, with a pointer to the framework's `PausableOwnable`.
- **Commit-reveal (3.11.3):** `security-guide.md`'s `SecureRandomContract` doesn't compile (3 errors). With the one cast it needs, it commits to `CryptoLib.Sha256(value + nonce)` with the numbers *added*, so any pair with the same sum reveals. **Fixed on `master-n3`** (PR #2454): it compiles and hashes `StdLib.Serialize(new object[] { value, nonce })`. Off-chain, that is Neo's `BinarySerializer` encoding of an `Array` of two `Integer`s (`BinarySerializer.Serialize(new Neo.VM.Types.Array(new StackItem[] { value, nonce }), ExecutionEngineLimits.Default)` in C#, as in the probe's test), then SHA-256.
- **"Secure" randomness (3.11.3):** `runtime-and-randomness.md` builds its "secure" generator from the block hash, tx hash and block time, all fixed for the whole transaction, after listing the same inputs as insecure. A calling contract sees the same number and can abort. It never mentions `Runtime.GetRandom`. **Fixed on `master-n3`** (PR #2455): the example returns `Runtime.GetRandom()` and warns that a calling contract can abort in the same transaction.
  - That page's `GetRandomBytes(length)` (up to 64 bytes) on `master-n3` hashes each `GetRandom()` value to 32 bytes and draws a second value above 32 (PR #2461), so every length works. A copy taken from `master-n3` between PR #2455 and PR #2461 (2026-12-08/09) has only 48 bytes to give and FAULTs above 48: replace it with the current version.
- **Seconds added to `Runtime.Time` (3.11.3):** `Runtime.Time` is in **milliseconds**, but the governance example in `PRODUCTION-DEPLOYMENT-GUIDE.md` sets `PROPOSAL_DURATION = 7 * 24 * 3600; // 7 days` and ends voting at `Runtime.Time + PROPOSAL_DURATION`, so the vote closes after about 10 minutes. The multisig test in `docs/security/access-control-patterns.md` passes `Runtime.Time + 3600` as a one-hour expiry (3.6 s). Multiply seconds by 1000, and name constants with their unit (`…_MS`). **Fixed on `master-n3`** (PR #2472, merged 2026-12-11, `6d9ada8f`): `PROPOSAL_DURATION_MS = 7UL * 24 * 60 * 60 * 1000` and `blockTime + 3_600_000UL`; not in a release yet.
- **Overflow:** `int`/`long` arithmetic wraps, as in C#, unless nccs runs with `--checked`; the template csproj passes that only when `CheckForOverflowUnderflow` is `true`. In 3.11.3 the security pages only say that `BigInteger` aborts past 256 bits (true) and don't link `docs/csharp-syntax/SemanticDifferences.md`, where the wrapping is documented. Linked on `master-n3` (PR #2457).
- **Unmentioned guard:** `[NoReentrant]` / `[NoReentrantMethod]` exist in the Framework; in 3.11.3 the security pages only hand-roll guards. Linked on `master-n3` (PR #2457).
- **Owner `Verify()` in the NEP-17/NEP-11 templates (by design), and `OwnableTests<T>.TestVerify`.** The test asserts that `Verify` is true for the owner and false for others; it is skipped when the contract has no `verify`. The method is there so the owner can withdraw tokens held by the contract; the generic `neocontractowner` template and the framework's `Ownable` don't have it. It's fine for a token whose address holds nothing. It's dangerous when kept in a contract that holds other people's funds: the owner signs *as the contract* and can move everything (`token-standards.md` §7). On `master-n3` (PR #2456) the template comments, `nccs new`'s NEP-17 template, `TestVerify`'s doc comment and the access-control checklist say so; the code is unchanged.

**Fix:** Use the docs as a list of topics, not as code to copy, and check which version the developer copied from. Keep pause and other flags in storage. Keep every duration added to `Runtime.Time` in milliseconds. Hash commitments over an unambiguous encoding (serialized or concatenated bytes) plus the sender. Use `GetRandom` with commit-reveal (G126, G127). Turn on `CheckForOverflowUnderflow` or use `BigInteger`. Remove `Verify` from contracts that hold anything, and pin that with a test that the ABI has no `verify`. `knowledge/security-review.md` has the checked list.

**Confirmed:** **Source**, 2026-12-08, `neo-devpack-dotnet` tag `v3.11.3` (`9cc6a85`), each read at its line:
- `PRODUCTION-DEPLOYMENT-GUIDE.md` §Emergency Procedures (`private static bool _paused = false;`).
- `security-guide.md` (`CryptoLib.Sha256(value + nonce)`).
- `runtime-and-randomness.md` (no `GetRandom`).
- `src/Neo.SmartContract.Template/templates/neocontractnep17/Nep17Contract.csproj:20` (`CheckedArgument … --checked`).
- `src/Neo.SmartContract.Framework/Attributes/NoReentrantAttribute.cs`.
- `src/Neo.SmartContract.Testing/TestingStandards/OwnableTests.cs:101-108`.
- Seconds with `Runtime.Time`, read 2026-12-10 at `v3.11.3` and `master-n3` `ad3100b1`: `guidance/PRODUCTION-DEPLOYMENT-GUIDE.md` (`PROPOSAL_DURATION`, lines 529/556 at the tag, 533/560 on `master-n3`), `docs/security/access-control-patterns.md` (`Runtime.Time + 3600`, line 911 / 912). Fix read 2026-12-12 at `6d9ada8f` (PR #2472): `PRODUCTION-DEPLOYMENT-GUIDE.md:533,561`, `access-control-patterns.md:913`. `Runtime.Time` is milliseconds: `docs/security/runtime-and-randomness.md:42` says so itself, and G122.

**Run** for `TestVerify`: `templates/n3-csharp-nep11` passed it with the owner `Verify`, and with `Verify` removed it is skipped and the new ABI test passes.

**Run** 2026-12-08 on the 3.11.3 docs, `scripts/probes/devpack-security` (`DocExamples`), nccs and Testing 3.11.3, one test each:
- The guide's pause, verbatim: `Pause()` HALTs and the next call still runs.
- The commit-reveal, with the one cast it needs to compile: a commitment to value 1, nonce 41 accepts the reveal value 41, nonce 1.
- `GetSecureRandom`, verbatim: two calls in one script return the same number.
- `int.MaxValue + 1` returns `int.MinValue` in the default build.

**Run** 2026-12-09 on `master-n3` `df72862d` (includes #2453–#2457), `scripts/probes/devpack-security` (`DocExamplesMerged`, blocks copied verbatim by line range), nccs and Testing 3.11.3; the blocks also compile with nccs built from `df72862d`. 5/5 tests:
- Pause: the owner's `Pause()` blocks the next transaction until `Unpause()`; others can't pause.
- Commit-reveal: with the commitment computed off-chain as above, reveals (41, 1) and (2, 40) of a commitment to (1, 41) FAULT, and (1, 41) passes. `GetSecureRandom(10, 20)` stays in range over 40 calls.
- `Neo3RandomnessPatterns.GetSecureRandom`: two calls in one script differ.
- `GetRandomBytes` at `df72862d`: 8, 32 and 48 return that many bytes; 49 and 64 FAULT.

**Run** 2026-12-10 on `master-n3` `ad3100b1` (includes #2461): `DocExamplesMerged` with the randomness page copied verbatim from that commit, 5/5 tests: `GetRandomBytes` returns exactly n bytes for every n from 1 to 64, refuses 0 and 65, and the two 32-byte halves of a 64-byte result differ.

Templates from `master-n3` (`dotnet pack` of `Neo.SmartContract.Template`, installed into a separate template hive): `neocontractnep17`, `neocontractnep11` and `neocontract` (solution with 5 tests) build with nccs 3.11.3 and carry the new comments; `nccs new -t NEP17` from `df72862d` has the comment and compiles.

<a id="g164"></a>
### G164 · C# / NeoVM integers
**Gotcha:** **Appending `0x00` to a 32-byte hash to make it a non-negative `BigInteger` FAULTs.** NeoVM integers are at most 32 bytes. `(BigInteger)(hash + (ByteString)new byte[]{0})` (or any 33-byte `ByteString` → `Integer` conversion) stops the VM: C# node `Can not convert ByteString to an integer, MaxSize of Integer is exceeded: 33/32`, NeoGo `too big: integer`. A 32-byte hash converts fine but is **negative** half the time (little-endian two's complement: 32 × `0xff` is −1), which is why people try the padding trick (e.g. randomness from a block hash or `CryptoLib.Sha256`).

**Fix:** Convert the 32 bytes and fix the sign afterwards: `BigInteger r = (BigInteger)hash % n; if (r < 0) r += n;`. Or use fewer bytes (`hash[..31]` stays within range; its top byte can still make it negative, so fix the sign anyway). `% n` has a bias toward small results that is negligible while `n` is far below 2^255; for an `n` near that size, draw again when the value falls in the uneven top range.

**Not for draws:** this only fixes the conversion. A block hash, tx hash or anything derived from them with `CryptoLib.Sha256` is known before the transaction runs, and a calling contract can read the result and abort (G159, *"Secure" randomness*). For anything of value (lotteries, loot, winners) use `Runtime.GetRandom()` with commit-reveal (G126 for its test-engine behaviour, G127 for its fee; security review §3.2, rule `N3-HASH-RANDOM`).

**Confirmed:** Hit in a test contract's draw code. Re-run 2026-12-08 with free `invokescript` on N3 TestNet: `PUSHDATA1` 32 × `0xff` + `CONVERT Integer` → HALT −1 on NSPCC (NeoGo 0.124.0) and seed1t5 (Neo 3.11.3); the same with a 33rd byte `0x00` → FAULT on both, with the messages above.
