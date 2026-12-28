# Gotchas: C# contracts: devpack, build, testing

Read this when the task involves any C# contract (the default N3 language). Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G24](../gotchas.md#g24), [G58](../gotchas.md#g58).

<a id="g3"></a>
### G3 · C#
**Gotcha:** Old guides say .NET 6/7/8, and guides from 2026 say .NET 10.

**Fix:** devpack 3.11.6 needs the **.NET 11 SDK** and `net11.0` projects (`global.json`: 11.0.100, `rollForward: latestPatch`). Moving an older project: G24.

**Confirmed:** devpack `global.json` and the NuGet packages at v3.11.6, 2026-12-29

<a id="g19"></a>
### G19 · C# testing
**Gotcha:** `Neo.SmartContract.Testing` starts from **genesis defaults**: ExecFeeFactor 30 (pico 300,000), FeePerByte 1000, StoragePrice 100,000, NEO RegisterPrice 1,000 GAS, MillisecondsPerBlock 15,000, and **every hardfork including Huyao at height 0** (like Neo-Express, G9). Gas from unit tests is then **30× the live execution cost** (template `myMethod`: 1,967,370 vs 65,579 datoshi). Also: `engine.FeeConsumed` holds the fee of the **last** call, not a running total.

**Fix:** Use test gas for *relative* comparisons, or set live values first: `engine.SetTransactionSigners(engine.CommitteeAddress); engine.Native.Policy.ExecFeeFactor = 10000; engine.Native.Policy.FeePerByte = 20; engine.Native.Policy.StoragePrice = 1000;` (the 10000 is **pico**, see G65). Real cost: Neo-Express after `neoxp policy sync MainNet`, a NeoGo privnet after three committee Policy calls (`recipes/n3-go-contract-setup.md` §7), or TestNet `invokefunction`.

**Confirmed:** 2026-11-20, `Neo.SmartContract.Testing` 3.10.2: values read from `engine.Native.Policy` / `ProtocolSettings`; fee of the same call measured at default and live policy (ratio 30.0)

<a id="g20"></a>
### G20 · C#
**Gotcha:** The devpack's own `guidance/GETTING-STARTED-GUIDE.md` recommends the NEO Blockchain Toolkit (stale, G1) and builds from a hand-edited `classlib` instead of the templates.

**Fix:** Scaffold with `dotnet new neocontract` (the template pins one matching version for framework, analyzer and `nccs`).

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
**Gotcha:** **Every `Neo.*` package and `nccs` in a project must have the same version.** Template 3.11.6 writes 3.11.6 everywhere. A project made with template **3.10.1 or 3.10.2** has packages one version behind its template (3.10.0 and 3.10.1), and with 3.10.2 the mismatch breaks the tests (G61). `dotnet new` also keeps using an older template that is already installed.

