# Gotchas: N3 protocol: block time, fees, policy, byte order, signatures

Read this when the task involves any N3 transaction, fee or address work, or a contract that checks a signature itself. Read the core list in [`../gotchas.md`](../gotchas.md) first.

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


<a id="g193"></a>
### G193 · N3 block time / deadlines
**Gotcha:** **`Runtime.Time` is the primary's clock, and it can be wrong in both directions.** The dBFT primary stamps the block (ms) when it proposes it: `max(now, parent + 1)`. Nodes only require the timestamp to be **greater than the parent's** (at least +1 ms; equal is refused, unlike Neo X, G37). C# consensus nodes also refuse a proposal more than **8 block times** ahead of their own clock (24 s at the live 3 s block time, G11); NeoGo's consensus checks only "greater than the parent". So:
- **Behind:** a block made *after* a deadline in real time can carry a timestamp from *before* it (as low as parent + 1 ms). The lag is the gap since the parent, which after a stall or view changes can be far more than one block.
- **Ahead:** a block made before a deadline can carry a timestamp past it (up to ~24 s while enough consensus nodes run the C# node; NeoGo consensus nodes check no upper limit), so "after the deadline" actions (settle, refund, start of a reveal phase) can happen early.
- The primary also chooses which transactions go in the block. A margin inside the contract doesn't bound either case.

The money risk is **off-chain**: a dApp, keeper or agent that reveals a secret, publishes a price or settles "at the deadline" by its own wall clock hands that information to anyone (the primary included) who can still get a transaction into a block stamped before the deadline: a bid after the auction "ended", a commit after the reveal began.

**Fix:**
- **Off-chain actors act on chain time only:** wait for a block with `timestamp ≥ deadline` (N3 has one-block finality), then reveal, settle or publish. Every later block is stamped later still, so nothing stamped before the deadline can follow it. Read it with `getblockheader <height> true` → `time` (ms), or the block that held your own tx.
- **Pages:** show the on-chain deadline and the latest block's time; a wall-clock countdown is a hint, never the signal to act.
- **Contracts:** periods in `Runtime.Time` (ms), never block counts; accept that the boundary is fuzzy: seconds early, and late by as long as the chain stalled, so nothing valuable depends on which side of one second an action lands. Commit-reveal: the reveal phase starts at a timestamp, and revealers wait for a block past it as above. Randomness is G127/G164.
- Same point for Neo X in G37 (there a timestamp can't run ahead, but can be equal to the parent's).

**Confirmed:** **from source, not run-verified** (read 2026-12-16): neo-node v3.11.3 `plugins/DBFTPlugin/Consensus/ConsensusContext.MakePayload.cs` (`Block.Header.Timestamp = Math.Max(UtcNow, PrevHeader.Timestamp + 1)`), `ConsensusService.OnMessage.cs` (`OnPrepareRequestReceived` refuses `Timestamp <= PrevHeader.Timestamp` or `> UtcNow + 8 × TimePerBlock`); neo v3.11.3 `Header.Verify` (`prev.Timestamp >= Timestamp` → invalid; no upper bound when syncing); NeoGo v0.124.0 `pkg/consensus/consensus.go` `verifyBlock` ("proposed block has small timestamp", no upper bound) and `pkg/core/blockchain.go` (`ErrHdrInvalidTimestamp`). Lead: the 2026-12-15 review of G37.

<a id="g211"></a>
### G211 · N3 contracts checking signatures (CryptoLib)
**Gotcha:** **A contract that checks a signature itself (`CryptoLib.recoverSecp256K1` or `verifyWithECDsa`) accepts two different byte strings for one signature, and `recoverSecp256K1` gives back a public key, not an address.**
- **Malleable signatures:** both node implementations accept any `r` and `s` in [1, n − 1] and neither refuses a "high" `s` (s > n/2). From a valid signature anyone can make a second one, with no key: `(r, n − s)` for `verifyWithECDsa`, and `(r, n − s, v xor 1)` for `recoverSecp256K1` (the same key comes back). A contract that remembers **the signature bytes, or their hash,** as "used" accepts the same authorisation twice: a voucher redeemed twice, a permit spent twice. Ethereum's `ecrecover` behaves the same way; OpenZeppelin's `ECDSA` library refuses high `s`, but N3 has no such helper.
- **`recoverSecp256K1(messageHash, signature)`** takes a **32-byte hash** (not the message), a 65-byte `r‖s‖v` signature (`v` 0–3 or 27–30) or a 64-byte EIP-2098 compact one, and returns the signer's **33-byte compressed secp256k1 key**, or null for anything invalid (wrong length, bad `v`, `r` or `s` out of range). **`Storage.Get` of a signer that was never stored is null too, and null equals null:** a bare `recovered == storedSigner` accepts a garbage signature when no signer is set, was removed, or is looked up by an id the caller passes (the N3 form of `ecrecover` returning `address(0)`). It recovers **only secp256k1 keys** (Ethereum, Bitcoin). N3 wallets sign with secp256r1, so a NeoLine or OneGate signature can't be recovered: for those, check with `verifyWithECDsa` and the key you already know.
- **`verifyWithECDsa(message, pubkey, signature, curveHash)`** hashes the **message itself** (SHA-256 or Keccak-256) and takes a 64-byte `r‖s` (no `v`). `curveHash`: 22 = secp256k1 + SHA-256, **23 = secp256r1 + SHA-256 (N3 keys)**, 122 = secp256k1 + Keccak-256, 123 = secp256r1 + Keccak-256. Since Gorgon a signature that isn't 64 bytes, a malformed key or an unknown `curveHash` **FAULTs** instead of returning false. What N3 wallets actually sign (a wrapper around your text) is in G123 and G154.
- **Before Huyao** (MainNet block 15,990,000), C# nodes didn't range-check `r` and `s` in `recoverSecp256K1` (an `s` of 0 returned a key, NeoGo returned null). Neo `master-n3` (#5013, merged 2026-12-27, not released) applies the check at every height, which can only matter when replaying old blocks.

**Fix:**
- **Never use the signature as the replay key.** Put a nonce (or an order id) and an expiry in the signed data and store **the nonce** as used, **per signer** (otherwise one signer can use up another's).
- **Sign everything the call decides:** the method (action), the recipient, the token and amount, nonce, expiry, the network magic (`Runtime.GetNetwork()`) and the contract's own hash. A transaction can be read before it is in a block, so if the recipient is only an argument, anyone can send the same signature with their own address first; without the network and hash it also works on TestNet ↔ MainNet or on a copy of the contract. Build the bytes in the contract with `StdLib.Serialize` of an array, not by joining values of variable length (G159).
- **Refuse null before comparing:** `Assert(signer != null && key != null && key == signer)`.
- **If you must key on the signature,** use only its low-`s` form: replace a high `s` (> n/2) by `n − s` before storing or comparing. Refusing a high `s` instead works only if the signing side normalises it (65-byte form: also flip `v`). Many secp256r1 signers don't, and then about half of their valid signatures are refused; neon-js always gives a low `s`, so a test with it doesn't show this. Values: n/2 = `0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0` (secp256k1) or `0x7FFFFFFF800000007FFFFFFFFFFFFFFFDE737D56D38BCF4279DCE5617E3192A8` (secp256r1); read `s` as an unsigned big-endian number (in NeoVM, reverse the 32 bytes and append a 0x00 byte before turning them into an integer).
- **Matching an Ethereum address** (Neo X account) with `recoverSecp256K1`: the result is compressed, and the address needs the full key. Have the caller pass the 64-byte `X‖Y`; check that `(Y odd ? 0x03 : 0x02) ‖ X` equals the recovered key, then compare `keccak256(X‖Y)[12..32]` with the address. (A wrong `Y` with the same parity only gives an address nobody controls, so the check fails.) The `messageHash` for a `personal_sign` signature is `keccak256("\x19Ethereum Signed Message:\n" + byte length + message)`, built in the contract from the data it is checking, never taken from the caller.
- **Accounts on N3** are checked with `Runtime.CheckWitness` where possible; a signature check in the contract is for signatures made off chain (vouchers, permits, a relayer that submits for the user).
- Security review §1.8; rule `N3-SIG-CHECK` (info) points at every such call.

**Confirmed:** **Run** 2026-12-29 with `scripts/probes/sig-malleability/sigcheck.py` (free read-only calls, published test signatures, no keys) on a NeoGo 0.125.0 and a C# 3.11.6 node of TestNet and of MainNet, all four the same: the recovered key is identical for a signature and its twin, `verifyWithECDsa` returns true for both, `s` = 0 gives null, 63 bytes FAULT. Null equals an unset signer: run the same day in the devpack's test engine with contracts built by nccs 3.11.3 and 3.11.6 (`scripts/probes/devpack-miscompiles`, `garbageMatchesUnsetSigner`). Taking a voucher by swapping the recipient is reasoned, not run. The rest is from source (read 2026-12-28): neo v3.11.6 `src/Neo/SmartContract/Native/CryptoLib.cs` (`RecoverSecp256K1V1` from Huyao calls `Crypto.ECRecover`, `RecoverSecp256K1V0` Echidna–Huyao calls `ECRecoverV0`; `VerifyWithECDsaV2` from Gorgon has no try/catch) and `src/Neo/Cryptography/Crypto.cs` (`ECRecoverInternal`: `checkRS` refuses only r or s = 0 or ≥ n; `VerifySignature` throws on a signature that isn't 64 bytes and verifies with BouncyCastle `ECDsaSigner` or .NET `ECDsa`, neither of which refuses high `s`); `NamedCurveHash.cs` (22, 23, 122, 123). NeoGo v0.125.0 `pkg/core/native/crypto.go` (`recoverSecp256K1` → decred `secp256k1/v4` v4.4.1 `ecdsa.RecoverCompact`, which fails only for r or s = 0 or ≥ N; recovery codes above 30 refused; `verifyWithECDsa` → Go `crypto/ecdsa.Verify`) and `native_test/cryptolib_test.go` (zero `s` → null before and after Huyao). neo `master-n3` commit `3151dab` (#5013). Lead: the weekly release check (#5013).
