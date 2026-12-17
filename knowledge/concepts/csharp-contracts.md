# Writing Neo N3 Contracts in C#

**Source:** `neo-project/neo-devpack-dotnet` at v3.10.2 (`master-n3`, checked 2026-11-17): templates, framework source, `docs/`, `guidance/`, `examples/`.
**Verified ✅ 2026-12-09 (macOS arm64, .NET SDK 11.0.100; nccs with `DOTNET_ROLL_FORWARD=Major`, G24):** devpack/nccs **3.11.3** templates build and their tests pass as shipped; contracts deploy, mint and transfer on **Neo-Express 3.11.3** (§7; `verify_n3_e2e.sh`, `verify_csharp_nep11.sh`, `verify_oracle_neoxp.sh`, `verify_oracle_pricefeed.sh`). Native .NET 10 SDK (no roll-forward) gave identical gas for nccs (2026-11-24); Neo-Express 3.11.3 itself needs .NET 11 (G24). Known issue: the first parallel solution build can race (G29).
**Read first:** `n3-core.md` (witness scopes, fees, contract lifecycle). **Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/csharp.md`](../gotchas/csharp.md), [`gotchas/tokens.md`](../gotchas/tokens.md), [`gotchas/n3-nodes-rpc.md`](../gotchas/n3-nodes-rpc.md).

---

## 1. Toolchain

| Piece | Package / tool | Notes |
|---|---|---|
| .NET SDK | **10.0.x** (devpack pins 10.0.400) | Target `net10.0`. Older SDKs fail. **You need a .NET 10 runtime even if a newer SDK is installed** (G24), or `DOTNET_ROLL_FORWARD=Major`. Both verified: .NET 11 + roll-forward (2026-11-17 onwards) and native SDK 10.0.404 / runtime 10.0.15 (2026-11-24, same results and gas). |
| Framework | `Neo.SmartContract.Framework` (NuGet) | Contract APIs, base classes, attributes |
| Analyzer | `Neo.SmartContract.Analyzer` (NuGet, analyzer-only) | Compile-time checks for NeoVM limits and NEP rules (diagnostic codes `NCxxxx`). **Always include it.** |
| Compiler | `Neo.Compiler.CSharp`, command **`nccs`** (dotnet tool) | C# to `.nef` + `.manifest.json` (+ debug info) |
| Templates | `Neo.SmartContract.Template` | `dotnet new` templates |
| Unit testing | `Neo.SmartContract.Testing` | In-process chain, no node needed |
| Local chain | `Neo.Express` (`neoxp`), plus `Neo.Trace`, `Neo.WorkNet`, `Neo.Debug` (`neodebug`) | `dotnet tool install Neo.Express -g` (Neo.WorkNet on NuGet is 3.10.1 and Neo.Debug isn't there: G191). **macOS needs RocksDB:** `brew install rocksdb` |

**Current version on NuGet: 3.11.3** (framework, compiler, analyzer, testing, template; NuGet and GitHub release 2026-12-02, built on Neo 3.11). The 3.11.3 template writes 3.11.3 everywhere and its tests pass as shipped. Contracts built with it deploy and run on **Neo-Express 3.11.3** (Neo 3.11.3, Huyao on), and `totalSupply` returns an Integer (G67); checked 2026-12-09 with every Neo-Express `verify_*.sh`. In an existing project made with an older template, check that every `Neo.*` package and `nccs` have the same version (G25, G61).
**Keep every Neo package on the same version** (templates use a single `NeoVersion` symbol). Mixing framework, compiler and testing versions is a common source of weird failures.

## 2. Create a project (recommended path)

```bash
dotnet --list-runtimes | grep "NETCore.App 10\."   # must show a 10.x runtime (G24)
dotnet new install Neo.SmartContract.Template::3.11.3 --force   # --force replaces a stale installed version (G25)
dotnet new neocontract -n MyContract -o ./MyContract   # contract + MSTest project wired to Neo.SmartContract.Testing
cd MyContract
# bump all Neo.* packages + nccs to the NuGet latest first (G25)
dotnet build -m:1 && dotnet test          # -m:1 avoids the parallel-build race (G29)
```

| Template | Command | Gives you |
|---|---|---|
| Solution (**start here**) | `dotnet new neocontract` | Contract project + unit-test project + local `nccs` tool manifest; artifacts flow into tests automatically |
| NEP-17 token | `dotnet new neocontractnep17` | Fungible token with owner, mint/burn, update, verify |
| NEP-11 NFT | `dotnet new neocontractnep11` | Non-fungible token |
| Oracle | `dotnet new neocontractoracle` | Oracle request/callback |
| Ownable | `dotnet new neocontractowner` | Ownership pattern |

### What `dotnet build` does
Verified NEP-17 template ABI: `_deploy`, `_initialize` (compiler-generated, G27), `balanceOf`, `burn`, `decimals`, `getOwner`, `mint`, `myMethod`, `setOwner`, `symbol`, `totalSupply`, `transfer`, `update`, `verify`, so method names **are** camelCased in the manifest.

The template `.csproj` has a **PostBuild** target that runs `dotnet tool restore` then `dotnet tool run nccs <project>`. Outputs:
- `<Name>.nef`: bytecode
- `<Name>.manifest.json`: ABI, permissions, standards
- Debug builds pass `-d Extended`, which emits debug info for NeoDebug
- `CheckForOverflowUnderflow=true` in the csproj passes `--checked`, so arithmetic overflow faults
- `ImplicitUsings` is **disabled**. Write your `using` lines explicitly.

Manual compile without the template: `dotnet tool install -g Neo.Compiler.CSharp` then `nccs MyContract.csproj`.

⚠️ The devpack's own `guidance/GETTING-STARTED-GUIDE.md` still recommends the old NEO Blockchain Toolkit (see G1), and hand-edits a `classlib` csproj. Use the templates above instead.

---

## 3. Contract anatomy

```csharp
using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System;
using System.ComponentModel;
using System.Numerics;

