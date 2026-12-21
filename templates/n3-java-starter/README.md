# Template: N3 contract in Java (neow3j)

Minimal neow3j contract with the same interface as `templates/n3-go-starter`: owner recorded at deploy from the tx sender (G53), owner-only `mint` with a `Mint` event, `balanceOf` that returns 0 for unknown holders, an `onNEP17Payment` that only accepts GAS, and an owner-only `withdraw(to, amount)` that sends that GAS on (checked transfer result).

| Status | Detail |
|---|---|
| ✅ Compiles | neow3j **3.25.2** Gradle plugin + devpack, Gradle 9.9.2, openjdk 21.0.13, macOS arm64, **2026-12-22** (545-byte NEF). It doesn't use `StorageContext`, which 3.25.0 removed (G78) |
| ✅ Runs | Deployed and called on Neo-Express 3.11.3 (neow3j 3.25.2, 2026-12-22); also deployed from Java on a NeoGo privnet by `templates/n3-java-sdk-client`: owner = deployer, mint, non-owner mint FAULTs (`scripts/verify_java.sh`) |
| ✅ Unit tests | **6 tests, 2026-12-22** (`ownerWithdrawsGasPaidIn`: GAS paid in, owner withdraws it to a new account, Bob's test-run withdraw FAULTs `only owner`), with `io.neow3j:devpack-test` 3.25.2 + JUnit 5.10.0 (`src/test/java/…/MyJavaContractTest.java`): Testcontainers 2.0.3 starts `ghcr.io/neow3j/neow3j-test-docker:neoxp-3.11.3` (Neo 3.11.3, Huyao active; arm64 image) on Colima, compiles + deploys the contract, then owner = deployer, unknown balance 0, owner mint HALT + `Mint` event + balance, non-owner and zero-amount mints FAULT (test runs). ≈ 35 s cold, ≈ 6 s warm (`scripts/verify_java.sh` step 4) |

## Use
```bash
brew install openjdk@21 gradle
```
```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
```
```bash
gradle neow3jCompile
```
Output: `build/neow3j/MyJavaContract.nef`, `.manifest.json`, `.nefdbgnfo`.

Unit tests (need Docker; on Colima export these two first, G120):
```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
```
```bash
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
```
```bash
gradle test
```

## Notes
- The class to compile is set in `build.gradle` (`neow3jCompiler { className = … }`). `-PclassName=` alone doesn't work (G64).
- `sourceCompatibility` must be inside `java { }` on Gradle 9 (G63). Homebrew's Gradle runs on its own newest JDK unless `JAVA_HOME` is set.
- Tests: the deployer is devpack-test's **genesis multisig**, not Alice/Bob from its chain file (G121). Tests compile at the contract's Java 8 level, so no `List.of` (use `Arrays.asList`). FAULT cases are checked with `callInvokeFunction` test runs, which need no GAS for the signer.
- The ABI gets an extra `_initialize` method because of the static `StorageMap` and event fields.
- To make it a NEP-17 token, add `@SupportedStandard(neoStandard = NeoStandard.NEP_17)` and the standard methods (`concepts/token-standards.md`).
