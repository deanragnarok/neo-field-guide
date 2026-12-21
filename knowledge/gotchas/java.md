# Gotchas: Java (neow3j) contracts and SDK

Read this when the task involves neow3j contracts or the neow3j SDK. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G53](go.md#g53).

<a id="g4"></a>
### G4 · Java
**Gotcha:** `AxLabs/neow3j` links are dead.

**Fix:** Repo is now `neow3j/neow3j`.

**Confirmed:** 2026-11-17

<a id="g63"></a>
### G63 · Java
**Gotcha:** **The official neow3j examples' `build.gradle` fails on Gradle 9**: `Could not set unknown property 'sourceCompatibility' for root project`. They use top-level `sourceCompatibility = 1.8` with a Gradle 7.6.1 wrapper (neow3j itself builds with 8.5); Gradle 9 removed those project properties. Homebrew's `gradle` is 9.x.

**Fix:** Put them in a block: `java { sourceCompatibility = JavaVersion.VERSION_1_8; targetCompatibility = JavaVersion.VERSION_1_8 }`. Then the neow3j 3.24.2 plugin works on Gradle 9.9.1 with JDK 21. Or use the project's Gradle 7/8 wrapper (needs JDK ≤ 19 for 7.6.1).

**Confirmed:** 2026-11-19: Gradle 9.9.1 + openjdk@21, the same project failed with the top-level form and compiled with the `java {}` block

<a id="g64"></a>
### G64 · Java
**Gotcha:** `./gradlew neow3jCompile -PclassName=com.example.X` **doesn't set the class to compile** (`property 'className' doesn't have a configured value`). `-P` sets a project property; the plugin only reads `neow3jCompiler { className = … }`.

**Fix:** Set `className` in the `neow3jCompiler { }` block, or wire it: `className = project.findProperty('className')`.

**Confirmed:** 2026-11-19, neow3j gradle-plugin 3.24.2

<a id="g78"></a>
### G78 · Java
**Gotcha:** **neow3j 3.25.0 removed `StorageContext`.** Contracts that use `Storage.getStorageContext()`, `Storage.put(ctx, …)`/`get(ctx, …)` or `new StorageMap(ctx, prefix)` (most neow3j tutorials and older examples) fail to compile after upgrading: `error: cannot find symbol … class StorageContext`. On 3.24.2 the same code compiles with only a deprecation note.

**Fix:** Use the context-free API: `Storage.put(key, value)` / `Storage.get(key)` and the prefix-only `new StorageMap((byte) 0x10)` (available since 3.24.1). Or pin 3.24.2. The SDK side of the 3.25 upgrade is G165.

**Confirmed:** 2026-11-24: a probe class with `StorageContext ctx = Storage.getStorageContext(); Storage.put(ctx, k, v)` fails on 3.25.0 and compiles on 3.24.2 (openjdk 21, Gradle 9.9.2). `templates/n3-java-starter` (context-free) passes `verify_java.sh` on 3.25.0

<a id="g80"></a>
### G80 · Java SDK / NeoGo nodes
**Gotcha:** **neow3j's stock fee estimate fails through NeoGo nodes**, including the public COZ endpoints (`testnet1`/`mainnet1.neo.coz.io`), when a signer has no verification script. `TransactionBuilder.sign()` / `getUnsignedTransaction()` then fail with `RpcResponseErrorException … code=-508, message='Invalid signature', data='"witness 0: witness hash mismatch: expected <signer>, got a8baabcbed1ed250e3d55a5999684a74c5f49b90"'`. Cause: for such a signer neow3j sends `calculatenetworkfee` a witness built from a **hard-coded dummy public key** (`02ec143f…e4c0`, hash `a8baab…`). C# nodes accept that; NeoGo's `calculatenetworkfee` runs `VerifyWitness`, which checks that the witness script hashes to the signer, and refuses. Which signers hit it:
- **neow3j 3.25.2 and later** (released 2026-12-21, PR neow3j#1204): only **hash-only signers**, e.g. `AccountSigner.calledByEntry(Hash160)`. A signer made from an `Account` (key, public key or NEP-6 entry) sends its real verification script and works on NeoGo, so stock `sign()` works there.
- **neow3j 3.25.1 and earlier** (checked 3.24.2, 3.25.0, 3.25.1): **every** account signer, so stock `sign()` never works through a NeoGo node. From 3.25.0 or 3.25.1, bump to 3.25.2 (no breaking changes per its release notes; the index-based `findStorage` overloads are deprecated). **From 3.24 or earlier the bump crosses 3.25.0: do G165 and G78 first** (`Hash160.toString()` gains `0x` without a compile error, which breaks map keys and string comparisons; `StorageContext` is gone), or stay and use `signForAnyNode`.

Reads (`invokefunction`, `invokescript`) are unaffected. Upstream issue: neow3j#1203 (open for hash-only signers).

**Fix:** On 3.25.2 or later, build signers from an `Account` (`AccountSigner.calledByEntry(account)`), not from a bare `Hash160`. A watch-only account works for fee estimates: `Account.fromNEP6Account(entry)`, `Account.fromPublicKey(…)` or `Account.fromVerificationScript(…)` carries the script without a key (`Account.fromAddress` / `fromScriptHash` are hash-only and still fail). For hash-only signers, and for any signer on 3.25.1 or earlier: use a C# RPC node (TestNet `https://n3seed1.ngd.network:20332`, `n3seed2`, `http://seed1t5.neo.org:20332`; on MainNet prefer an `Account` signer or `signForAnyNode` on COZ: the public C# nodes `n3seed1.ngd.network:10332` and `seed1.neo.org:10332` ran 3.10.2 on 2026-12-22, and from block 15,990,000 (≈ 2026-12-24) a node that wasn't upgraded in time serves wrong fees and results, so use one only if it passes `scripts/check_huyao_live.py`, G207; more than one, with failover, G181), or estimate the fee with the account's **real** verification script and an empty invocation script, then sign with `tx.addWitness(account)`: see `signForAnyNode` in `templates/n3-java-sdk-client` (same netfee as stock neow3j). Multisig signers: same idea with the real multisig script (not run).

**Confirmed:** Verified 2026-12-22 with `scripts/verify_java_client.sh` (`PUBLIC_FEES=1`, neow3j 3.25.2 from Maven Central; then `NEOW3J_VERSION=3.25.1`) on a NeoGo v0.124.0 privnet and, read-only, on testnet1/mainnet1.neo.coz.io (`/NEO-GO:0.124.0/`), seed1t5.neo.org (`/Neo:3.11.3/`) and seed1.neo.org (`/Neo:3.10.2/`). 3.25.2: stock fee estimate with an account signer works on all four (netfee 6751 TestNet, 37204 MainNet for a GAS `balanceOf`, equal to `signForAnyNode`), and the template deploys and mints with stock `sign()` on the privnet; a hash-only signer is still refused on NeoGo. 3.25.1: both refused on NeoGo, both work on C# nodes. Openjdk 21.0.13, Gradle 9.9.2. Sources: neow3j `TransactionBuilder.calcNetworkFee` (commit `b039b5a`), NeoGo `rpcsrv/server.go calculateNetworkFee`

<a id="g81"></a>
### G81 · Java SDK / wallets
**Gotcha:** **`Wallet.fromNEP6Wallet(file)` throws `IllegalArgumentException: The NEP-6 wallet does not contain any default account.`** unless one account has `"isDefault": true`. NeoGo's wallets (e.g. its privnet test wallets) have none, and NEP-6 doesn't require one.

**Fix:** Read the file as `NEP6Wallet` (`ObjectMapperFactory.getObjectMapper().readValue(file, NEP6Wallet.class)`), pick the account by address, `Account.fromNEP6Account(entry)`, then `decryptPrivateKey(password, nep6.getScrypt())` (pass the wallet's scrypt params). Decrypting only the account you need is also faster.

**Confirmed:** Run 2026-11-25 with neow3j 3.25.1 on NeoGo v0.123.0's `wallet1_solo.json` (all three accounts `isDefault: false`); source `Wallet.fromNEP6Wallet(NEP6Wallet)`

<a id="g120"></a>
### G120 · Java tests / Docker (Colima)
**Gotcha:** **neow3j `devpack-test` (`@ContractTest`) fails before any test runs on Colima**, in two steps. (1) `initializationError … IllegalStateException: Could not find a valid Docker environment`: Testcontainers looks at `/var/run/docker.sock` and `DOCKER_HOST`, not at the active `docker context` (Colima's socket is `~/.colima/default/docker.sock`). (2) With `DOCKER_HOST` set: `ContainerLaunchException: Could not create/start container … Status 500: error while creating mount source path '/Users/<you>/.colima/default/docker.sock': mkdir …: operation not supported`: Testcontainers' Ryuk cleanup container mounts the **host** socket path, which doesn't exist inside the Colima VM. `docker` CLI commands work the whole time, so it looks like a neow3j problem.

**Fix:** Before `gradle test`: `export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock` and `export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock` (the socket path inside the VM). `TESTCONTAINERS_RYUK_DISABLED=true` instead of the override also works (no leftover containers seen, since devpack-test stops its container in `afterAll`), but the override keeps Ryuk's cleanup after crashes. `scripts/verify_java.sh` step 4 sets both when it finds Colima. Docker Desktop needs neither.

**Confirmed:** Run 2026-12-05 (Colima, aarch64 VM, Docker context `colima`), neow3j devpack-test 3.25.1 (Testcontainers 2.0.3), openjdk 21, Gradle 9.9.2: no env → error (1); `DOCKER_HOST` only → error (2); + `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE` → tests pass; `DOCKER_HOST` + `TESTCONTAINERS_RYUK_DISABLED=true` → tests pass. Then `verify_java.sh` passes

<a id="g121"></a>
### G121 · Java tests / devpack-test
**Gotcha:** **In neow3j `devpack-test`, the contract is deployed by the chain's genesis (committee) multisig**, not by one of the named accounts in the bundled Neo-Express file (Alice `NM7Aky…7PBP`, Bob `NV1Q1d…X6c`). A contract that records the deployer as owner (G53) therefore has the **multisig** (`NXXazKH39yNFWWZF5MJ8tEN98VYHwzn7g3` in the bundled config) as owner, and a test that signs an owner-only call with `ext.getAccount(alice)` FAULTs (`only owner`). A plain `.sign()` with the multisig account also fails, because the multisig `Account` has no key.

**Fix:** Either sign owner calls as the genesis multisig: `GenesisAccount g = ext.getGenesisAccount(); contract.invokeFunction(…).signers(AccountSigner.calledByEntry(g.getMultiSigAccount())).getUnsignedTransaction().addMultiSigWitness(g.getMultiSigAccount().getVerificationScript(), g.getSignerAccounts())` (`getUnsignedTransaction()` declares `throws Throwable`), or add a `@DeployConfig(MyContract.class)` method that returns a `DeployConfiguration` with `setSigner(AccountSigner.calledByEntry(account))`. For FAULT checks use `callInvokeFunction(name, params, signer)` test runs: they need no GAS for the signer. Gas in this container is at the image's genesis policy (mint 0.07627 GAS vs 0.002029 at MainNet policy on Neo-Express), so don't quote it as a cost.

**Confirmed:** Source `ContractTestExtension.compileAndDeploy` (3.25.1: "If the user hasn't set a specific deploying account use the genesis account"), and run 2026-12-05: `templates/n3-java-starter` test `ownerIsTheDeployer` (owner() = genesis multisig hash) and `ownerMintsAndEmitsEvent` (multisig witness → HALT, `Mint` event) pass

<a id="g165"></a>
### G165 · Java SDK / upgrade
**Gotcha:** **neow3j client code written for 3.24 breaks on 3.25+.** (1) `Transaction.send()` returns a `TransactionSubmission` instead of `NeoSendRawTransaction`, so `NeoSendRawTransaction r = tx.send()` doesn't compile, and neither do `tx.track()` or `tx.getApplicationLog()` (they are on the submission now). Chained `tx.send().getSendRawTransaction()` still compiles, so a project can build and still have the calls that don't. (2) `Hash160.toString()`/`Hash256.toString()` add a `0x` prefix, so string comparisons, concatenations and map keys built on the bare hex **break silently** (JSON stays unprefixed). Most neow3j tutorials and older examples are 3.24-era. The contract side of the same upgrade is G78.

**Fix:** Use `send().await(…)` / `track()` and check `hasHalted()` on the `TransactionSubmission` (`await()` returns normally for a FAULTed tx). Replace `toString()` with `toUnprefixedString()` wherever bare hex was expected, and search the project for string uses of hashes. Pattern: `templates/n3-java-sdk-client` (`StarterClient.java`). Security review §4.1 (rule `JAVA-HASH-TOSTRING`).

**Confirmed:** Compile probe 2026-12-08 (openjdk 21.0.13, Gradle 9.9.2, `io.neow3j:contract`): on 3.24.2 all four calls compile and `new Hash160("d2a4…76cf").toString()` prints bare hex; on 3.25.1 the typed `NeoSendRawTransaction` assignment, `tx.track()` and `tx.getApplicationLog()` fail (`incompatible types` / `cannot find symbol`), the chained `send().getSendRawTransaction()` compiles, and `toString()` prints `0xd2a4…76cf`. `javap` on `core-3.25.1.jar` lists `getSendRawTransaction`, `track`, `getApplicationLog`, `hasHalted` on `TransactionSubmission`. The 3.25 API in use: `scripts/verify_java_client.sh` (`TransactionSubmission.await`, `hasHalted`, `0x` `toString()`)