[DisplayName("MyContract")]                         // contract name in manifest (part of the deploy hash)
[ContractAuthor("Name", "email@example.com")]
[ContractDescription("What it does")]
[ContractVersion("1.0.0")]
[ContractSourceCode("https://github.com/...")]
[ContractPermission(Permission.Any, "onNEP17Payment")]   // which contracts/methods THIS contract may call
public class MyContract : SmartContract
{
    private const byte Prefix_Owner = 0xff;

    public delegate void OnChangedDelegate(UInt160 who, BigInteger value);
    [DisplayName("Changed")]
    public static event OnChangedDelegate OnChanged;           // ABI event, emitted by calling OnChanged(...)

    [Safe]                                                      // read-only; callable with ReadOnly flags
    public static UInt160 GetOwner() => (UInt160)Storage.Get(new[] { Prefix_Owner });

    public static void DoThing(BigInteger value)
    {
        ExecutionEngine.Assert(Runtime.CheckWitness(GetOwner()), "No authorization");
        Storage.Put("value", value);
        OnChanged(GetOwner(), value);
    }

    public static void _deploy(object data, bool update)       // NEP-29 deploy/update callback
    {
        if (update) return;
        UInt160 owner = data is null ? Runtime.Transaction.Sender : (UInt160)data;
        ExecutionEngine.Assert(owner.IsValid && owner.NotZero, "invalid owner");
        Storage.Put(new[] { Prefix_Owner }, owner);
    }

