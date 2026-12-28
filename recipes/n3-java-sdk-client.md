# Recipe: Deploy and call an N3 contract from Java (neow3j SDK 3.25)

**Status:** ✅ Tested end to end 2026-12-28 with `scripts/verify_java_client.sh` (the commands below, on a fresh NeoGo privnet); **`mint` sent on TestNet the same day** through a NeoGo and a C# node (below)
**Tested on:** macOS arm64 · openjdk 21.0.13 (Homebrew `openjdk@21`) · Gradle 9.9.2 · neow3j **3.25.2** (`io.neow3j:contract` SDK; devpack + Gradle plugin for the contract) · NeoGo **v0.125.0** single-node privnet; TestNet: NeoGo 0.125.0 (`rpc.t5.n3.nspcc.ru`) and Neo 3.11.6 (`seed1t5.neo.org`)
**Automated check:** `scripts/verify_java_client.sh` (`NEOW3J_VERSION=…` tests another SDK version, `PUBLIC_FEES=1` adds read-only fee estimates on public TestNet/MainNet nodes).
**Time:** ~5 min the first time (Gradle downloads), ~1 min after.

Uses `templates/n3-java-sdk-client/` (client) and `templates/n3-java-starter/` (contract). Run from the repo root.

## 1. Start a local chain
Follow `recipes/n3-go-contract-setup.md` §7 up to and including the GAS transfer: a NeoGo privnet on `http://127.0.0.1:30333`, NeoGo's **public** test wallet `wallet1_solo.json` (password `one`), 1000 GAS sent to `Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn`. Funding uses the neo-go CLI because the GAS sits in a 1-of-1 multisig account, which neow3j's `sign()` can't sign automatically.

## 2. Build the contract and the client
```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
```
```bash
cp -R templates/n3-java-starter myjavacontract
```
```bash
cd myjavacontract && gradle neow3jCompile && cd ..
```
```bash
cp -R templates/n3-java-sdk-client myclient
```
```bash
cd myclient && gradle installDist
```

## 3. Point the client at the chain and wallet
Use the path of the wallet copy from step 1.
```bash
export NEO_RPC=http://127.0.0.1:30333 NEO_WALLET=/path/to/wallet1_solo.json NEO_ACCOUNT=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn
```
```bash
export NEO_WALLET_PASSWORD=one
```
For a real wallet, set the password with `read -s NEO_WALLET_PASSWORD` and `export NEO_WALLET_PASSWORD` instead, so it isn't in your shell history.

