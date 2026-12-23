# Writing Neo N3 Contracts in Go (NeoGo) and Java (neow3j)

**Sources:** `nspcc-dev/neo-go` (release **v0.124.0**, 2026-12-02; scripts re-run on **v0.125.0**, 2026-12-24): `docs/compiler.md`, `examples/`, `pkg/neotest`, `pkg/interop`, `pkg/config/hardfork.go`. `neow3j/neow3j` (release **3.25.1**): README, `devpack/` annotations and contracts, `devpack-test`, `test-tools`, `gradle-plugin`. `bane-labs/bridge-neo-contracts` (a real neow3j project).
**Checked:** 2026-11-18. **Go part compile- and test-verified ✅ 2026-11-19** (NeoGo v0.123.0, Go 1.27.4): `templates/n3-go-starter`, `recipes/n3-go-contract-setup.md`, `scripts/verify_go.sh` (see G51, G52). **Run on a NeoGo single-node privnet ✅ 2026-11-22** (`scripts/verify_go_privnet.sh`, recipe §7; G71: NeoGo's BE/LE naming). **Java part compile- and run-verified ✅ 2026-11-19** (neow3j 3.24.2, Gradle 9.9.1, openjdk 21): `templates/n3-java-starter`, `recipes/n3-java-contract-setup.md`, `scripts/verify_java.sh`, deployed and called on Neo-Express. `devpack-test` (Docker) unit tests ✅ 2026-12-05 (G120, G121).
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/go.md`](../gotchas/go.md), [`gotchas/java.md`](../gotchas/java.md).

---

# Part A: Go (NeoGo)

## A1. Toolchain
- **NeoGo CLI** (`neo-go`, from GitHub releases, `make build`, or **`go install github.com/nspcc-dev/neo-go/cli@v0.125.0`**, which installs it as `~/go/bin/cli`: rename it to `neo-go`) plus the **regular Go compiler**. NeoGo uses the Go parser and type checker, so `go` must be installed. Example contracts' `go.mod` say **`go 1.26`**.
- Contracts import **`github.com/nspcc-dev/neo-go/pkg/interop`** (a separate small module) at a pseudo-version matching the NeoGo commit.
```bash
neo-go contract init --name MyContract && cd MyContract && go mod tidy
neo-go contract compile -i contract.go -c contract.yml -m contract.manifest.json   # → contract.nef + manifest (+ bindings with --bindings)
neo-go contract inspect -i contract.go -c                                       # dump opcodes
neo-go contract deploy -i contract.nef -m contract.manifest.json -r http://localhost:20331 -w wallet.json
neo-go contract update  -i contract.nef -m contract.manifest.json -r … -w … <hash>
```
Multi-file contracts: pass the package directory to `-i` (output `out.nef` by default).
`contract invokefunction` sends **one call per transaction**. Pay-then-call (a GAS transfer to the contract, then a method that uses the credit) as two CLI commands is two transactions: if the second fails, the first is already spent (G183). Build both calls into one transaction with `scripts/n3_multicall.py` and sign it with `neo-go wallet sign` (`recipes/n3-neogo-multicall.md`).
`contract init` writes `main.go`, `neo-go.yml` (the `-c` config) and a `go.mod` with `pkg/interop latest`, so `go mod tidy` pins **interop master**, not the CLI's release. For reproducible builds pin both: `go get github.com/nspcc-dev/neo-go@v0.125.0 github.com/nspcc-dev/neo-go/pkg/interop@42f0f7b051aa` (as `templates/n3-go-starter` does, G88).

## A2. Contract shape
```go
package mytoken

import (
    "github.com/nspcc-dev/neo-go/pkg/interop"
    "github.com/nspcc-dev/neo-go/pkg/interop/runtime"
    "github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

func _deploy(data any, isUpdate bool) {            // special: runs on deploy/update (also for imported packages, init() order)
    if isUpdate { return }
    ctx := storage.GetContext()
    storage.Put(ctx, "o", runtime.GetScriptContainer().Sender)   // deployer = owner (calling hash here would be ContractManagement)
}

func BalanceOf(holder interop.Hash160) int {       // exported func → ABI method "balanceOf" (first letter lowercased)
    v := storage.Get(storage.GetReadOnlyContext(), append([]byte("b"), holder...))
    if v == nil { return 0 }                        // missing key → nil; nil.(int) would return Null, not panic (G51)
    return v.(int)
}
```
- **Exported functions become ABI methods**, with the first letter lowercased (`BalanceOf` → `balanceOf`). Use `overloads` in the config to rename.
- **The manifest comes from a YAML config** (`-c contract.yml`), not from annotations:
  ```yaml
  name: "Awesome NEO Token"
  supportedstandards: ["NEP-17"]          # enables compile-time standard checks (--no-standards to skip)
  safemethods: ["balanceOf", "decimals", "symbol", "totalSupply"]
  events:
    - name: Transfer
      parameters: [{name: from, type: Hash160}, {name: to, type: Hash160}, {name: amount, type: Integer}]
  permissions:
    - methods: ["onNEP17Payment"]
    - hash: fffdc93764dbaddd97c48f252a53ea4643faa3fd     # ContractManagement
      methods: ["update"]
  ```
  **By default no calls are allowed.** Every cross-contract call needs a permission entry. The compiler checks events against the config: it flags missing events and type mismatches (`--no-events` disables this).
- Runtime calls: `runtime.CheckWitness`, `GetScriptContainer()` (tx: `.Sender`), `GetCallingScriptHash()`, `GetExecutingScriptHash()`, `GetEntryScriptHash()`, `GetTime()`, `GetRandom()`, `Notify`, `Log`, `GasLeft`, `CurrentSigners`.
- Interop packages: `runtime`, `storage`, `contract`, `crypto`, `iterator`, `convert`, `math`, `util`, `lib/address`, and native wrappers in `interop/native/`: `crypto`, `gas`, `ledger`, `management`, `neo`, `notary`, `oracle`, `policy`, `roles`, `std`, **`tempstorage`** (Huyao's TemporaryStorage) and `storage.FindWithStart`/`LocalFindWithStart`: in the `pkg/interop` that goes with v0.124.0 (`@48225b62a467`), not in v0.123.0's (G88, `recipes/n3-temporary-storage.md`). **No Treasury wrapper** (checked tree 2026-11-16).

## A3. Go dialect limits (from `docs/compiler.md`)
No `new()`. `make()` without a capacity argument. `copy()` for byte slices only. Pointers only to struct literals. **All integer types are 256-bit big ints** (no overflow emulation). No goroutines, channels or GC. `defer`/`recover` work, except a panic in a `return` statement. **Lambdas yes, closures no, and the compiler doesn't stop you:** a closure compiles, but captured variables read as Null on chain (G52, verified). **Named functions as values compile to Null too** (`f := myFunc; f()` FAULTs; wrap in a literal, G95, verified 2026-11-29). Map keys must be bool, int or string ≤64 bytes. Two-value type assertion isn't supported. A single-value assertion compiles to `CONVERT`, so `nil.(int)` gives Null rather than panicking (G51), and `.(interop.Hash160)` gives a Buffer (G62). **No generics**, `~`, `comparable` or `[]rune(s)`. `min`/`max` for ints only. **`for` loop variables use pre-Go 1.22 semantics** (one shared instance) per the docs; in practice closures over them don't capture at all (G52).

## A4. Testing with `neotest` (in-process chain, Go `testing`)
```go
func TestToken(t *testing.T) {
    bc, acc := chain.NewSingle(t)                                  // pkg/neotest/chain
    e := neotest.NewExecutor(t, bc, acc, acc)                       // validator, committee
    ctr := neotest.CompileFile(t, e.CommitteeHash, "../token.go", "../token.yml")
    e.DeployContract(t, ctr, nil)
    inv := e.CommitteeInvoker(ctr.Hash)
    inv.Invoke(t, "MYT", "symbol")                                  // asserts HALT + result (Hash160/[]byte results: compare with stackitem.NewBuffer, G62)
    user := e.NewAccount(t)                                         // funded test account
    inv.WithSigners(user).Invoke(t, false, "transfer", acc.ScriptHash(), user.ScriptHash(), 1, nil)
    inv.InvokeFail(t, "only owner", "mint", user.ScriptHash(), 10)  // asserts FAULT with message
}
```
- Put tests in a **separate package/folder**. Contract `init()` functions otherwise leak into the test binary (neo-go#3120).
- **Contract coverage:** run `go test ./tests/ -coverprofile=cover.out`, then `go tool cover -func=cover.out` (verified 2026-11-19: per-function contract coverage, 96.8% for the template). The `-cover` summary line itself says `coverage: [no statements]` because the test package has no Go statements; ignore it. `DISABLE_NEOTEST_COVER=1` keeps ordinary Go coverage instead.
- neotest's chain enables all stable hardforks (v0.124.0: up to and including Huyao, `HFLatestStable` in `pkg/config/hardfork.go`) and logs "Hardforks are not set, enabling all stable ones".
- Also: `CheckHalt`, `CheckFault`, `CheckTxNotificationEvent(s)`, `CheckGASBalance`, `TestInvoke`.
- NeoGo also gives you typed **contract bindings**: `generate-wrapper` (for calling from other Go contracts) and `generate-rpcwrapper` (off-chain Go client), from the manifest plus `--bindings` YAML.

## A5. Examples worth copying (`neo-go/examples/`)
`token` (NEP-17), `nft-nd` / `nft-nd-nns` (non-divisible NEP-11), `nft-d` (divisible NEP-11), `oracle`, `storage`, `iterator`, `events`, `runtime`, `timer`, `engine`, `zkp`, `neofs`. Real-world: `nspcc-dev/neofs-contract`.

---

# Part B: Java (neow3j)

## B1. Toolchain
- **Gradle** with the neow3j plugin. Dependencies **`io.neow3j:devpack:3.25.0`** (contracts) and **`io.neow3j:contract:3.25.0`** (SDK); template re-verified on 3.25.0 2026-11-24. **3.25.0 removed `StorageContext`** and every `Storage`/`StorageMap` method that takes one (G78). Java 8 language level. **Verified with openjdk 21 + Gradle 9.9.1** if `sourceCompatibility` sits in a `java { }` block (G63); the examples repo's Gradle 7.6.1 wrapper needs JDK ≤ 19. The repo moved from `AxLabs/neow3j` to **`neow3j/neow3j`** (G4).
- Compile: set `neow3jCompiler { className = "com.example.MyToken"; debug = true }` in `build.gradle`, then `gradle neow3jCompile` → `build/neow3j/<Name>.nef`, `.manifest.json`, `.nefdbgnfo` (verified). `-PclassName=` on its own does **not** work (G64).
- The compiler adds an **`_initialize`** method to the ABI when the class has static fields (e.g. `StorageMap`s, events).
- Docs: **neow3j.io**. A real production example: `bane-labs/bridge-neo-contracts` (the N3 side of the Neo X bridge).

## B2. Contract shape
```java
@DisplayName("MyToken")
@SupportedStandard(neoStandard = NeoStandard.NEP_17)
@Permission(contract = "*", methods = "onNEP17Payment")
@ManifestExtra(key = "author", value = "…")
public class MyToken {
    static final StorageMap balances = new StorageMap((byte) 0x10);   // prefix-only constructors (byte/int/String/byte[]) since 3.24.1, the only ones in 3.25.0 (G78); `new StorageMap((byte) 0x10)` + `getIntOrZero`/`getHash160` verified

    @DisplayName("Transfer") @EventParameterNames({"from", "to", "amount"})
    static Event3Args<Hash160, Hash160, Integer> onTransfer;

    @Safe public static String symbol() { return "MYT"; }

    @OnDeployment
    public static void deploy(Object data, boolean update) {
        if (!update) { Transaction tx = (Transaction) Runtime.getScriptContainer(); /* owner = tx.sender (G53) */ }
    }

    @OnNEP17Payment
    public static void onPayment(Hash160 from, int amount, Object data) {
        if (!Runtime.getCallingScriptHash().equals(new GasToken().getHash())) Helper.abort("only GAS");   // use equals(), not !=
    }
}
```
- Annotations (`io.neow3j.devpack.annotations`): `DisplayName`, `SupportedStandard`, `Permission`, `Trust`, `ManifestExtra`, `ContractSourceCode`, `Safe`, `OnDeployment`, `OnVerification`, `OnNEP17Payment`, `OnNEP11Payment`, `EventParameterNames`, `Struct`, `CallFlags`, `MethodSignature`, `Instruction`.
- Native/contract wrappers (`io.neow3j.devpack.contracts`): `ContractManagement`, `CryptoLib`, `GasToken`, `NeoToken`, `LedgerContract`, `OracleContract`, `PolicyContract`, `RoleManagement`, `StdLib`, **`NeoNameService`**, plus interface bases `FungibleToken`, `NonFungibleToken`, `NonDivisibleNonFungibleToken`, `DivisibleNonFungibleToken`, `ContractInterface` (for typed calls to any contract). **No Notary/Treasury wrappers** (G49-style).
- Authorisation: `Runtime.checkWitness(hash)`. Abort: `Helper.abort()` / `Helper.abort("msg")`. Assert: `Helper.assertTrue(cond)` (no message overload in 3.25.1, so use `if (!cond) Helper.abort("msg")` when you want a reason).
- Java subset: no floats, no arbitrary JDK classes, static methods/fields only. Static fields are re-initialised per call (same as C#, G21), so use `Storage`/`StorageMap`.

## B3. Testing
- **`io.neow3j:devpack-test`**: JUnit 5 with `@ContractTest(contracts = {MyToken.class}, blockTime = 1, configFile = "…", batchFile = "…", checkpoint = "…")`. It compiles and deploys the listed contracts into a **Neo-Express node running in Docker** (Testcontainers, `NeoExpressTestContainer`). `@DeployConfig` methods supply deploy parameters.
- **Needs Docker.** Image `ghcr.io/neow3j/neow3j-test-docker:neoxp-3.11.3` from devpack-test 3.25.2 (Neo 3.11.3, Huyao active; amd64 + arm64; set in test-tools' `test.properties`; 3.25.1 and earlier use `neoxp-3.10.1`, without Huyao), Testcontainers 2.0.3. **Run ✅ 2026-12-22** (devpack-test 3.25.2, Colima): `templates/n3-java-starter` has 6 tests, `recipes/n3-java-contract-setup.md` §4, `scripts/verify_java.sh` step 4. On Colima set `DOCKER_HOST` + `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE` (G120). Without a `@DeployConfig` signer the deployer is the **genesis multisig** (G121). `ext.getAccount(address)` returns an account from the bundled chain file, `ext.createAccount()` a new one, `ext.fastForward(n)` mines blocks.

## B4. Off-chain SDK (`io.neow3j:contract`)
`Neow3j.build(new HttpService(url))`, `SmartContract`/`FungibleToken`/`NeoToken`/`GasToken` wrappers, `TransactionBuilder` with `AccountSigner.calledByEntry(account)` (or `.customContracts(...)`, G42), `.sign()`, `.send()`, `Await.waitUntilTransactionIsExecuted(...)`. The bridge docs' examples use this style.

**SDK changes in 3.25.0 (release notes, 2026-11-23; `TransactionSubmission`, `0x` `toString()` and `calcContractHash` run 2026-11-25 with 3.25.1, see below):** `Transaction.send()` returns a **`TransactionSubmission`** (`await()`, `track()`, application log; `track()`/`getApplicationLog()` are on it, not on `Transaction`). **`Hash160.toString()`/`Hash256.toString()` add `0x`** (`toUnprefixedString()` gives bare hex; JSON is unprefixed). Client code written for 3.24: G165. `Await` methods throw `IOException` when the node is unreachable. New: `io.neow3j.contract.StdLib` wrapper, `Neow3j.subscribeToEvents(Hash160)`, `Token.toBaseUnits`/`fromBaseUnits` (`toFractions`/`toDecimals` deprecated, removed in 3.26.0).

**Run 2026-12-22 (neow3j 3.25.2, `templates/n3-java-sdk-client`, `recipes/n3-java-sdk-client.md`):** deploy + calls on a NeoGo privnet with stock `sign()`. Two traps: **stock `sign()` works through NeoGo nodes only with a signer built from an `Account`, on 3.25.2 or later** (G80: hash-only signers, and every signer on 3.25.1 and earlier, get a dummy-key fee estimate → `witness hash mismatch`, including on the public COZ endpoints); for those the template's `signForAnyNode` builds the same tx with the real verification script and works on C# and NeoGo nodes. **`Wallet.fromNEP6Wallet` needs an `isDefault` account** (G81). `await()` returns normally for a mined FAULT, so check `hasHalted()`. 3.25.1 (2026-11-23) only fixes local Maven publishing and the test tools' bundled Neo-Express config; no API changes.

---

## Which language when?
| Need | Pick |
|---|---|
| Most up-to-date docs, analyzer, official templates | **C#** |
| Fastest hardfork support, built-in node + CLI + in-process tests + coverage + typed bindings | **Go** |
| Python team, quick scripts, compile-time NEP checks | **Python** (neo3-boa 1.5.0; slower release cadence) |
| JVM/Kotlin/Android shop, enterprise integration | **Java** (neow3j) |
All four produce the same NEF/manifest artifacts, so contracts in different languages interoperate.
