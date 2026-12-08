# Recipe: Build an N3 contract in Java (neow3j) and run it on Neo-Express

**Status:** ✅ Tested end to end, 2026-11-19; **re-run ✅ 2026-11-24 with neow3j 3.25.0** and **2026-11-25 with 3.25.1** (Gradle 9.9.2), same NEF size and results. To deploy and call from Java code instead of neoxp, see `recipes/n3-java-sdk-client.md`
**Tested on:** macOS arm64 · openjdk 21.0.13 (Homebrew `openjdk@21`, keg-only) · Gradle 9.9.1 (Homebrew) · neow3j devpack + gradle-plugin 3.24.2, then **3.25.0** · Neo.Express **3.11.3** (2026-12-09; earlier runs 3.10.1) · .NET SDK 11.0.100 with `DOTNET_ROLL_FORWARD=Major`
**Automated check:** `scripts/verify_java.sh` (compile, then `scripts/neoxp_smoke.sh`, then the devpack-test unit tests in Docker). **Unit tests (§4) run ✅ 2026-12-05:** neow3j devpack-test 3.25.1, Testcontainers 2.0.3, image `ghcr.io/neow3j/neow3j-test-docker:neoxp-3.10.1` (arm64), Colima, openjdk 21.0.13, Gradle 9.9.2.
**Time:** ~3 min the first time (Gradle + Maven downloads), ~1–2 min after.

Starts from `templates/n3-java-starter/`.

## 1. Install a JDK and Gradle
```bash
brew install openjdk@21 gradle
```
```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
```
`openjdk@21` is keg-only, so it doesn't replace the system `java`. Homebrew's `gradle` otherwise runs on the newest openjdk; `JAVA_HOME` pins it to 21.

## 2. Compile
```bash
cp -R templates/n3-java-starter myjavacontract
```
```bash
cd myjavacontract && gradle neow3jCompile
```
Expected: `Compilation succeeded!`, then `build/neow3j/MyJavaContract.nef` (334 bytes), `.manifest.json` and `.nefdbgnfo`. ABI: `_deploy, owner, balanceOf, mint, onNEP17Payment, _initialize`. The `source/target value 8 is obsolete` warnings are harmless.

`build.gradle` essentials (both are traps):
- `java { sourceCompatibility = JavaVersion.VERSION_1_8 … }`, not the top-level form the official examples use, which fails on Gradle 9 (G63).
- `neow3jCompiler { className = "com.example.MyJavaContract" }`. `-PclassName=` on the command line isn't read (G64).

## 3. Run it on Neo-Express
Follow `recipes/n3-neoexpress-deploy.md` §2 and §4–§6 with `build/neow3j/MyJavaContract.nef`, or run the scripted version from the repo root:
```bash
bash scripts/neoxp_smoke.sh "$PWD/myjavacontract/build/neow3j/MyJavaContract.nef" MyJavaContract
```
Expected:
- `contract deploy` HALTs, gasconsumed 10.00057241 GAS (the 10 GAS deploy minimum); Neo-Express 3.11.3 charges ~1.1 GAS more unless `--gas 0` (G58). On Neo-Express 3.10.1 it exits 0 but FAULTs a few datoshi short, and the script redeploys through ContractManagement with `--gas 1`.
- `owner()` returns alice's script hash (little-endian on the stack): the deploy tx sender (G53).
- `balanceOf` of an unknown account = 0; `mint @bob 10` signed by alice → HALT, **0.00080905** GAS with Huyao on (Neo-Express 3.11.3, 2026-12-09, 2 runs; the Go starter's `mint` costs exactly the same, checked on one chain) or 0.00202900 with Huyao off (MainNet until ≈ 2026-12-24); then `balanceOf @bob` = 10.
- `mint` signed by bob → FAULT `only owner`.

## 4. Unit tests with devpack-test (Docker)
The template already has the dependencies (`testImplementation 'io.neow3j:devpack-test:3.25.1'`, `org.junit.jupiter:junit-jupiter:5.10.0`, `testRuntimeOnly 'org.junit.platform:junit-platform-launcher'`, `test { useJUnitPlatform() }`) and `src/test/java/com/example/MyJavaContractTest.java`. On Colima, first (G120):
```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
```
```bash
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
```
```bash
cd myjavacontract && gradle test
```
Expected: 5 tests `PASSED` (`ownerIsTheDeployer`, `unknownBalanceIsZero`, `ownerMintsAndEmitsEvent`, `nonOwnerMintFaults`, `zeroAmountFaultsForOwner`). ≈ 35 s the first time (pulls a 1.6 GB image plus Ryuk), ≈ 6 s after. Shape of a test:
```java
@ContractTest(blockTime = 1, contracts = MyJavaContract.class)
public class MyJavaContractTest {
    @RegisterExtension
    static final ContractTestExtension ext = new ContractTestExtension();
    @Test
    void nonOwnerMintFaults() throws Exception {
        Hash160 bob = Hash160.fromAddress("NV1Q1dTdvzPbThPbSFz7zudTmsmgnCwX6c");
        InvocationResult r = ext.getDeployedContract(MyJavaContract.class)
            .callInvokeFunction("mint", Arrays.asList(hash160(bob), integer(1)), AccountSigner.calledByEntry(bob))
            .getInvocationResult();
        assertEquals(NeoVMStateType.FAULT, r.getState());
        assertTrue(r.getException().contains("only owner"));
    }
}
```
- devpack-test compiles the contract class itself and deploys it with the **genesis multisig**, so `owner()` is that multisig; sign owner calls with `addMultiSigWitness(…, ext.getGenesisAccount().getSignerAccounts())` or set a deployer with `@DeployConfig` (G121).
- Test code compiles at the template's Java 8 level: `Arrays.asList`, not `List.of`.
- Gas in the container is at its genesis policy (mint 0.07627 GAS), not MainNet's; use §3 for costs.

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `Could not set unknown property 'sourceCompatibility'` | Gradle 9 | `java { }` block (G63) |
| `property 'className' doesn't have a configured value` | Class not set in `neow3jCompiler { }` | G64 |
| `cannot find symbol … class StorageContext` (or `Storage.getStorageContext()`) | Removed in neow3j 3.25.0 (G78); old tutorials use it | `new StorageMap((byte) 0x10)` / `Storage.put(key, value)` without a context |
| `cannot find symbol … getTransaction()` | No such method (3.24.2, 3.25.0) | `(Transaction) Runtime.getScriptContainer()` (G53) |
| `Unable to locate a Java Runtime` | `JAVA_HOME` not set; macOS stub `java` | §1 export |
| `Could not find a valid Docker environment`, or `error while creating mount source path '…/.colima/default/docker.sock'` | Testcontainers on Colima | G120 env vars |
| Owner-only test call FAULTs `only owner` with Alice's account | devpack-test deployed with the genesis multisig | G121 |
| Deploy "succeeds" but contract missing | Neo-Express 3.10.1 fee bug | Upgrade Neo-Express; G58 workaround (scripted) |
