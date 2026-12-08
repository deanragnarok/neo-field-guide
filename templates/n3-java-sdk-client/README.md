# Template: N3 off-chain client in Java (neow3j SDK)

Command-line client for `templates/n3-java-starter` (owner / balanceOf / mint) written with the **neow3j 3.25.x SDK** (`io.neow3j:contract`). Shows the 3.25 API (`Transaction.send()` → `TransactionSubmission`, `await()`, `hasHalted()`, `getApplicationLog()`, `Hash160.toString()` with `0x`) and works on **both C# and NeoGo nodes**.

| Status | Detail |
|---|---|
| ✅ Runs | neow3j **3.25.1**, openjdk 21.0.13, Gradle 9.9.2, macOS arm64, **2026-11-25**, on a single-node NeoGo v0.123.0 privnet (re-run on **v0.124.0** 2026-12-03, passes; lower fees there, Huyao on at 0, G100): deploy, owner, balance, mint + event, non-owner dry run, FAULT handling (`scripts/verify_java_client.sh`) |
| ✅ Fee estimate | `signForAnyNode`'s network fee checked read-only against public TestNet/MainNet nodes (C# and NeoGo), same value as stock neow3j where stock works (G80) |
| Not run | Against Neo-Express (signing there needs a key from the chain file, which unattended runs don't touch) or TestNet sends |

## Why not `TransactionBuilder.sign()`?
Stock `sign()` estimates the network fee with a dummy-key witness, and NeoGo nodes (including the public COZ endpoints) refuse it with `witness hash mismatch` (**G80**). `signForAnyNode()` does the same steps with public neow3j API and the account's real verification script: system fee from `invokescript` (no margin, like `sign()`), `calculatenetworkfee`, then `tx.addWitness(account)`. On C# nodes it gives the same fees as `sign()`.

The wallet is loaded per account, not with `Wallet.fromNEP6Wallet` (which needs an `isDefault` account, **G81**).

## Use
```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
```
```bash
gradle installDist
```
Settings come from env vars (the password never goes on the command line, and no key material is printed):
`NEO_RPC` (default `http://127.0.0.1:30333`), `NEO_WALLET` (NEP-6 file), `NEO_ACCOUNT` (address), `NEO_WALLET_PASSWORD`.
```bash
build/install/n3-java-client/bin/n3-java-client info
```
Commands: `info`, `deploy <nef> <manifest>`, `owner <hash>`, `balance <hash> <address>`, `mint <hash> <to> <amount>`, `dryrun-mint <hash> <signerAddress> <to> <amount>` (no key needed), `send-faulting-mint …` (local chains only: sends even if the test run FAULTs), `builder-fee <address>` (shows whether the stock builder works on this node).

Full walkthrough with expected output: `recipes/n3-java-sdk-client.md`.

## Notes
- `await()` throws if the node rejected the tx; it returns normally for a mined **FAULT**. Always check `hasHalted()` (or the application log) afterwards.
- With `neow3j.allowTransmissionOnFault()` off (default), a FAULTing test run throws `TransactionConfigurationException` before anything is sent.
- The SLF4J "no providers" warning at start-up is harmless; add `org.slf4j:slf4j-simple` if you want neow3j's logs.
- One signer only in `signForAnyNode`. For more signers, add one real-script witness per signer, in signer order, for the fee estimate.