**Fix:** Install the template with `--force` and a version: `dotnet new install Neo.SmartContract.Template::3.11.6 --force`. In an existing project set **all** of these together: every `Neo.*` `PackageReference` in every `.csproj`, the `neo.compiler.csharp` version in `.config/dotnet-tools.json`, and `<TargetFramework>net11.0</TargetFramework>` (3.11.6 doesn't restore on `net10.0`, G24).

**Confirmed:** 2026-12-29 (`verify_csharp.sh`): versions in a project scaffolded from template 3.11.6 all 3.11.6, its tests pass as shipped. Templates 3.10.1 and 3.10.2: nuget.org and scaffolded projects, 2026-11-17/18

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
**Gotcha:** **In a project made with template 3.10.2 the unit tests fail** with `Could not load file or assembly 'Microsoft.VisualStudio.TestPlatform.TestFramework, Version=14.0.0.0'` (`Unable to create instance of class …SmartContractTests`), although the build succeeds. Its test project uses **MSTest 4.4.1** but references `Neo.SmartContract.Testing` **3.10.1**, which is built against **MSTest 3.9.3**.

**Fix:** Bump all `Neo.*` packages and `nccs` to **3.11.6** together, with `net11.0` (G24, G25); `Neo.SmartContract.Testing` 3.11.6 and the current test project both use MSTest 4.4.1. Generally: keep `Neo.SmartContract.Testing` and the MSTest major version in step.

**Confirmed:** 2026-11-19: fresh `dotnet new neocontract` from template 3.10.2 → build OK, tests fail; after a bump → tests pass. MSTest version read from the `.nuspec` of Testing 3.11.6; the 3.11.6 template's tests pass as shipped, 2026-12-29 (`verify_csharp.sh`)

<a id="g68"></a>
### G68 · C# testing
**Gotcha:** **Iterators returned to a test are always empty** in `Neo.SmartContract.Testing` (3.10.2 to 3.11.6): `Contract.TokensOf(owner)` / `Contract.Tokens` give an `InteropInterface` whose `IIterator.Next()` is false straight away, even when `balanceOf` is 1. Casting it straight to `IIterator` throws `InvalidCastException` (use `.GetInterface<IIterator>()`). The devpack's own NEP-11 template tests only `Assert.IsNotNull` them.

**Fix:** Unwrap the iterator **inside the VM** with a script and `Engine.Execute` (see `TokensOf` helper in `templates/n3-csharp-nep11/Gallery.UnitTests/GalleryNftTests.cs`), or assert via `ownerOf`/`balanceOf`.

**Confirmed:** 2026-11-20: 2 NFTs minted, iterator counts 0/0/0 for `tokensOf(bob)`, `tokensOf(alice)`, `tokens`; in-VM unwrap returns the right ids. Devpack test usage checked in `v3.10.2` `tests/…/Nep11ContractTests.cs`. **Re-checked 2026-12-29 on Testing 3.11.6:** probe test in a copy of the NEP-11 template, 2 NFTs minted, `balanceOf` 2, `TokensOf`/`Tokens` iterators count 0/0

<a id="g105"></a>
### G105 · C# testing
**Gotcha:** **`Nep17Tests<T>` (Neo.SmartContract.Testing 3.11.6) fails out of the box for a token that starts with no supply, and its event assert is cumulative.** The inherited `TestTransfer` asserts `Alice needs at least 5 tokens` (`Assert.IsTrue(fromBalance > 5)`), so a `neocontractnep17` token (no premint) fails it. `AssertTransferEvent(from, to, amount)` compares against **all** Transfer events since the last assert, so an unasserted mint makes the next assert fail with `Expected transfer events: [(…)]; actual: [(from: null, …), (…)]`.

**Fix:** Override it: `[TestMethod] public override void TestTransfer() { Engine.SetTransactionSigners(Alice); Contract.Mint(Alice.Account, 10 * One); AssertTransferEvent(null, Alice.Account, 10 * One); base.TestTransfer(); }`, and assert (or consume) every mint before the next `AssertTransferEvent`. That includes the Transfer of a call that **FAULTed** after raising it (e.g. a mint to a contract without `onNEP17Payment`): the test engine still lists it, though on chain a FAULTed transaction's notifications are dropped.

**Confirmed:** **Run** 2026-12-03 (`templates/n3-dapp-nep17`, `dotnet test`: both failures seen, tests pass after the fix); the first one again 2026-12-29 on Testing 3.11.6. FAULTed-call event: 2026-12-07 (`Contract_address_cannot_receive_tokens` in the same template failed with `actual: [(from: null, to: <contract>, …), (…)]` until it was consumed)

<a id="g126"></a>
### G126 · C# testing
**Gotcha:** **`Runtime.GetRandom()` gives the same numbers on every identical call in `Neo.SmartContract.Testing` 3.11.6.** The engine reuses one persisting block (same nonce) and builds an identical transaction for identical calls (same hash), and `GetRandom` is seeded from those two. Within one call successive values differ, so a contract that rolls 5 cards gets a mix, but *every* call rolls the *same* mix: a 70/25/5 rarity roll over 80 packs gave exactly 240 common / 160 rare / 0 legendary (3 commons + 2 rares per pack).

**Fix:** Before each call that should look like a new block, set `Engine.PersistingBlock.Nonce = <new value>` (a counter is fine). With that the same contract gave 290 / 94 / 16 over 400 cards. Same nonce + same call still repeats, which is handy for a determinism test. On a real chain every transaction has its own hash, so this is a test-only effect.

**Other ways to change the value (checked 2026-12-08):** a fresh signer per call also changes it (`Engine.SetTransactionSigners(TestEngine.GetNewSigner())`: the tx hash changes), while `Engine.PersistingBlock.Persist()` between two identical calls does **not** (same value twice). Probe: a `Rand() => Runtime.GetRandom()` method in a copy of the NEP-11 template, Testing 3.11.3: same signer twice → equal; new signer each → different; nonce 7 vs 8 → different; `Persist()` between → equal.

**Confirmed:** **Run** 2026-12-07 (trading-card contract, `Neo.SmartContract.Testing` 3.11.3, .NET SDK 11 + roll-forward): distribution test failed with 240/160/0, passed after setting `PersistingBlock.Nonce` per pack; `SameSeedSamePack_DifferentSeedDifferentPack` test: same nonce → same pack, 10 nonces → > 5 distinct packs. Testing 3.11.6, 2026-12-29: two identical calls equal, a new nonce different

<a id="g156"></a>
### G156 · C# testing (Neo 3.11)
**Gotcha:** **Neo 3.11 changed `IIterator.Value`.** Tests that drive the `Neo` package directly (an `ApplicationEngine` instead of `Neo.SmartContract.Testing`) and read an iterator with `iterator.Value(engine.ReferenceCounter)` stop compiling after a bump to 3.11.x: `error CS1620: Argument 1 must be passed with the 'out' keyword`. 3.11.3's signature is `StackItem Value(out int bytesDeserialized)`.

**Fix:** `iterator.Value(out _)` (or keep the count if you meter deserialisation). The contract itself needs no change for this.

**Confirmed:** **Run** 2026-12-08: Meshline's registry tests (`meshline-network/contracts` `fbcbdd3`, written for Neo 3.9.1) failed to build on nccs/Framework/Neo 3.11.3 with CS1620 at both `iterator.Value(engine.ReferenceCounter)` calls; after the one-line change all tests passed (`scripts/verify_meshline.sh` step 1). Source: neo v3.11.3 `src/Neo/SmartContract/Iterators/IIterator.cs`.

<a id="g158"></a>
### G158 · C# / security analysis
**Gotcha:** **`nccs --security-analysis` is noisy, and its silence proves nothing: it says nothing about an owner `verify`, a witness the caller chooses, or a payment callback with the wrong check.** With nccs 3.11.6:
- **False re-entrancy alarms:** every native call before a storage write is reported as "Potential Re-entrancy vulnerability", except pure StdLib methods (an allowlist). That includes `CryptoLib` and `Ledger`, which can't call any contract. `GAS`/`NEO` `transfer` and `ContractManagement` reports are real: the recipient's `onNEP17Payment` or `_deploy` runs. Locations point into the framework, not your code (e.g. `Ledger.cs:19:6`, `Storage.cs:127:10`).
- **Misses:**
  - `Verify() => Runtime.CheckWitness(GetOwner())`, which lets the owner sign as the contract.
  - `Assert(CheckWitness(anyone))` where `anyone` is a parameter: any caller passes it with their own account.
  - A payment callback that compares `CallingScriptHash` with anything at all: `Assert(CallingScriptHash != NEO.Hash)` lets every other caller in and isn't reported.
- **Finds:** a public write with no `CheckWitness`, with its result ignored, with the test the wrong way round (`if (CheckWitness(owner)) return;`), or checked in only one branch; and payment and oracle callbacks that never look at `CallingScriptHash`, including an oracle callback under another name (`Oracle.Request(…, "onPrice", …)`, when the name is a constant).
- It prints to stdout and never changes the exit code. The templates' build doesn't run it.
- **A project on nccs 3.11.3 or earlier** gets wrong advice for callbacks: correctly guarded `onNEP17Payment`/`onOracleResponse` are told to add `CheckWitness`. Don't: authorise in the request and check the caller is the Oracle (G74) or the token (G130). It also doesn't notice the test the wrong way round.

**Fix:** Run it as a second opinion and read the output: `dotnet tool run nccs <project>.csproj --security-analysis` (no `--debug` needed). Treat re-entrancy reports on read-only natives as noise. Rely on the review in `knowledge/security-review.md` and `scripts/review.py` for `verify`, owner powers, whose witness is checked and payment callers.

**Confirmed:** **Run** 2026-12-29 with nccs 3.11.6, `scripts/probes/devpack-security` (see its README):
- `Probe` (Ledger, CryptoLib and GAS before a write): three re-entrancy reports with framework locations.
- `Probe2` (both callbacks guarded): no report. `Probe3` (both unguarded): both named by the callback check. `Probe4` (`onPrice` guarded, `onRate` not): only `onRate`.
- `Probe5` (seven ways to guard a write, a wrong payment callback, an owner `Verify`): lists `badNone`, `badDropped`, `badInverted`, `badOneBranch`; nothing about `badCallerNamesWitness`, the callback or `Verify`. The same file on nccs 3.11.3 lists `badNone`, `badOneBranch` and `onNEP17Payment` (with the CheckWitness advice), and the ignored result separately.

<a id="g159"></a>
### G159 · C# / devpack security docs
**Gotcha:** **Contracts written from the devpack's security docs of 3.11.3 or earlier may contain unsafe code.** Several examples in `docs/security/`, `guidance/security-guide.md` and `guidance/PRODUCTION-DEPLOYMENT-GUIDE.md` were wrong, and the 3.11.6 docs have them right. Copies of the old ones are in existing projects, blog posts and models' training data. What to look for, and what to do instead:
- **Pause flag in a static field** (`private static bool _paused`): static fields reset every invocation (G21), so the pause does nothing. Keep it in storage, or derive from the framework's `PausableOwnable`.
- **Commit-reveal that adds the numbers:** `CryptoLib.Sha256(value + nonce)` accepts any pair with the same sum. Hash an unambiguous encoding: the 3.11.6 guide uses `StdLib.Serialize(new object[] { value, nonce })`. Off-chain that is Neo's `BinarySerializer` encoding of an `Array` of two `Integer`s (`BinarySerializer.Serialize(new Neo.VM.Types.Array(new StackItem[] { value, nonce }), ExecutionEngineLimits.Default)` in C#), then SHA-256.
- **"Secure" randomness from the block hash, tx hash and block time:** all fixed for the whole transaction, so a calling contract sees the same number and can abort. Use `Runtime.GetRandom()`; a caller can still abort in the same transaction, so valuables need commit-reveal (G126, G127).
- **A `GetRandomBytes(length)` that FAULTs above 48 bytes:** copied from the docs' development branch of 2026-12-08/09. Take the 3.11.6 version, which gives every length from 1 to 64.
- **Seconds added to `Runtime.Time`,** which is in **milliseconds**: `PROPOSAL_DURATION = 7 * 24 * 3600; // 7 days` closes the vote after about 10 minutes, and `Runtime.Time + 3600` is 3.6 s, not an hour. Multiply by 1000 and name constants with their unit (`…_MS`).

**Still true with 3.11.6:**
- **Overflow:** `int`/`long` arithmetic wraps, as in C#, unless nccs runs with `--checked`; the template csproj passes that only when `CheckForOverflowUnderflow` is `true`. `BigInteger` FAULTs past 256 bits.
- **Owner `Verify()` in the NEP-17/NEP-11 templates (by design), and `OwnableTests<T>.TestVerify`,** which asserts that `Verify` is true for the owner (it is skipped when the contract has no `verify`). The method is there so the owner can withdraw tokens held by the contract. It's fine for a token whose address holds nothing. It's dangerous when kept in a contract that holds other people's funds: the owner signs *as the contract* and can move everything (`token-standards.md` §7). The template's comments say so.

**Fix:** Look for the patterns above in existing contracts and in anything written from memory. Turn on `CheckForOverflowUnderflow` or use `BigInteger`. Use `[NoReentrant]`/`[NoReentrantMethod]` rather than a hand-made lock, on 3.11.6 (G213). Remove `Verify` from contracts that hold anything, and pin that with a test that the ABI has no `verify`. `knowledge/security-review.md` has the checked list.

**Confirmed:** **Run** 2026-12-29, nccs and Testing 3.11.6, `scripts/probes/devpack-security`:
- `DocExamples` (the old examples), 4 tests: after `Pause()` the next call still runs; a commitment to value 1, nonce 41 accepts the reveal 41, 1 (the example needs one cast to compile); two "secure" numbers in one script are equal; `int.MaxValue + 1` returns `int.MinValue` in the default build.
- `DocExamplesMerged` (the 3.11.6 examples, compared line by line with the tag `716ae20`), 5 tests: the pause blocks the next transaction until `Unpause()`; reveals of (41, 1) and (2, 40) against a commitment to (1, 41) FAULT; two `GetSecureRandom` calls in one script differ; `GetRandomBytes` returns exactly n bytes for every n from 1 to 64 and refuses 0 and 65.
- Seconds: read at the tag, `PRODUCTION-DEPLOYMENT-GUIDE.md:533` (`PROPOSAL_DURATION_MS`), `access-control-patterns.md:914` (`3_600_000UL`).
- `TestVerify`: `templates/n3-csharp-nep11` passed it with an owner `Verify`; without it, it is skipped and the ABI test passes.

<a id="g164"></a>
### G164 · C# / NeoVM integers
**Gotcha:** **Appending `0x00` to a 32-byte hash to make it a non-negative `BigInteger` FAULTs.** NeoVM integers are at most 32 bytes. `(BigInteger)(hash + (ByteString)new byte[]{0})` (or any 33-byte `ByteString` → `Integer` conversion) stops the VM: C# node `Can not convert ByteString to an integer, MaxSize of Integer is exceeded: 33/32`, NeoGo `too big: integer`. A 32-byte hash converts fine but is **negative** half the time (little-endian two's complement: 32 × `0xff` is −1), which is why people try the padding trick (e.g. randomness from a block hash or `CryptoLib.Sha256`).

**Fix:** Convert the 32 bytes and fix the sign afterwards: `BigInteger r = (BigInteger)hash % n; if (r < 0) r += n;`. Or use fewer bytes (`hash[..31]` stays within range; its top byte can still make it negative, so fix the sign anyway). `% n` has a bias toward small results that is negligible while `n` is far below 2^255; for an `n` near that size, draw again when the value falls in the uneven top range.

**Not for draws:** this only fixes the conversion. A block hash, tx hash or anything derived from them with `CryptoLib.Sha256` is known before the transaction runs, and a calling contract can read the result and abort (G159, *"Secure" randomness*). For anything of value (lotteries, loot, winners) use `Runtime.GetRandom()` with commit-reveal (G126 for its test-engine behaviour, G127 for its fee; security review §3.2, rule `N3-HASH-RANDOM`).

**Confirmed:** Hit in a test contract's draw code. Re-run 2026-12-08 with free `invokescript` on N3 TestNet: `PUSHDATA1` 32 × `0xff` + `CONVERT Integer` → HALT −1 on NSPCC (NeoGo 0.124.0) and seed1t5 (Neo 3.11.3); the same with a 33rd byte `0x00` → FAULT on both, with the messages above.

<a id="g213"></a>
### G213 · C# compiler (nccs before 3.11.6)
**Gotcha:** **C# contracts built with nccs 3.11.3 or earlier can compute wrong results from correct source, without a compiler error or warning.** Nothing in the source looks wrong, so a code review doesn't find it. Seen on 3.11.3, all right on 3.11.6:

| Source | C# gives | 3.11.3 gives |
|---|---|---|
| `Pair(Next, Next)`, where `Next` is a property whose getter changes state (a counter, a nonce) | arguments left to right: 1, 2 | **swapped: 2, 1** (method calls as arguments are fine) |
| `b.ToByteArray()` for a `byte` of 128–255, read back as a number | 200 | **−56** |
| `checked { Func<int, int> f = n => n + 1; f(int.MaxValue); }` | overflow error | **−2147483648**: the lambda ignores `checked` |
| An `AggressiveInlining` helper with a lambda that captures a local, called twice | 16 | **14** |
| A `[NoReentrantMethod]` method that throws, with the throw **caught in the same contract** | the next call gets in | **`Already entered` for good:** the lock stays in storage, so every later transaction FAULTs too |
| `int.Sign(x)` (any integer type) | −1 / 0 / 1 | FAULT `Out of stack bounds` |
| `(int)it.Value` on `Storage.Find(…, FindOptions.ValuesOnly)` | 5 | the raw `ByteString` `0x05`, not an integer |

The 3.11.6 changelog lists more of the same kind (values used before a static field is set, `NEO.UnRegisterCandidate` calling a method that doesn't exist, `string.Replace` with null, generic defaults). With `[NoReentrant]` the stuck lock closes **every** method that carries it.

**Fix:**
- **Build with 3.11.6** (packages, `nccs` and `net11.0` together, G24, G25) and re-run the tests before a MainNet deploy. Tests that run the compiled contract (`Neo.SmartContract.Testing`) catch this kind of bug; reading the source doesn't. Gas stays practically the same.
- **A contract that is already deployed:** its compiler is on chain. `getcontractstate <hash>` → `nef.compiler`, e.g. `Neo.Compiler.CSharp 3.11.3+9cc6a85…`. If it is older than 3.11.6, look in its source for the rows above. That text is written by whoever deployed: an old version is a warning, a new one is no proof. If a row applies and the contract has `update`, ship a rebuild **after the storage check below**; if it has no `update`, stop using the affected method.
- **Before you update a deployed contract, check its storage: a rebuild can make existing records unreachable.** The fix changes bytes. The key `0x20 ‖ b.ToByteArray()` for 200 is `0x20C8` when built with 3.11.3 and `0x20C800` with 3.11.6, so after the update the balance or item under that key reads as missing, and the contract may pay out or mint again (ids 0–127 are the same with both). Find every storage key, hash (commitment, order id) and stored value that goes through a row of the table. Keep the old bytes on purpose (`new byte[] { b }`), or move the records in `_deploy` when `update` is true; values stored through swapped arguments stay swapped until you correct them. Then test it: deploy the **old** NEF, write records with ids of 128 and up, update, read them all back.
- **A stuck `NoReentrant` lock** can only be cleared by an update that deletes its key: `0xFF` followed by the C# method name (`[NoReentrantMethod]` on `Guarded` → `0xFF ‖ "Guarded"`) or by `noReentrant` (`[NoReentrant]`), unless the attribute's arguments set another prefix or key.
- **Must stay on an older compiler for now:** put argument values in locals first (`var a = Next; var b = Next;`), use `BigInteger` with explicit range checks, and don't `try`/`catch` around a call to a `[NoReentrant…]` method of the same contract. A throw caught across a contract call is fine: the callee's storage changes are dropped with it, so no lock stays.
- Rule `N3-DEVPACK-OLD` (medium) reports a project that pins an older devpack, and a `.nef` that names an older compiler (pass its path: `bin/` is skipped). A version it can't read from the files (`3.11.*`, a property set elsewhere) is an info finding to check by hand.

**Confirmed:** **Run** 2026-12-29 with `scripts/probes/devpack-miscompiles/run.sh`: one source file compiled with nccs/Framework 3.11.3 and 3.11.6, both contracts run in the same Testing 3.11.6 engine; the stuck lock as two separate transactions, for both attributes and for a throw caught across a contract call, with the lock's key read from storage; an update from the 3.11.3 build to the 3.11.6 build, after which item 5 is found and item 200 isn't. Leads: neo-devpack-dotnet PRs #2517, #2418, #2479, #2476, #2416, #2442, #2516 and `CHANGELOG.md` at v3.11.6. `nef.compiler` read on TestNet from a NeoGo and a C# node.
