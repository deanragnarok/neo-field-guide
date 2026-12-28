# Template: N3 off-chain client in Java (neow3j SDK)

Command-line client for `templates/n3-java-starter` (owner / balanceOf / mint) written with the **neow3j 3.25.2 SDK** (`io.neow3j:contract`). Shows the 3.25 API (`Transaction.send()` → `TransactionSubmission`, `await()`, `hasHalted()`, `getApplicationLog()`, `Hash160.toString()` with `0x`) and works on **both C# and NeoGo nodes**.

| Status | Detail |
|---|---|
| ✅ Runs | neow3j **3.25.2**, openjdk 21.0.13, Gradle 9.9.2, macOS arm64, single-node NeoGo **v0.125.0** privnet, **2026-12-28**: deploy and mint with stock `sign()`, owner, balance, mint + event, `signForAnyNode` mint, non-owner dry run, FAULT handling (`PUBLIC_FEES=1 bash scripts/verify_java_client.sh`) |
| ✅ Fee estimate | Read-only on public TestNet/MainNet nodes, 2026-12-22: stock `sign()`'s estimate with an `Account` signer and `signForAnyNode`'s give the same network fee on NeoGo 0.124.0 (`testnet1`/`mainnet1.neo.coz.io`) and C# 3.11.3 / 3.10.2 (`seed1t5`/`seed1.neo.org`); a hash-only signer is refused on the NeoGo nodes (G80) |
| ✅ TestNet | 2026-12-28: `mint` sent through NeoGo 0.125.0 and C# 3.11.6 nodes, HALT with a `Transfer` event (≈ 0.0015 GAS each); figures in `recipes/n3-java-sdk-client.md` |
| Not run | Against Neo-Express (signing there needs a key from the chain file, which unattended runs don't touch); a deploy on TestNet from Java |

## Signing: stock `sign()` with an `Account` signer
`deploy` and `mint` use neow3j's stock `TransactionBuilder.sign()` with `AccountSigner.calledByEntry(account)`, where `account` is an `Account` loaded from the wallet. From neow3j 3.25.2 that works on C# and NeoGo nodes alike.

Two cases still fail through a NeoGo node (including the public COZ endpoints) with `witness hash mismatch` (**G80**), because neow3j then estimates the network fee with a dummy-key witness:
- a **hash-only signer** (`AccountSigner.calledByEntry(Hash160)`, or an account from `Account.fromAddress` / `fromScriptHash`), in any neow3j version so far;
- **any signer on neow3j 3.25.1 or earlier**: from 3.25.0/3.25.1, bump to 3.25.2 (no breaking changes). From 3.24 or earlier, do G165 and G78 first (`Hash160.toString()` silently gains `0x`, `StorageContext` is gone), or stay and use `signForAnyNode`.

For those, `signForAnyNode()` (used by the `mint-anynode` command) does the same steps with public neow3j API and the account's real verification script: system fee from `invokescript` (no margin, like `sign()`), `calculatenetworkfee`, then `tx.addWitness(account)`. It gives the same fees as `sign()`.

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
Commands: `info`, `deploy <nef> <manifest>`, `owner <hash>`, `balance <hash> <address>`, `mint <hash> <to> <amount>`, `dryrun-mint <hash> <signerAddress> <to> <amount>` (no key needed), `send-faulting-mint …` (local chains only: sends even if the test run FAULTs), `mint-anynode <hash> <to> <amount>` (mint signed with `signForAnyNode`), `builder-fee <address>` (stock builder, hash-only signer), `fees <address>` (read-only: network fee three ways, stock hash-only / stock with the account's script / `signForAnyNode`; reads the account's script from `NEO_WALLET`, no password).

Full walkthrough with expected output: `recipes/n3-java-sdk-client.md`.

## Notes
- `await()` throws if the node rejected the tx; it returns normally for a mined **FAULT**. Always check `hasHalted()` (or the application log) afterwards.
- With `neow3j.allowTransmissionOnFault()` off (default), a FAULTing test run throws `TransactionConfigurationException` before anything is sent.
- The SLF4J "no providers" warning at start-up is harmless; add `org.slf4j:slf4j-simple` if you want neow3j's logs.
- One signer only in `signForAnyNode`. For more signers, add one real-script witness per signer, in signer order, for the fee estimate.