    public static void Update(ByteString nefFile, string manifest, object? data = null)   // NEP-22
    {
        ExecutionEngine.Assert(Runtime.CheckWitness(GetOwner()), "No authorization");
        ContractManagement.Update(nefFile, manifest, data);
    }
}
```

**Rules:**
- Every **`public static`** method becomes an ABI method (name is camelCased in the manifest). Keep helpers `private`.
- **Static fields are not persistent.** They're re-initialised on every invocation. Persist state in `Storage`, or use `[Stored]` properties.
- `[DisplayName]` on the class sets the manifest name. Changing it changes the deploy hash (see n3-core §3).
- `ContractPermission` is enforced by the VM: calls to contracts or methods not permitted fault. Be specific where you can.
- Calls to **native** contracts through the framework wrappers (`Oracle.Request`, `StdLib.JsonDeserialize`…) get their manifest permissions generated by nccs (narrow: that contract + method). Seen with devpack 3.10.2, 2026-11-23 (`scripts/probes/csharp-oracle`).
- Include an `Update` method from day one if you'll ever need upgrades. You can't add one later without it.
- NEP-17 contracts should **not** have a `Destroy` method (template note).

### Base classes (inherit instead of hand-writing)
| Class | Use |
|---|---|
| `SmartContract` | Plain contract |
| `Nep17Token` | Fungible token: implements `symbol`/`decimals`/`totalSupply`/`balanceOf`/`transfer`, protected `Mint`/`Burn` |
| `Nep11Token<TState>` | NFT |
| `RoyaltyNep11Token` | NFT + NEP-24 royalties |
| `TokenContract` | Shared token base |
| `Ownable`, `Ownable2Step` | Ownership; 2-step = transfer must be accepted |
| `Pausable`, `PausableOwnable`, `PausableAccessControl` | Pause switches |
| `AccessControl` | Role-based permissions |

### Attributes
| Attribute | Purpose |
|---|---|
| `[Safe]` | Method is read-only (can't write storage or notify) |
| `[SupportedStandards(NepStandard.Nep17)]` | Declares NEP support in the manifest |
| `[ContractPermission]`, `[ContractTrust]` | Manifest permissions and trusts |
| `[ManifestExtra(key, value)]`, `[ContractAuthor]`, `[ContractDescription]`, `[ContractEmail]`, `[ContractVersion]`, `[ContractSourceCode]` | Manifest metadata |
| `[NoReentrant]`, `[NoReentrantMethod]` | Reentrancy guards (storage-backed lock) |
| `[OnlyOwner(prefix=0xFF)]` | Modifier: requires the owner's witness |
| `[WhenNotPaused(prefix=0xFE)]`, `[WhenPaused]` | Modifiers tied to `Pausable` |
| `[Stored]` | Property backed by storage (key = property name, or a given prefix) |
| `[InitialValue]`, `[Hash160]`, `[PublicKey]`, `[Integer]`, `[String]`, `[ByteArray]` | Compile-time initial values for static fields (e.g. `[Hash160("N...")] static readonly UInt160 Owner = default;`) |
| `[ContractHash]` | Typed proxy for calling another contract by hash |

---

## 4. API map

**`Runtime`** (`Neo.SmartContract.Framework.Services`)
`CheckWitness(UInt160|ECPoint)` · `Transaction` (`.Sender`, `.Hash`…) · `ExecutingScriptHash` · `CallingScriptHash` · `EntryScriptHash` · `Time` (block timestamp, **milliseconds**) · `Trigger` · `Platform` · `InvocationCounter` · `GasLeft` · `AddressVersion` · `GetNetwork()` · `GetRandom()` · `Log()` · `Debug()` · `BurnGas()` · `GetNotifications()` · `CurrentSigners()` · `LoadScript()`

**Storage**
- `Storage.Get/Put/Delete/Find`: raw key-value access in the current contract's context
- `StorageMap(prefix)`: prefixed namespace with typed helpers (`GetInteger`, `GetIntegerOrZero`, `GetString`, `GetUInt160`, `GetObject`/`PutObject`, `Increase`/`Decrease`, `Find`). **Use one prefix per logical table.**
- `LocalStorageMap`: map scoped to the current call
- `Find` returns an `Iterator` and takes `FindOptions` (`KeysOnly`, `RemovePrefix`, `ValuesOnly`, `DeserializeValues`, `Backwards`…)

**Calling other contracts:** `Contract.Call(hash, "method", CallFlags.All, args…)`. Prefer a narrower flag (e.g. `CallFlags.ReadOnly`) when possible. Also `Contract.CreateStandardAccount(pubkey)` and `CreateMultisigAccount`.

**Native contract wrappers** (`Neo.SmartContract.Framework.Native`): `NEO`, `GAS`, `ContractManagement`, `Ledger`, `Policy`, `Oracle`, `StdLib` (serialisation, base58/64, itoa/atoi, JSON), `CryptoLib` (sha256, ripemd160, keccak256, murmur32, verifyWithECDsa, BLS12-381), `RoleManagement`, `Notary`, `Treasury`.

**Helpers:** `ExecutionEngine.Assert(cond, msg)` (faults the tx), `UInt160.IsValid` / `.NotZero`, `SafeMath`, `ByteString`, `Map<K,V>`, `List<T>`.

---

## 5. C# that doesn't work (or behaves differently)

**Unsupported** (from the devpack's own checklist): `unsafe`, `DateTime`/`TimeSpan`/`Convert`/`BitOperations` helpers, anonymous methods, iterator blocks (`yield`), **LINQ query syntax**, `dynamic`, **`async`/`await`**, exception filters, **local functions**, ref returns, using declarations, range operators on general arrays, `nint`/`nuint`, top-level statements, function pointers, **global usings**, extended property patterns, **list patterns**, UTF-8 string literals (`"x"u8`), file-local types, collection expressions with spread (`[..a]`), `ref readonly` params, interceptors, the new `lock` type, extension types, and the newest C# 14 items (discriminated unions, lambda default params, partial events/constructors…).

**Different semantics:**
- Integers are arbitrary-precision in the VM. The compiler emulates the declared width: `unchecked` wraps, `checked` faults. `int.MinValue / -1` always faults.
- `bool.TryParse` accepts `"1"`, `"yes"`, `"y"`, `"t"` and so on, not just true/false.
- `char`/`string` casing and letter checks are **ASCII-only**.
- `typeof`: no reflection. Don't rely on `System.Type`.
- **Lambdas capturing a `foreach` variable see the last iteration's value** (captured locals are shared). The analyzer warns `NC4063`.
- No floating point. Use `BigInteger` with fixed decimals.
- Exceptions: `throw` faults the transaction unless caught inside the same execution. `UncatchableException` can't be caught, and neither can `ExecutionEngine.Assert`/`Abort` (G187) or an exception inside a callback that a native contract makes: a receiver's `onNEP17Payment` that throws during `GAS.Transfer`/`NEO.Transfer` FAULTs the caller even inside `try`/`catch` (G189).

---

## 6. Testing with `Neo.SmartContract.Testing`

The `neocontract` template wires this up. The test project references generated artifact classes (e.g. `Neo.SmartContract.Testing.Contract`) produced by `nccs`.

Key APIs (`TestEngine`):
- `Deploy<T>(nef, manifest, data)` deploys and returns a typed proxy, so you call methods like normal C#.
- `FromHash<T>(hash)` gives a proxy for an existing contract, including natives: `engine.Native.NEO`, `engine.Native.GAS`, …
- `SetTransactionSigners(...)`: **signers satisfy `CheckWitness` without real signatures.** Test both authorised and unauthorised callers.
- `engine.Storage.Checkpoint()` / `Restore()` snapshot and roll back state.
- Watchers: `CreateFeeWatcher()` (gas used), `CreateNotificationWatcher()`, `CreateRuntimeLogWatcher()`.
- Custom mocks: override methods of other contracts.
- `EnableCoverageCapture` gives code coverage. The devpack docs also cover gas snapshots (`docs/testing/gas-snapshots.md`).
- Standard test bases exist, e.g. `OwnableTests<T>`, `Nep17Tests<T>` (`Neo.SmartContract.Testing.TestingStandards`). Inherit them to get standard-compliance tests for free.

Testing-API traps found building the NEP-11 template (2026-11-20, Testing 3.10.2):
- **Iterators come back empty** (`TokensOf`, `Tokens`): unwrap inside the VM with `Engine.Execute(script)` (G68; helper in `templates/n3-csharp-nep11`).
- **`Map` results** (`properties`) have `Neo.VM.Types.ByteString` keys and values, not `string`: `props["name"]` throws `KeyNotFoundException`. Convert with `((StackItem)kv.Key).GetString()`.
- The test project compiles `bin/sc/<ContractDisplayName>.artifacts.cs` (G28). Rename the contract and you must change `ContractArtifactsPath` in the test `.csproj`, and the proxy class becomes `Neo.SmartContract.Testing.<DisplayName>`.
- **No artifacts without `--generate-artifacts source`.** The plain template's PostBuild runs `nccs` without it, so `bin/sc/<Name>.artifacts.cs` (the typed proxy the tests compile) is never written. Add the flag to the `nccs` `Exec` line (the `neocontract` solution template already has it). Confirmed 2026-11-24 on `templates/n3-csharp-oracle-pricefeed`.
- **Tests in a subfolder of a single-project contract:** the contract `.csproj` globs every `.cs` below it, so add `<Compile Remove="MyContract.UnitTests/**" />` or the test code gets compiled into the contract.
- **Faking the caller** (oracle callbacks, NEP-17 `onNEP17Payment`, anything that checks `Runtime.CallingScriptHash`): `Engine.OnGetCallingScriptHash = (current, expected) => current == Contract.Hash ? Engine.Native.Oracle.Hash : null;` then call the method directly; reset to `null` afterwards. There is no oracle node in the test engine, so this is how to test callbacks. `OnGetEntryScriptHash` does the same for the entry hash.
- **Advancing blocks:** `Engine.PersistingBlock.Persist()` persists an empty block, so `Ledger.CurrentIndex` goes up by one (used for retry windows). `Engine.PersistingBlock.Skip(n, elapsed)` only moves the *persisting* block's index/time. **To move time** (vesting, deadlines): `Engine.PersistingBlock.Advance(TimeSpan)` (Testing 3.11.3; confirmed 2026-12-07 with a boundary test at 30 d − 1 ms / 30 d).
- Events declared as `Action<…>` get parameter names `arg1`, `arg2`… in the manifest and the generated proxy. Use a named `delegate` if clients should see real names.
- `dotnet new neocontractnep11` / `neocontractnep17` make a **single project with no tests** and leftover demo code (`MyMethod`, a `"Hello"` storage key). For tests, scaffold `neocontract` (solution) and put the token code in it, as `templates/n3-csharp-nep11` does.

⚠️ **Testing 3.11.3 (2026-12-02) is built on Neo 3.11 and runs with Huyao on** (`StrLen("e\u0301")` = 2, `Engine.Native.TemporaryStorage` exists; checked 2026-12-03, G69): test gas is post-Huyao (the `n3-core.md` table: about half of the 3.10.2 figure for contract calls), on top of the genesis fee factors below, so it differs from MainNet until MainNet's Huyao height (≈ 2026-12-24).

⚠️ **The test engine starts from genesis defaults** (confirmed 2026-11-20, Testing 3.10.2): ExecFeeFactor 30, FeePerByte 1000, StoragePrice 100,000, NEO register price 1,000 GAS, 15 s blocks, and every hardfork including Huyao active. **Gas measured in tests is 30× the live execution cost** (G19). Use tests for *relative* comparisons, or switch the engine to MainNet fees first:

```csharp
var engine = new TestEngine(true);
engine.SetTransactionSigners(engine.CommitteeAddress);
engine.Native.Policy.ExecFeeFactor = 10000;   // pico units since Faun (G65): 10000 = MainNet factor 1
engine.Native.Policy.FeePerByte = 20;
engine.Native.Policy.StoragePrice = 1000;
// ...then SetTransactionSigners(your test account), Deploy, call.
// engine.FeeConsumed.Value = fee of the LAST call only.
```

Live values change: read them with `scripts/check_live_params.py` first.

## 7. Local chain and deploy (Neo-Express)

**Run-verified ✅ 2026-12-09** (Neo.Express **3.11.3**, released 2026-12-08: Neo 3.11.3, **.NET 11** tool, G24). Full steps, expected output and gas: `../../recipes/n3-neoexpress-deploy.md`.

```bash
neoxp create
neoxp run
neoxp wallet create alice
neoxp transfer 1000 gas genesis alice
neoxp policy sync MainNet --account genesis
neoxp contract deploy ./bin/sc/MyContract.nef alice --gas 0
neoxp contract list
neoxp contract run MyContract getOwner --results
neoxp contract run MyContract doThing 42 --account alice --results   # test run only: check VM State is HALT
neoxp contract run MyContract doThing 42 --account alice             # sends; exits 0 even if it FAULTs (G172): check `neoxp show transaction <hash>`
neoxp checkpoint create before-test
```
- Run `neoxp run` in its own terminal. `checkpoint create` snapshots the chain, and `checkpoint restore` rolls back to it.
- **Deploy with `--gas 0`:** 3.11.3 pads the deploy's system fee by 0.1 GAS **plus** `--gas` (default 1 GAS), and unused system fee is burned (G58). It reports a FAULTed deploy as an error. Neo.Express 3.10.1 can print "submitted" for a deploy that FAULTed with `Insufficient GAS.`: check `contract list` there (G58 fallback).
- `contract run` takes a contract **name or hash**. `--results` = test-invoke (free). `--witness-scope` accepts only `None`, `CalledByEntry` (default) or `Global`. For custom scopes use an invocation file with `contract invoke`.
- **Run `neoxp policy sync MainNet` after creating a chain** so local fees match reality (G18; verified: ExecutionFeeFactor 30 → 1, FeePerByte 1000 → 20, StorageFeeFactor 100000 → 1000). Default local block time is 15 s; `run -s 1` gives 1 s blocks. To set one value by hand use the **old-style factor**: `neoxp policy set ExecutionFeeFactor 1 genesis` (neoxp multiplies by 10,000; 3.11.3 refuses 10000 with `requires a value between 1 and 100`, G65).
- **Time travel:** `neoxp fastfwd 1 -t 30.00:00:00` adds a block 30 days later; after it, blocks are 1 ms apart until the wall clock catches up, and `getnep17transfers` needs an explicit end time to show post-jump transfers (G128).
- Set `chain.AutoMine: true` to confirm transactions immediately on single-node chains (ignored on 4/7-node chains).
- Neo-WorkNet forks MainNet/TestNet state locally, but **not for networks past Huyao** (TestNet now, MainNet from ≈ 2026-12-24): NuGet's 3.10.1 runs pre-Huyao rules and no version can mint a block there (G191). Test calls against real state with `invokefunction` on the network itself.
- **Hardforks:** the default chain enables **all** forks at height 0, including Huyao (live on TestNet; MainNet at block 15,990,000 ≈ 2026-12-24), so local gas is lower than MainNet's until then. Set `protocol.Hardforks.HF_Huyao` in the chain file's `settings` to match MainNet (G9). Forks after Huyao can't be set there (`neoxp run` refuses); activate them with `Policy.activateHardfork` (G69).

## 8. Security checklist (condensed from `docs/security/`)
**The full review is `knowledge/security-review.md`** (with `scripts/review.py`); the devpack 3.11.3 docs behind this list have unsafe examples (G159; fixed on `master-n3`, unreleased) and `nccs --security-analysis` is noisy (G158).
- [ ] Every state-changing method checks a witness (`Runtime.CheckWitness`) or role.
- [ ] Validate all inputs: `UInt160.IsValid && NotZero`, amounts `> 0`, lengths.
- [ ] Reentrancy: update state **before** external calls (including token transfers that trigger `onNEP17Payment`), or use `[NoReentrant]`.
- [ ] `onNEP17Payment` / `onNEP11Payment`: check `Runtime.CallingScriptHash` is the token you expect. Anyone can call these methods directly.
- [ ] Oracle callbacks: check `Runtime.CallingScriptHash == Oracle.Hash`. Don't `CheckWitness(user)` there: it's false for a normal `CalledByEntry` request (G74). Authorise in the request method and store who asked. Size `gasForResponse` for the callback plus the response netfee (G72).
- [ ] Arithmetic: build with `CheckForOverflowUnderflow` or use `SafeMath`.
- [ ] Unbounded loops over storage (`Find`) can run out of gas. Paginate, or cap the getter (`max ≤ 200`) and let clients read the whole list off-chain with RPC `findstorage` over its prefix (`concepts/indexing.md` §2: key order, paging with `next`). Return a capped `List`, not the iterator: public RPCs have no sessions (G186).
- [ ] Randomness: `Runtime.GetRandom()` is deterministic per transaction and known to consensus nodes. Use commit-reveal for anything valuable.
- [ ] `Runtime.Time` is the block timestamp (ms) and can be nudged slightly by the primary node. Don't use it for tight deadlines or entropy.
- [ ] `ContractPermission` as narrow as possible. Signer scopes in client code: `CalledByEntry` / `CustomContracts`, never `Global`.
- [ ] Include `Update` (owner-gated) and decide whether a pause switch is needed **before** MainNet.
- [ ] Unit tests cover unauthorised callers, edge amounts and failure paths. Deploy and exercise on TestNet before MainNet.

## 9. Where to look
| Need | Location in `neo-devpack-dotnet` |
|---|---|
| Working examples with tests | `examples/` (HelloWorld, NEP-17, NEP-11, events, contract calls, exceptions, Faun features, inscriptions…) |
| Syntax support per C# version | `docs/csharp-syntax/csharp-*.md`, `UnsupportedFeatures.md`, `SemanticDifferences.md` |
| Analyzer diagnostics | `docs/diagnostics/catalog.md` |
| Security | `docs/security/*.md` |
| Framework source | `src/Neo.SmartContract.Framework/` |
| Templates | `src/Neo.SmartContract.Template/templates/` |
