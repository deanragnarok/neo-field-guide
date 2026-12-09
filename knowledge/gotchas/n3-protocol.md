# Gotchas: N3 protocol: block time, fees, policy, byte order

Read this when the task involves any N3 transaction, fee or address work. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G12](../gotchas.md#g12), [G15](../gotchas.md#g15), [G18](../gotchas.md#g18), [G42](../gotchas.md#g42).

<a id="g11"></a>
### G11 · N3
**Gotcha:** Config files say `MillisecondsPerBlock: 15000`, but the committee sets block time on-chain since Echidna. **Live: 3,000 ms** on MainNet and TestNet.

**Fix:** Query `Policy.getMillisecondsPerBlock`. Never hard-code block time.

**Confirmed:** Source + live RPC, 2026-11-17

<a id="g13"></a>
### G13 · N3
**Gotcha:** On networks past Faun, `Policy.getExecFeeFactor` isn't the precise value.

**Fix:** Use `getExecPicoFeeFactor` (pico-GAS) on networks past Faun.

**Confirmed:** Source, 2026-11-17

<a id="g17"></a>
### G17 · N3
**Gotcha:** Docs say a transaction stays valid for "about a day". `MaxValidUntilBlockIncrement` is 5,760 blocks, but at 3 s blocks that's **≈ 4.8 hours**. Similarly MaxTraceableBlocks (2,102,400) is ≈ 73 days, not a year.

**Fix:** Multisig/offline signing must finish within ~4.8 h. Compute time windows from live block time × block counts.

**Confirmed:** Live RPC, 2026-11-17

<a id="g65"></a>
### G65 · N3 policy
**Gotcha:** **Since Faun, `Policy.setExecFeeFactor` takes pico units**, but `getExecFeeFactor` still returns the old-style factor (pico ÷ 10,000, rounded down). Setting the live value you read (`1`) stores **pico 1**: execution becomes ~10,000× cheaper than MainNet and `getExecFeeFactor` then reads **0**. Affects committee policy scripts on private chains and `Neo.SmartContract.Testing` (`engine.Native.Policy.ExecFeeFactor = 1`).

**Fix:** With raw `Policy.setExecFeeFactor` or `Neo.SmartContract.Testing`, set the pico value: `10000` for MainNet's factor 1 (= `getExecPicoFeeFactor` on MainNet). With `neoxp policy set ExecutionFeeFactor`, give the old-style factor (`1`): Neo-Express multiplies by 10,000 itself (`policy sync MainNet` also sets pico 10000). Always read back `getExecPicoFeeFactor` after changing it. Tools that send a FAULTing transaction and charge for it: `neoxp contract run` (G172), `neoxp policy set` on Neo-Express 3.10.1 (G65), neo-mamba `facade.invoke` (G83), `neo-go contract invokefunction --force` (G112, G146).

**Confirmed:** 2026-11-20, `Neo.SmartContract.Testing` 3.10.2 (real native contracts, all forks active): set 1 → pico 1, factor 0, template `myMethod` 7 datoshi; set 10000 → pico 10000, factor 1, 65,579 datoshi.. **Neo-Express is the opposite (checked 2026-11-21, neoxp 3.10.1):** `neoxp policy set ExecutionFeeFactor 1 genesis` takes the **old-style factor** and multiplies by 10,000 itself (tx script pushes 10000 → `getExecPicoFeeFactor` 10000, `getExecFeeFactor` 1, `NEO.totalSupply` 65,570 datoshi vs 1,967,100 at genesis). Passing `10000` there asks for pico 10⁸: the tx **FAULTs** (`ExecFeeFactor must be between [1, 1000000]`) but the CLI prints "submitted" and **exits 0** (same pattern as G172), so nothing changes. **Neo-Express 3.11.3 (2026-12-09):** same units (`policy set ExecutionFeeFactor 1` → pico 10000, factor 1), but `10000` is now refused before sending (`ExecutionFeeFactor policy requires a value between 1 and 100`, exit 1).

<a id="g71"></a>
### G71 · Go / byte order
**Gotcha:** **NeoGo labels script-hash byte order the opposite way to the C# tools.** `neo-go util convert <address>` prints "BE ScriptHash" for the bytes as stored and serialised (what a contract returns on the stack, what goes in a script) and "LE ScriptHash" for the `0x…` display form that neo-cli, Neo-Express, explorers and RPC parameters use. G12's convention is the reverse (stored little-endian, displayed big-endian). In NeoGo's Go API the same naming holds: `Uint160.BytesBE()` = stored order, `StringLE()` = display form. Mixing the two conventions gives a reversed hash that still looks valid.

**Fix:** Name the two forms by role, not endianness: **"stored/stack bytes"** vs **"display `0x…`"**. With NeoGo, pass `0x` + `neo-go util convert`'s **LE** value where a C# tool or RPC wants a script hash; compare stack bytes against its **BE** value. Test any conversion against a known address. **The other direction bites too:** `neo-go util convert <hash>` prints `BE ScriptHash to Address` **first**; for the hash that `contract deploy` prints (display form) the right address is the **`LE ScriptHash to Address`** line. Simplest: pass that hash straight to `neo-go wallet nep17 transfer --to <hash>` (it takes a 40-hex display hash, with or without `0x`, or an address).

**Confirmed:** 2026-11-22, NeoGo v0.123.0: `util convert Nhfg3Tbpwog…` → BE `ee9ea22c…48b2`, LE `b248508f…9eee`; base58 decode of the address payload gives `ee9ea22c…48b2` (stored order), so the C# display form is `0xb248508f…9eee`. Go starter `owner()` on a NeoGo privnet returned `Buffer ee9ea22c…48b2` (`scripts/verify_go_privnet.sh`). Source: `pkg/encoding/address` decodes the payload with `Uint160DecodeBytesBE`; `pkg/util/uint160.go` `BytesBE()` = `u[:]`, `StringLE()` = reversed. **Hash → address run** 2026-12-06, neo-go v0.124.0, NeoGo privnet: GAS sent to the "BE" address of a freshly deployed contract HALTed and the contract saw nothing (the GAS went to an unowned address); with `--to <hash>` the contract received it (`scripts/verify_go_auction.sh`)

<a id="g127"></a>
### G127 · N3 fees / randomness
**Gotcha:** **A contract whose GAS cost depends on `Runtime.GetRandom()` can FAULT on chain with `GAS limit exceeded` even though its test run HALTed.** Wallets and `neo-go contract invokefunction` set the system fee to the test run's `gasconsumed`, but the test run has a different transaction hash and block nonce, so it rolls different outcomes than the real transaction. Seen with a card-pack mint where rare/legendary rolls did an extra `CryptoLib.sha256` + storage read (≈ 44k datoshi each) and stored bigger records: test run HALT, sent tx `FAULT … GAS limit exceeded executing … isContract … failed to charge execution fee`, fee spent. Even after making every roll cost the same, the real tx used **9 datoshi more** than its test run (storage-size noise), so a margin is always needed.

**Fix:** (1) Make the cost independent of the roll: do the same reads whatever comes up (read pool sizes / hashes once before the loop) and store same-size records (keep per-item state to ids, read the variable-length data from a catalogue). Measure the spread in a unit test over many nonces (G126) at live policy (G19). (2) Add a small extra system fee on every call that uses randomness: `neo-go … -e <GAS>`, NEP-21 `invoke(invocations, signers, undefined, { extraSystemFee })`, neon-dappkit `extraSystemFee` (datoshi). Unused system fee is burned, not refunded, so size it from the measured spread (there: spread 8,025 datoshi over 59 packs, margin 50,000).

**Confirmed:** **Run** 2026-12-07 (NeoGo 0.124.0 privnet with TestNet's live policy, C# devpack 3.11.3): first contract version → `mintPack` test run HALT, on-chain FAULT as above; after the fix spread 175,089 → 8,025 datoshi (unit test, Testing 3.11.3, live policy) and real packs HALT with `-e 0.0005` / `extraSystemFee: "50000"` (sysfee 2,200,741 = used 2,150,725 + 50,016 unused)

<a id="g150"></a>
### G150 · NEO governance
**Gotcha:** **Candidate registration can't be test-run through RPC with the `registerCandidate` method, and the CLI doesn't use that method anyway.** `registerCandidate(pubkey)` charges the register price (1000 GAS TestNet, 750 MainNet) as **gas consumed**, above every node's `MaxGasInvoke`, so `invokefunction` always FAULTs `GAS limit exceeded … registerCandidate` (privnet: limit 15 GAS, consumed 1000.001). Since Echidna the normal path is a **GAS transfer of exactly the register price to the NEO contract with the public key as `data`** (NEO's `onNEP17Payment` checks the key's witness and burns the GAS); `neo-go wallet candidate register` sends that (`--useRegisterCall` for the old method). Any other amount FAULTs `incorrect GAS amount for registration`.

**Fix:** Register with the GAS-transfer form (test-runs fine: system fee ≈ 0.1 GAS); read `getRegisterPrice` first; expect app-log events GAS `Transfer(you → NEO)`, `CandidateStateChanged`, GAS `Transfer(NEO → null)`. Sign with the candidate key's own account.

**Confirmed:** run 2026-12-07 on a NeoGo v0.124.0 privnet (`scripts/verify_holder_actions.sh` §3); source `pkg/core/native/native_neo.go` `registerCandidate`/`onNEP17Payment`, `cli/wallet/validator.go` `handleRegister`. Prices from `getRegisterPrice` on MainNet/TestNet (`knowledge/reference/n3-native-contracts.md`).

<a id="g151"></a>
### G151 · NEO governance
**Gotcha:** **`NeoToken.vote` returns `false` with HALT instead of failing**: for a public key that isn't a registered candidate, without the account's witness, and from an account that never held NEO. Fees are paid and nothing changes (the same pattern as G30).

**Fix:** Test-run and check the result is `true`; from a page use `abortOnFail: true` on the `vote` invocation; afterwards check `getAccountState(account)` shows the candidate in `voteTo`. Security review §5.3 (rule `N3-ABORTONFAIL`).

**Confirmed:** test runs on a NeoGo v0.124.0 privnet, 2026-12-07 (`verify_holder_actions.sh` §5): all three cases HALT `false`.