## 4. Run it
```bash
build/install/n3-java-client/bin/n3-java-client info
```
```bash
build/install/n3-java-client/bin/n3-java-client deploy ../myjavacontract/build/neow3j/MyJavaContract.nef ../myjavacontract/build/neow3j/MyJavaContract.manifest.json
```
The output has `CONTRACT=0x…`. Use it as `<hash>` below.
```bash
build/install/n3-java-client/bin/n3-java-client owner <hash>
```
```bash
build/install/n3-java-client/bin/n3-java-client mint <hash> NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP 10
```
```bash
build/install/n3-java-client/bin/n3-java-client balance <hash> NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP
```
A non-owner, checked without any key (invokescript with a hash-only signer):
```bash
build/install/n3-java-client/bin/n3-java-client dryrun-mint <hash> NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP 5
```
What stock neow3j does on this node (G80), read-only (needs `NEO_WALLET` for the account's verification script, no password):
```bash
build/install/n3-java-client/bin/n3-java-client fees Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn
```
The same mint signed with `signForAnyNode` (the fee estimated with the account's real verification script; what you need on neow3j ≤ 3.25.1 against NeoGo, or for hash-only signers, G80):
```bash
build/install/n3-java-client/bin/n3-java-client mint-anynode <hash> Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn 1
```

**Expected** (2026-12-28, neow3j 3.25.2 on NeoGo v0.125.0: genesis policy on the privnet, Huyao on from block 0, G100, G18/G19):
- `info`: `node=/NEO-GO:/`, `magic=56753`, `hash=0xb248508f4ef7088e10c48f14d04be3272ca29eee unprefixed=b248508f…9eee` (3.25 `toString()` has `0x`), `gas=1001.5…`.
- `deploy`: `sysfee=1003187193 netfee=2111911 … halted=true` (10.0319 + 0.0211 GAS), a `Deploy` event, `exists=true`. The hash equals `neo-go contract calc-hash -s Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --in <nef> -m <manifest>` (`--in`, not `-i`, although the CLI's usage line says `-i`). The hash changes with the neow3j compiler version (it's in the NEF).
- `owner=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn`; `balance=0` before the mint.
- `mint` (stock `sign()`): `sysfee=3967140 netfee=286911 … halted=true`, `event Mint … [BYTE_STRING:Nhfg3T… INTEGER:10]`; then `balance=10`.
- `dryrun-mint`: `state=FAULT gas=507809 exception=… Reason: only owner`.
- `fees`: `stock-hash-only failed: … code=-508, message='Invalid signature', data='"witness 0: witness hash mismatch: expected b248…9eee, got a8baab…5b90"'` with every neow3j version so far; `stock-account ok netfee=290911 sysfee=1083556` (on 3.25.1 it fails like the hash-only one); `anynode ok netfee=290911 sysfee=1083556`.
- `mint-anynode`: `sysfee=1867049 netfee=286911 … halted=true` and a `Mint` event (same network fee as stock `sign()`).

**On TestNet** (2026-12-28, at MainNet's prices): the client minted on a NEP-17 token whose owner is the client's wallet. NeoGo 0.125.0 node: sysfee 0.00158624 + netfee 0.00006711 GAS (`0x5cc45101…a7d1`, first mint to that account in this client); C# 3.11.6 node: 0.00136621 + 0.00006711 (`0x1b466a18…4e0f`). Both HALT with a `Transfer` event and the balance goes up; a dry run by an account that isn't the owner is FAULT `only owner` on both. A deploy costs ≈ 10 GAS there, so mint on a token you have.

On a NeoGo node the system fee = `GasConsumed` with no margin was enough for the deploy (`_deploy` writes storage). On Neo-Express the node's estimate for a deploy is short (3.10.1: 16–64 datoshi; 3.11.3: 0.001 GAS at MainNet policy, 0.05 GAS at genesis policy), so a no-margin deploy FAULTs `Insufficient GAS` (G58; `neoxp contract deploy` pads it itself, a client doesn't). With neow3j there, add `.additionalSystemFee(…)` to the builder (0.1 GAS covered every case).

## 5. Error handling you get from the 3.25 API
```bash
build/install/n3-java-client/bin/n3-java-client mint <hash> NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP 0
```
→ `TransactionConfigurationException: The vm exited due to the following exception: … amount must be positive`, nothing sent.
```bash
build/install/n3-java-client/bin/n3-java-client send-faulting-mint <hash> NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP 0
```
→ the tx is mined (`height=…`), `await()` returns normally, `halted=false`, `exception=… amount must be positive`, sysfee 507954 still charged. So **`await()` doesn't mean success**; check `hasHalted()`.
A wrong `NEO_WALLET_PASSWORD` → `NEP2InvalidPassphrase: Calculated address hash does not match …`.

## Code patterns (from `StarterClient.java`)
```java
TransactionSubmission sub = new SmartContract(contract, neow3j)
        .invokeFunction("mint", hash160(to), integer(amount))
        .signers(AccountSigner.calledByEntry(account))   // an Account, not a bare Hash160 (G80)
        .sign().send().await(Duration.ofSeconds(60));
if (!sub.hasHalted()) { /* FAULT: sub.getApplicationLog().getFirstExecution().getException() */ }
```
- `send()` returns a `TransactionSubmission` (`getTxId()`, `await()`, `track()`, `getBlockHeight()`, `getApplicationLog()`, `hasHalted()`).
- `Hash160.toString()` gives `0x…`; use `toUnprefixedString()` for bare hex. Code written for neow3j 3.24: G165.
- Contract hash before deploy: `SmartContract.calcContractHash(sender, nef.getCheckSumAsInteger(), manifest.getName())`.

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `witness hash mismatch: expected <you>, got a8baab…` from `sign()` / `getUnsignedTransaction()` | NeoGo node (incl. `*.neo.coz.io`) refuses neow3j's dummy-key fee estimate: hash-only signers, or any signer on neow3j ≤ 3.25.1 (G80) | neow3j ≥ 3.25.2 with an `Account` signer; otherwise `signForAnyNode` in the template, or a C# RPC node |
| `The NEP-6 wallet does not contain any default account.` | `Wallet.fromNEP6Wallet` needs an `isDefault` account (G81) | Load the one account via `NEP6Wallet` + `Account.fromNEP6Account` |
| `cannot find symbol … getSendRawTransaction` / `track()` on `NeoSendRawTransaction` | 3.25 `TransactionSubmission` change | Use the `TransactionSubmission` methods above |
| `TransactionConfigurationException: The vm exited …` | The test run FAULTed; nothing was sent | Fix the call (or `dryrun-*` it to see why) |
| `Transactions with multi-sig signers cannot be signed automatically.` | Signer is a multisig account (from neow3j source, not run) | Sign with `Witness.createMultiSigWitness` yourself, or use another tool for that tx |
