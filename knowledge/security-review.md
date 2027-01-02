# Security review before MainNet (N3 and Neo X)

**Use this when** someone asks "review my contract/dApp before I deploy it", before any MainNet deploy, and on your own work before you call it finished. It covers N3 contracts (C#, Go, Python, Java), Neo X contracts (Solidity), the pages and scripts that call them, and the off-chain parts (NeoFS, oracles, indexers, game servers).

**Built from** the gotchas and incidents in this knowledge base (each check names the one behind it), the devpack's `docs/security/` and `guidance/security-guide.md` (v3.11.6; code copied from the 3.11.3 docs or earlier can be unsafe, G159), the compiler's `--security-analysis` (G158), Red4Sec's public N3 audit of the NeoVM bridge, and the usual EVM checklists (SWC, OWASP Smart Contract Top 10 2026, SCSVS, EthTrust). Sources are listed in §10. Checked 2026-12-08: every template passes the automated checks (§11).

Every check below has three parts. **Look for** says what to find in the code. **Why** gives the KB incident or gotcha it comes from. **Test** says how to prove it, with a test that fails on the flawed code.

---

## 0. How to run a review

1. **Automated pass (1 minute).** Run `python3 scripts/review.py <project>` from the knowledge base root. It runs four pattern checkers (§11 lists their rules):
   - `review_n3.py`: N3 contracts and their manifests.
   - `review_neox.py`: Solidity.
   - `review_web.py`: pages, clients and scripts on both chains.
   - `review_sends.py`: payments to N3 contracts.

   Exit code 1 means there is a high or medium finding. A finding that is right on purpose gets a `review-ok: <RULE> <reason>` comment on its line; the reason is required. These checks find the flaws this knowledge base has actually hit, quickly. They don't prove a contract safe.

   **Read the "Not reviewed" list.** The checkers skip dependency, build and hidden folders (`node_modules`, `vendor`, `bin`, `obj`, `out`, `build`, `dist`, `cache`, `broadcast`, `runs`, `fixtures`, `.venv`, dot-folders) and a `lib/` folder only when it is Foundry's dependencies (a `foundry.toml` beside it, or every subfolder is a git checkout or Foundry project). A `lib/` of your own (`web/lib/`, `src/lib/`) is reviewed. Each skipped folder that holds source files is listed with its file count. If one of them is code that ships (a hand-written `vendor/` file, a `build/` folder that is the deployed site), review it too by passing it as a path: `python3 scripts/review.py <project> <project>/build/site`. Findings inside minified third-party bundles are usually false matches; check before acting.
2. **C# only: compiler pass.** Run `dotnet tool run nccs <project>.csproj --security-analysis`. It prints `[SECURITY]` lines to stdout and doesn't change the exit code.
   - **Check the compiler version first.** nccs before 3.11.6 compiles some correct C# to wrong results without a warning, and can leave a `[NoReentrant]` lock set for good, so reading the source isn't enough (G213, rule `N3-DEVPACK-OLD`). Rebuild on 3.11.6 and re-run the tests. For a contract that is already deployed, read `getcontractstate <hash>` → `nef.compiler`, and compare it with what the owner says it was built with (the deployer writes that text: old is a warning, new is no proof). Before advising an update, do the storage test in §1.4: a rebuild can make records unreachable. The rule reports a version it can't read from the files (`3.11.*`, a property set elsewhere) as info: check that one by hand, and pass the built `.nef` as a path too.
   - **Expect noise.** It reports read-only natives (Ledger, CryptoLib) before a storage write as reentrancy; only pure StdLib calls are exempt. `GAS`/`NEO` transfer and `ContractManagement` reports are real.
   - **With nccs 3.11.3 or earlier, ignore its `CheckWitness` advice for callbacks:** it tells correctly guarded `onNEP17Payment`/`onNEP11Payment`/`onOracleResponse` to add `CheckWitness`, which is wrong (G74, G158).
   - **It misses things.** It doesn't flag `Verify() => CheckWitness(owner)`, a witness check on an account the caller passes in, or a payment callback that compares the caller with the wrong contract (G158).
   - Use it as a second list to read through, not as a verdict.
3. **Manual pass.** Work through §1–§9 for the parts the project has. Read every public method with this question in mind: *who can call this, with what arguments, and what can they take?*
4. **Write the findings down.** For each one, give the file:line, what happens (a concrete attack or loss), the severity, and the fix. **Every fix gets a test that fails on the old code**, so it can't come back.
5. **Prove it on a chain.**
   - Run on a local chain first, then on TestNet / T4.
   - Check each write's vmstate, not the tool's exit code: `neoxp contract run` sends a FAULTing transaction and exits 0 (G172). Test-run with `--results` first; the same goes for `neo-go … --force` (G112) and neo-mamba `facade.invoke` (G83). On Neo-Express, pass hashes as `#0x…`/`#Name`/`@wallet`, never a plain `0x…`, also in `contract deploy --data` (G190, rule `NEOXP-HEX-ARG`). After a deploy that takes a hash as data (owner, a contract to call), read it back with the contract's getter.
   - On N3, a deploy plus calls can be dry-run free on MainNet itself with one `invokescript` (`recipes/n3-testnet-deploy.md` §4). Don't use a Neo-WorkNet fork for this: NuGet's 3.10.1 runs pre-Huyao rules and no version can mint a block on a branch past Huyao (G191, rule `WORKNET-HUYAO`).
   - MainNet only with the user's explicit go-ahead.
6. **Tell the user what you could not check:** off-chain servers, keys they hold, upstream contracts. Also list the owner powers that remain (§1.3) in plain words, for the people who will use the dApp.

Severity used here:
- **High:** anyone can take funds or control, or funds get lost.
- **Medium:** loss or lock-up under some conditions, or a trust problem users aren't told about.
- **Low / info:** hardening and things to state to users.

---

## 1. Who can do what (N3 contracts)

### 1.1 Every state-changing method checks a witness, and the right one
- **Look for:**
  - Public methods that write storage, move tokens, or change owners or settings without `Runtime.CheckWitness(account)` (Go `runtime.CheckWitness`, Python `check_witness`, Java `Runtime.checkWitness`).
  - The result of that call not being used: C# `ExecutionEngine.Assert(...)`, Go `if !… { panic }`.
  - Authorisation by `Runtime.Transaction.Sender`.
  - A witness checked for the wrong account, e.g. the owner when it should be `from`.
- **Why:**
  - Unchecked methods are the most common flaw (OWASP SC01 Access Control).
  - `Transaction.Sender` is only the fee payer. Every contract the user calls in that transaction sees the same sender, so a malicious contract the user calls passes a sender check.
- **Test:**
  - A unit test per method with a non-owner signer, expecting a FAULT.
  - A test run (`invokefunction`) with another signer, expecting a FAULT.
  - Rule `N3-SENDER-AUTH`.

### 1.2 `verify`: who can be a witness *for the contract*
- **Look for:**
  - A `verify` method (C# `Verify()`, Go `Verify`, Python `verify`, Java `@OnVerification`), or `verify` in the manifest ABI.
  - `Verify() => CheckWitness(owner)` (the devpack template's default) lets the owner sign *as the contract* and move everything at its address.
- **Why:** with that `verify` the owner can sign as the contract and take everything it holds (`token-standards.md` §7).
  - The default is easy to ship unnoticed: it was in `templates/n3-dapp-nep17` and `templates/n3-csharp-nep11` (found 2026-12-07 and 2026-12-08); neither template has a `verify`.
  - The devpack's own `OwnableTests.TestVerify` expects a verify that returns the owner's witness (G159). The templates' comments say to remove it from contracts that hold others' assets.
- **Test:**
  - Unit test: the manifest ABI has no `verify` (`Nobody_can_sign_as_the_contract` in both C# templates).
  - On chain: `invokecontractverify` with the owner as signer gives "Invalid verification function".
  - **Not with a test run.** `invokefunction` and `Neo.SmartContract.Testing` treat every listed signer as witnessed without running `verify`.
  - If the contract must be a witness (e.g. a pool that pays fees), `verify` must allow only the exact script it expects, never "the owner signed".
  - Rules `N3-VERIFY-WITNESS`, `N3-VERIFY`.

### 1.3 Owner powers are listed, limited and stated
- **Look for:** everything only the owner can do. Ask of each one: can the owner take or freeze what users hold, change fees or prices instantly, mint without limit, or swap the code?
  - Owner `Burn(account, amount)`: the owner can destroy any holder's balance. `templates/n3-dapp-nep17` and `templates/n3-python-nep17` let holders burn only their own.
  - **Default: holders burn only their own tokens.** An owner power to burn or claw back any holder's tokens (e.g. a regulated token) is only acceptable when the user explicitly asks for it: say so in the README and on the page, mark it with `review-ok:` and a reason, and test that only the owner can use it.
  - Fee or parameter setters with no maximum that take effect in the same block.
  - Single-step owner change.
- **Why:**
  - Red4Sec's audit of the N3 bridge (2024) lists a governor-set deposit fee with no cap, effective at once: the governor can front-run deposits (NBN-04).
  - The same audit lists an ownership transfer that doesn't require the new owner's witness (NBN-08). N3 can require both witnesses in one tx.
  - Users can't see any of this from a page.
- **Test:**
  - A unit test that the owner *can't* do what they shouldn't (e.g. `Owner_cannot_burn_a_holders_tokens`).
  - Caps tested at the boundary.
  - `SetOwner` needs the new owner's witness too (or a two-step accept).
  - Rule `N3-OWNER-BURN`.
- **Say to users** what powers remain (README and page), and use a multisig owner on MainNet.

### 1.4 `update` and `destroy`
- **Look for:**
  - `ContractManagement.Update/Destroy` reachable without a witness check.
  - An `update` that drops the `data` argument `_deploy` needs (Red4Sec NBN-05).
  - `_deploy(data, update)` that re-initialises state on update (it must `return` when `update` is true).
  - An update that changes how storage keys or hashes are built, so old records read as missing. A C# rebuild with a newer nccs can do this with no source change (G213).
- **Why:** whoever can update can replace the code, so the update key holds everything the contract holds. That is fine for a contract that holds nothing. For one that holds users' tokens it needs a multisig and/or timelock, or no `update` at all (`DemoToken.cs` comment, README "Making it yours").
- **Test:**
  - Non-owner update FAULTs (test run).
  - An update with a new NEF keeps the storage and the owner (local chain): deploy the NEF that is live now, write records (include ids of 128 and up), update to the new one, read every record back.
  - Rules `N3-UPDATE-AUTH`, `N3-UPDATE-TRUST`.

### 1.5 Manifest permissions and `[Safe]`
- **Expect extra permissions in a nccs manifest (checked 2026-12-08, nccs 3.11.3):** the compiler adds the read-only natives a contract calls (e.g. `CryptoLib.sha256`, `Ledger.currentIndex`/`getBlock`) to `permissions` even when you declare explicit `[ContractPermission]`s. A test that compares the manifest's permissions with your attributes must allow those entries.
- **Look for:**
  - `[ContractPermission(Permission.Any, Method.Any)]`, a manifest `{"contract":"*","methods":"*"}`, NeoGo `permissions: - methods: '*'`, Python `add_permission()` with no arguments.
  - `[Safe]` on a method that writes. `Safe` methods are called read-only, so it FAULTs, but it also tells wallets the method is harmless.
- **Why:**
  - The permission list is what the contract may call. A wildcard means a bug or a malicious argument can reach any contract with the contract's own authority.
  - Transfers to contracts need `onNEP17Payment`/`onNEP11Payment` permitted (`token-standards.md` §7).
- **Test:**
  - Read the built `.manifest.json`, not the source.
  - Rule `N3-PERMISSION-ANY`.

### 1.6 Signer scopes the contract needs
- **Look for:** what scope the dApp has to ask for so that the contract works.
  - When the contract pulls tokens from the signer (it calls `token.transfer(from, …)` itself), `CalledByEntry` isn't enough. Use `CustomContracts` with the token hashes (G42).
  - Never `Global` (§5.2).
- **Why:** if the narrow scope doesn't work, developers "fix" it with `Global`.
- **Test:** the page's own signer list works on a local chain (G42).

### 1.7 Token standard conformance (NEP-17, NEP-11)
- **Look for:**
  - A hand-written `transfer` that throws (`throw`, `assert`, `ExecutionEngine.Assert`, `panic`) when the sender's witness is missing or the balance is too low.
  - Read methods (`symbol`, `decimals`, `totalSupply`, `balanceOf`, `ownerOf`, `tokensOf`, `tokens`, `properties`) not marked safe; `Transfer` event types other than `Hash160, Hash160, Integer` (+ `ByteArray` tokenId for NEP-11); the standard missing from `supportedstandards`.
- **Why:** NEP-17 says a transfer that isn't processed MUST return false. A contract that calls the token and branches on the result FAULTs instead. An unsafe getter needs a manifest permission in every caller. nccs checks the manifest only when the standard is declared, and no compiler checks behaviour (G187).
- **Test:**
  - Rules `N3-TRANSFER-THROWS`, `N3-NEP-SAFE`, `N3-NEP-EVENT`, `N3-NEP-UNDECLARED` (pass the built `.manifest.json` too).
  - On the deployed token (TestNet or local chain): `python3 scripts/probes/nep17-conform/nep17_probe.py <rpc> <token> <holder address>` (read-only test runs; exit 1 = a MUST failed).

### 1.8 Signatures checked inside the contract (vouchers, permits, relayed calls)
- **Automated:** `N3-SIG-CHECK` (info) points at every `recoverSecp256K1` / `verifyWithECDsa` call; it can't tell whether the replay protection is right, so read the method.
- **Look for:**
  - The signature bytes (or their hash) stored as the "used" marker: anyone can turn a valid signature into a second valid one with `s` → n − s, because neither `recoverSecp256K1` nor `verifyWithECDsa` refuses a high `s` (G211).
  - The recovered key compared with a stored signer without checking both for null: an invalid signature recovers to null, a signer that isn't stored is null, and null equals null, so garbage passes (G211).
  - Signed data without the recipient, the token and amount and the method: whoever sees the transaction before it is in a block can send the same signature with their own address, or use it in another method that trusts the same signer.
  - Signed data without a nonce or order id, an expiry, the network magic (`Runtime.GetNetwork()`) and the contract's own hash: the same signature then works twice, on the other network, or on a copy of the contract. With several signers, a used nonce stored without its signer.
  - A contract that refuses a high `s` while the signing side doesn't normalise it: about half of the valid signatures fail (G211).
  - A `messageHash` passed in by the caller instead of built in the contract from the data being authorised.
  - `recoverSecp256K1` used for an N3 wallet's signature (it recovers secp256k1 keys only; N3 wallets use secp256r1, `verifyWithECDsa` with curve 23), or its 33-byte result compared directly with an Ethereum address (G211 has the `X‖Y` check).
  - A `verifyWithECDsa` call whose signature length or key isn't checked first, in a method that must not FAULT (since Gorgon a wrong length FAULTs).
- **Why:** a voucher or permit redeemed twice moves money twice; the contract can't tell the two signatures apart. Same issue on Neo X: §7.5.
- **Test:** sign one voucher, redeem it, then redeem `(r, n − s)` (65-byte form: also flip `v`) and expect a refusal; redeem with the same signature and another recipient, amount or method (refused); send 65 zero bytes with no signer set (refused); redeem the original on a second deployment and with the other network magic; send a 63-byte signature and expect the documented result. `templates/n3-evm-claim` has these as unit tests.

---

## 2. Money in and out (N3)

### 2.1 `onNEP17Payment` / `onNEP11Payment` check which token called
- **Look for:** a payment callback that records a deposit, a bid or a credit without comparing `Runtime.CallingScriptHash` (Go `runtime.GetCallingScriptHash()`) with the token it accepts.
- **Why:** anyone can call `onNEP17Payment(from, amount, data)` directly with made-up numbers, or from a worthless token they deployed.
  - `templates/n3-go-gas-auction` checks `gas.Hash` and rejects `from == nil` (GAS minted by a claim).
  - A callback that only ever `abort()`s (refuses all payments) is fine.
- **Test:**
  - A direct call to `onNEP17Payment` FAULTs.
  - A transfer of another NEP-17 token FAULTs.
  - Rule `N3-PAYMENT-CALLER`.

### 2.2 Outgoing transfers: result checked, and `from` can't be the contract
- **Look for:**
  - `GAS.Transfer(...)`, `NEO.Transfer`, `Contract.Call(token, "transfer", …)` whose boolean result is ignored.
  - Any method that takes a `from` argument and passes it to `transfer` without `CheckWitness(from)`.
- **Why:**
  - A failed NEP-17 transfer **returns false and the transaction still HALTs** (G30). The contract believes it paid.
  - **Red4Sec NBN-01 (critical, N3 bridge, 2024):** `deposit` passed a caller-given `from` to `GAS.transfer`. With `from` = the bridge's own hash, GAS saw the bridge as the calling contract and allowed it, so anyone could spend the bridge's GAS and get credited on the other chain.
- **Test:**
  - Assert the result (`ExecutionEngine.Assert(GAS.Transfer(…))`).
  - Unit test with `from` = the contract hash, expecting a FAULT.
  - Rules `N3-TRANSFER-RESULT`, `N3-PULL-FROM-SELF`.

### 2.3 Reentrancy, pull payments, funds that can't leave
- **Automated:** `N3-BATCH-PAYOUT` (medium) flags a token transfer inside a loop: a push payout to many receivers (G189). `N3-WRITE-AFTER-TRANSFER` (medium) flags a method that writes storage (`Storage.Put`/`Delete`, a `StorageMap` `Put`/indexer) after an outgoing transfer. The receiver's `onNEP17Payment` runs inside that transfer and can call back in before the write: in a test build, a member contract turned 10 GAS into 39.8 GAS this way. Write first, then transfer. It doesn't follow helper methods: still read for writes in a called helper.
- **Look for:**
  - Storage written *after* an external call. A token transfer to a contract calls its `onNEP17Payment`, which can call back in.
  - Refunds paid inside another user's action (push).
  - Several receivers paid in one transaction (a loop over holders, winners or a list in storage). Any receiver that is a contract can stop the whole batch from its `onNEP17Payment`.
  - A contract that accepts tokens and has no way to send them on.
- **Why:**
  - Classic reentrancy (SWC-107, OWASP SC08). On N3 a callback can re-enter before your state update.
  - A batch payout FAULTs if one receiver's `onNEP17Payment` throws, asserts, aborts or burns the GAS, and for GAS/NEO a `try`/`catch` around each transfer doesn't catch it (the node turns an exception in a native contract's callback into an uncatchable one). Run on Neo-Express and NeoGo with `scripts/verify_batch_payout.sh` (G189). The same goes for off-chain payout scripts and agents that put many transfers in one transaction (`multitransfer`, a multicall script): one transaction per recipient, except known key accounts (an empty address can get a contract before the batch, G189). When a script does batch key accounts with `neo-go wallet nep17 multitransfer`, each recipient is its own argument and every flag comes before them; a list in one argument fails with a misleading "invalid decimal format" (rule `MULTITRANSFER-ARGS`, low, G201). The N3↔Neo X bridge avoids this by making payments to contracts claimable (G43).
  - Pushing a refund lets one recipient block everyone: `templates/n3-go-gas-auction` credits outbid bidders and lets them `withdraw()` (pull), clearing the credit before the transfer.
  - Locked funds: a contract that accepts GAS needs a way to send it on. `templates/n3-java-starter` has an owner `withdraw` with a checked transfer for this.
  - The devpack has `[NoReentrant]` (one storage lock for all marked methods) and `[NoReentrantMethod]` (one per method). They're documented in `docs/framework/ReentrantAttack.md`. **Only on nccs 3.11.6 or later:** before it, a throw caught in the same contract leaves the lock set in storage and closes the method for every later transaction (G213). Test it: catch a throw from the guarded method in one transaction, call it again in the next.
- **Test:**
  - A test contract that re-enters from `onNEP17Payment` and expects a FAULT or unchanged balances.
  - The withdraw path tested end to end (`ownerWithdrawsGasPaidIn`, the auction's `verify_go_auction.sh`).
  - A payout with a receiver contract whose `onNEP17Payment` throws: the other users must still get paid (`scripts/probes/batch-payout`: `HostileReceiver` with modes for throw, assert, abort, out of GAS).
  - Rule `N3-LOCKED-FUNDS`.

### 2.4 Oracle callbacks
- **Look for:**
  - The callback must assert `Runtime.CallingScriptHash == Oracle.Hash`.
  - The request must be authorised in the *request* method; `CheckWitness(user)` in the callback is false for a normal request (G74).
  - One pending request with a nonce, so stale or late answers are ignored.
  - Response code handled; failures are codes, and NeoGo answers a slow server with `Error`, not `Timeout` (G132).
  - Result parsed as the JSON array the filter returns (G55), with no `JsonDeserialize` on decimals (G77).
  - `gasForResponse` also pays the response's network fee (G72).
  - The source answers the network's own oracle nodes, not only your computer: one real request on the target network (G212).
- **Why:** an unchecked callback lets anyone write the "price". The others lose or corrupt answers.
- **Test:**
  - `templates/n3-csharp-oracle-pricefeed`: 25 unit tests with the callback faked as the Oracle, plus a FAULT when anyone else calls it.
  - Rules `N3-ORACLE-CALLER`, `N3-ORACLE-WITNESS`, `N3-ORACLE-HOST`.

### 2.5 Arithmetic
- **Look for:**
  - Amounts that can be negative or zero.
  - Divide before multiply, with no rounding direction stated.
  - Fee and basis-point maths at the edges.
  - In C#, `int`/`long`/`uint`/`ulong` arithmetic: nccs only checks overflow with `--checked`. The template csproj passes it when `CheckForOverflowUnderflow` is `true`. `BigInteger` FAULTs only past 256 bits.
- **Why:**
  - Flamingo's staking exploit (2026-08-31): a cross-contract reward calculation was wrong, and repeated tiny withdrawals compounded it into about 2.19 trillion FLM minted (OWASP SC02/SC07).
  - `int.MaxValue + 1` returns `int.MinValue` without `--checked`. This was run 2026-12-08 (G159); it is documented in the devpack's `SemanticDifferences.md`. A lambda inside a `checked` block also wraps when built with nccs before 3.11.6 (G213).
- **Test:** unit tests at 0, 1, the maximum and maximum + 1, and with dust amounts repeated.

---

## 3. Time, randomness, gas (N3)

### 3.1 Block time
- **Look for:** deadlines, cooldowns and auctions based on `Runtime.Time` / `runtime.GetTime()`.
- **Also look for:** a window whose end decides who gets money (auction, reveal, dispute). Filling every N3 MainNet block for 10 minutes costs about 2 GAS or less, so others can be kept out until it closes. Prefer long windows and keep the prize far below that cost: one payment works against every contract at once. A client whose transaction is stuck must not send a second one: both stay valid (G215). It names **every** earlier attempt in `Conflicts`, or sets a short `ValidUntilBlock` and waits until the longest of all attempts has passed (G216, §5.5).
- **Why:**
  - It's the block timestamp in **milliseconds**, set by the dBFT primary within limits, and the same for every tx in the block. It can lag real time by the gap since the parent and run up to 8 block times (24 s) ahead (G193).
  - Off-chain code (page, keeper, agent) that reveals a secret or settles at a deadline by wall clock lets late actions in with an earlier stamp: it must wait for a block stamped ≥ the deadline (G193).
  - Fine for minutes, not seconds; never for entropy.
  - The devpack docs mix seconds into several examples (G159).
- **Test:**
  - Move time in tests: neotest needs a block with a later `Timestamp` (G122); Neo-Express `fastfwd` has its own effects (G128).
  - Check the boundary: at the deadline, one ms before, one ms after.
  - Rule `N3-TIME` (info).

### 3.2 Randomness
- **Look for:** `Runtime.GetRandom()` deciding anything valuable on its own; a block or tx hash (or a `Sha256` of one) used as a random number (G164); outcomes whose gas differs.
- **Why:**
  - GetRandom is fixed by the block's primary and the tx. A calling contract can also `abort` when it doesn't like the roll.
  - `Neo.SmartContract.Testing` repeats it for identical calls (G126).
  - If gas depends on the roll, the test run under-estimates the fee and the real tx FAULTs (G127).
- **Test:**
  - Use commit-reveal for valuables. Commit to `hash(value ‖ salt ‖ sender)`, never `value + salt` added as numbers (the devpack guide's example up to 3.11.3, G159).
  - Unit tests over many nonces (G126); measure the gas spread (G127).
  - Rules `N3-RANDOM`, `N3-HASH-RANDOM`.

### 3.3 Loops, iterators and limits
- **Look for:**
  - Loops over storage (`Storage.Find`) or over user-supplied arrays with no bound.
  - Keys built by concatenating user input: the 64-byte key limit, and collisions without delimiters.
  - Values near the 65,535-byte storage limit.
- **Why:**
  - A transaction that runs out of GAS FAULTs, all of it. Anything that has to iterate all holders stops working once there are enough of them.
  - Hard limits: storage value 65,535 bytes, key 64 bytes (neo `ApplicationEngine.Storage.cs`).
- **Test:**
  - Paginate (start key + count; `FindWithStart` only after Huyao, G90), or cap the count and leave full lists to off-chain reads with RPC `findstorage` over the prefix (`concepts/indexing.md` §2).
  - Test with the maximum page size at live fees (G18, G19).

---

## 4. Addresses, data and versions (N3)

### 4.1 Contract addresses and byte order
- **Look for:**
  - Any contract address or hash typed by hand, converted by hand, or copied from `neo-go util convert`.
  - Payments to contracts with no check of the contract's own event afterwards.
  - A script or agent that pays and then calls as **two transactions** (`neo-go wallet nep17 transfer` followed by `neo-go contract invokefunction`, or two `invoke`s): if the second fails, the payment is already spent and nothing ties it to the call (G183). Put both calls in one transaction with `scripts/n3_multicall.py` + `neo-go wallet sign`, as a page does with one `invoke` holding both invocations.
- **Why:** **the 0.9 GAS loss (2026-12-07).**
  - A NeoFS deposit went to util convert's "BE" line, which is the byte-reversed hash: an unowned account.
  - The transfer HALTed, a `Transfer` event was emitted, and the GAS is gone (G12, G71, G141).
  - The rule: get a contract's address only from `python3 scripts/n3_contract.py address <rpc> <contract>`. Then check its event with `n3_contract.py check-event` (SKILL.md, *Paying a contract*).
  - Docs that say "pass the hash `deploy` printed to `--to`" lead to the same loss: pass the address from `n3_contract.py address` instead.
- **Test:**
  - `scripts/tests/test_n3_contract.py` replays the lost tx.
  - Pages ask `getcontractstate` for the recipient and its reverse before sending (`templates/n3-dapp-nep17` `recipientKind`).
  - Rules `N3-REVERSED-HASH`, `SEND-WRONG-SOURCE`, `SEND-NO-ADDRESS-CHECK`, `SEND-NO-EVENT-CHECK`.

### 4.2 Storage layout and state
- **Automated:** `N3-STATIC-STATE` (medium) flags a C# `static` field (not `const`/`readonly`) that a method assigns. Contract statics start again on every call (G21), so a `paused` flag kept there never pauses.
- **Look for:**
  - Own prefixes that overlap the devpack token base classes (`0x00`–`0x06`, G33).
  - Static fields used as state, e.g. a "paused" flag; they reset every invocation (G21, and the devpack docs' pause example up to 3.11.3, G159).
  - **TemporaryStorage holding something that must not disappear** (G89): a record vanishes at `validTill` with no event. Balances, escrow, ownership, pauses and locks belong in permanent storage; a used nonce must outlive the signature it belongs to; a missing record must mean "refuse". Rule `N3-TEMP-STORAGE` (info).
  - Data that should be private: all storage is public, and a `[Safe]` getter that "checks the requester" hides nothing.
- **Test:** unit tests that read every value back after a second invocation. With TemporaryStorage: move the time past `validTill` and call every method that reads the record, including a replay of an already used signature.

### 4.3 Inputs
- **Look for:**
  - C#: `UInt160.IsValid && NotZero`.
  - Go/Python/Java: a `Hash160` argument's length (20).
  - Lengths of strings and arrays capped; amounts > 0.
  - A text limit built on `StdLib.strLen` (C# also `TextElementCount()`): it counts code points since Huyao, and counted text elements before it on C# nodes, so a contract deployed before the fork (MainNet: 2026-12-24) refuses some text it used to accept: emoji, separate accents, Hindi, Thai or Tamil (G98). Python's `len()` of a `str` is the same call. Cap the byte length to protect storage, with a number raised to match (up to 4 bytes per character), but no more than 64 bytes minus the prefix where the text is part of a storage key. Rule `N3-STRLEN` (low).
  - A length check on text that is already stored, repeated at each update or transfer: records written under an older rule get stuck. Check new text only.
- **Why:** malformed input reaches storage keys and loops (OWASP SC05; Red4Sec NBN-03).
- **Test:** unit tests with a 19-byte hash, an empty string, a negative amount, and text at the limit made of emoji and combining accents.

### 4.4 Network features and versions
- **Look for:**
  - Features of a hardfork that isn't active on the target chain: the contract deploys, then FAULTs when called (G90). Huyao's (TemporaryStorage, `FindWithStart`) are active on MainNet and TestNet.
  - An outdated compiler (Red4Sec NBN-10).
  - Hard-coded network parameters such as block time or fees (SKILL.md rule).
  - Logic that depends on exact `Runtime.GasLeft` values, or a client that sets the system fee to exactly `gasconsumed` for a call that can catch an exception: after Huyao, Neo 3.11.6 and NeoGo 0.125.0 price a caught `THROW` lower than Neo 3.11.3 and NeoGo 0.124.0 (G209).
- **Test:** a dry-run deploy plus calls on the target network with `invokescript` (`scripts/check_tempstorage_live.sh` shows how). For calls that can catch an exception, compare `gasconsumed` on a NeoGo node and a C# node and send with the higher figure plus a margin.

---

## 5. Pages, clients and scripts (N3)

### 5.1 No keys in the page or the repo
- **Look for:**
  - WIF keys (Base58Check, `K…`/`L…`), `0x` + 64-hex private keys, or seed phrases in anything that ships: `web/`, bundles, config.
  - Keys anywhere else in the repo, other than a published test key (NeoGo's privnet wallets, the public test account) under `test/`.
  - A committed NEP-6 wallet (`"key": "6P…"`) or a neo-go `--wallet-config` yml with a `Password:` line: together they are the key.
  - A test's stand-in wallet that opens a key itself (decrypts a NEP-6 file, reads a WIF or `Password:`) instead of handing the transaction to `neo-go wallet sign --wallet-config` (`scripts/n3_multicall.py`). Only NeoGo's public test account may be signed in test code. The single named exception is the Meshline chat test's loader, which refuses funded accounts (SKILL.md).
- **Why:** anyone who opens the page has the key. SKILL.md: pages sign through the user's wallet; the stand-in wallet lives under `test/` only.
- **Test:** rules `KEY-IN-PAGE`, `KEY-IN-REPO`. The WIF check validates the checksum, so random IDs don't trip it.

### 5.2 Narrowest witness scope; never `Global`
- **Look for:**
  - `scopes: "Global"`, `WitnessScope.Global`, `AccountSigner.global(…)`, `<account>:Global` in neo-go commands.
  - `CustomContracts` lists wider than needed.
- **Why:** with `Global`, every contract the transaction touches can use the signer's witness and move their tokens. NeoSPCC, *Thou shalt check their witnesses*, 2021.
- **Test:** rule `N3-GLOBAL-SCOPE`; a local-chain run with the narrow scope (G42).

### 5.3 Results, not only HALT
- **Look for:**
  - NEP-21/WalletConnect `transfer` invocations without `abortOnFail: true`.
  - Use it only on methods that return a boolean: on a `void` method it FAULTs (G129).
  - Clients that report success on HALT alone (G30, G41).
- **Test:**
  - Rule `N3-ABORTONFAIL`.
  - An over-balance transfer in the page's e2e must show a failure (`templates/n3-dapp-nep17` e2e).

### 5.4 The user sees what they sign
- **Look for:**
  - Network guard before every send. With WalletConnect, check the network the wallet actually connected on (G136).
  - Recipient shown in full.
  - The fee shown before the wallet opens, and a send stopped when the test run FAULTs (it would still cost its fees). On N3 a NEP-21 page prices the network fee with a stand-in signer (G182).
  - The contract-or-account check (§4.1).
  - **NNS names resolved again at send and compared with what was shown** (G145).
- **Why:**
  - Names change owner and records.
  - **A page that compares only when a preview exists sends to a name nobody saw** when Send is pressed before the preview has finished (or with no preview). `templates/n3-dapp-nep17`'s `nameSendCheck` stops, shows the address, and the user presses Send again.
- **Test:**
  - `nep17.test.mjs` (`nameSendCheck`: a preview-only condition is shown passing the unseen case).
  - The e2e step "Send before the name was shown → address shown, no wallet request".
  - The e2e step "record changed between preview and Send".

### 5.5 Reading what happened
- **Look for:**
  - Indexers and pages that take notifications from FAULTed transactions.
  - Confirmations based on a single node.
  - **Goods delivered for a payment that isn't in a block yet.** A txid from the customer or an entry in a mempool proves nothing: on N3 the payer, or any other signer, can withdraw a waiting transaction with a `Conflicts` attribute for a slightly higher fee (G216); on Neo X with a new transaction at the same nonce. Deliver after `HALT` (Neo X: a successful receipt) in a block with the right event, and test with a payment that is replaced while it waits.
  - **A deposit credited on the event name alone.** Every transfer of a token emits `Transfer`, so "HALT and a `Transfer` from the token" also fits a transfer to someone else, or of 1 datoshi. Compare the contract, the recipient and the exact amount of one event, on nodes of two different operators, and credit each **txid + event number** once: one transaction can hold several deposits.
  - **A deposit credited to whoever hands in the txid.** Txids are public, so a stranger can submit somebody else's payment first and take the credit; the real payer is then refused. Tie the payment to the customer: a deposit address per customer, an order id the receiving contract stores with the payment (the pattern in `concepts/game-engines.md`), or a payer address the customer has proved is theirs by signing in (§5.6).
  - **After a hardfork, results taken from a node that wasn't upgraded** (MainNet Huyao: block 15,990,000, 2026-12-24). It has the right block hashes but can report `FAULT` for a payment that succeeded, **`HALT` with a `Transfer` event for a deposit that never happened** (which an attacker can arrange), and wrong balances (G207). For every node in use: `getversion` lists the fork, and **the state validators have confirmed its state at the block you read** (`getstateheight` → `validatedrootindex` ≥ that block, close to `localrootindex`; a late upgrade without a resync passes the first check only). The same check covers nodes whose build computes differently ([G209](gotchas/n3-hardforks.md#g209): after Huyao a caught `THROW` costs less on Neo 3.11.6 and NeoGo 0.125.0 than on 3.11.3 and 0.124.0). An index filled from such a node has to be rebuilt from the fork height.
  - **Payment scripts that treat an RPC error after sending as "failed" and pay again**, or that retry by building a new transaction.
  - **A recurring payer whose only memory is a local file.** If it is deleted, restored from a backup or written after the send, the period is paid again. Save the transaction before sending it, send that same one again after a crash, and put a reference into its script that can be searched for on chain (G216). A history answer that is cut at 1,000 rows is "can't tell", not "not paid"; NeoGo counts incoming and outgoing rows together, so a stranger's tiny transfers can push your own payment out of it.
  - Lists read through RPC iterator sessions only (`traverseiterator`): most public nodes have sessions off and return the first 100 items, so holders, owned tokens or candidates past 100 silently disappear.
  - NFT or name metadata (`properties`, `tokenURI`, NNS records) shown with `innerHTML`, or its `image` loaded whatever its scheme: whoever mints or registers writes that text. Set text with `textContent` and load pictures only from `https:` (or `neofs:` through your own gateway choice).
  - A page that sends users to an explorer to see their NFTs: on N3 TestNet Dora shows none, and Blockscout's address page shows no NFT pictures (G196).
  - **Token history taken from `getnep17transfers`/`getnep11transfers` on a NeoGo node** (COZ, NSPCC) for a contract that mints in `_deploy`, or whose deploy block holds other transfers: NeoGo never lists them (G199). On a C# node the history leaves out fee burns and GAS rewards of blocks indexed before 3.11.6, so it doesn't add up to the balance (G111).
  - **A history read with one call.** Past 1,000 rows it is cut without a word, and `startTime` 0 is "last 7 days" on C# nodes (G111). Someone can push a real payment out of the answer by sending the account many tiny transfers, and a reader that only splits the time range gets stuck when one block is full: read that block's transactions instead.
  - **An outgoing transfer believed because the history lists it.** Any contract can emit `Transfer(you → attacker)` without your signature: a made-up expense in the books, or a look-alike address somebody copies for the next payment. Require a token contract you know and, for an ordinary account, the account among the transaction's signers. A contract (treasury, game) pays without signing, so go by the token contract there (G111).
  - **Token symbols, names or memos written into a CSV or spreadsheet unchanged.** Whoever deploys a token picks its symbol and can send it to any account; a cell that starts with `=`, `+`, `-` or `@` runs as a formula when the file is opened. Put `'` in front, and show the contract hash (G185).
  - `getapplicationlog` called with the trigger filter `"All"` or `"System"`: C# nodes up to 3.11.3 return no executions, NeoGo refuses `"System"` (G200). A transaction waiter that reads an empty list as "not executed" sends again.
- **Why:**
  - NeoGo's app log of a FAULTed tx still lists its notifications (G142).
  - Public nodes differ (G111, G143), and they drop out for minutes (G181). On 2026-12-09 `check-event` exited 3 on a refused connection after a NeoFS deposit that had succeeded.
  - `neo-go wallet nep17 transfer` / `contract invokefunction` build a new transaction (new nonce) every run, so a retry pays twice.
  - Public NeoGo nodes inline only 100 iterator items with `truncated: true`, and an in-VM read into one Array FAULTs past 2,048 stack items (G186).
  - A history page or reconciling agent that trusts one node type's transfer log shows a missing mint (NeoGo) or a balance that doesn't match the rows (C#).
- **Test:**
  - Take notifications only from `vmstate == "HALT"` executions (`templates/indexer-transfers`).
  - A FAULTing transfer in the test run must leave no row.
  - Kill a payer right before and right after it sends, with and without its state file; the recipient gets one payment (`templates/n3-recurring-payment`, `test/e2e.py`).
  - A second user submits the first user's txid: refused, and the first user is still credited. One transaction with two deposits is credited twice, the same event never.
  - A deposit check refuses a transfer to another address, a wrong amount, and a small transfer to you next to a large one to someone else in the same transaction; nodes that disagree give "unknown" (`n3_contract.py check-event … --to --amount --confirm 2`, `scripts/tests/test_n3_contract.py`).
  - Pages and scripts list several RPC nodes and fail over mid-session (`templates/n3-dapp-nep17` `rpcCall`, `n3_contract.py`).
  - Rules `N3-DEPLOY-MINT` (info) and `APPLOG-TRIGGER` (low). For history, compare a deploy-block mint on a NeoGo and a C# node, or read the deploy block from app logs (`templates/indexer-transfers` reads app logs, not `getnep17transfers`).
  - History exports: from the account's first day, the rows add up to `balanceOf` for every token; a token with the symbol `=1+1` ends up as text (`templates/n3-history-export`: `live_check.py`, `test_export.py`).
  - Iterator reads handle the inline `truncated` form and read the rest in the VM in windows (`templates/n3-rpc-iterator-client/iterate.py`).
  - An NFT list: tokens whose `image` is `javascript:`/`data:` text are listed without loading it, and one token whose `properties` FAULTs doesn't empty the list (`templates/n3-csharp-nep11/test/page-test.mjs`, `nft-test.mjs`).
  - After a send, "can't tell" stops the script (`check-event` exit 3) and never leads to a new payment. A retry re-sends the same signed transaction (`neo-go wallet sign` on the same `ctx.json`, G183). A retry with a higher fee is a new transaction: test it twice in a row on full blocks and count the payments (G216, `scripts/verify_full_blocks_n3.sh`).
  - A page asks the chain before every send: the remembered tx on every node, every node's mempool for the account, and its recent matching sends merged over nodes (G181). Test it with the record deleted and forged after a send whose wallet answer was lost: no second wallet request (`scripts/verify_dapp_nep17.sh`, `verify_oracle_page.sh`, `verify_neox_dapp.sh`).


### 5.6 Wallet login (NEP-20, EIP-4361)
- **Look for:**
  - A server that verifies a NEP-20 `authenticate()` answer from the fields the client sends back instead of the challenge it stored: `action`, `domain` and `networks` must come from the server's own record, looked up by nonce.
  - A nonce that can be used twice, has no expiry, or is compared as a JS number (it's a uint64; compare as decimal strings).
  - A byte layout other than the one in G123 (JSON instead of bytes, `0x` display-order script hash, `action`/`domain` left out), or a check that accepts any signature from the right public key without checking the address it maps to.
  - The signed `domain` taken from the request (`Host`, `X-Forwarded-Host`) instead of the server's configuration: a fake site can then pass a real login on (G210, rule `LOGIN-DOMAIN-FROM-REQUEST`; the rule knows the usual forms only, so read where the domain comes from even when it finds nothing).
  - A challenge that any browser may answer, when the session is a cookie: an attacker can sign a victim in to the attacker's account (G210). Bind it to the browser, and refuse POSTs with another `Origin`.
  - A session cookie without `HttpOnly`, `Secure` and `SameSite`, a token that isn't replaced at sign-in or deleted on the server at sign-out, or data looked up by an address the page sends instead of the session's.
  - A login that is enough to move value or change who controls an account. Some wallets only show the domain (OneGate for QR codes and links) or let the user pass a warning (MetaMask), so a fake site can still get a valid answer: such actions need a fresh wallet approval (G210).
  - Used nonces forgotten on a restart or not shared between server processes; new sessions refused when the store is full (one key can fill it).
  - A login used as proof of what the account holds now. It proves who signed at that moment: read balances and NFTs from the chain each time they matter.
- **Why:** a loose check either rejects real wallets or accepts a signature made for another site or another login (G123). The domain binding is what stops another site from replaying a user's login, and on a shared gateway origin even that doesn't help (G177).
- **Test:** NeoLine's published test vector passes (`scripts/probes/nep20/nep20_verify.py` reproduces it); the same answer is refused a second time, after 5 minutes, with another `domain` or `networks` in the stored challenge, and with the nonce changed by one. An answer to a challenge given to another browser is refused, and so is a signature for `fake.example` sent with `Host: fake.example`. `templates/n3-login/test/login.test.mjs` has all of these.
### 5.7 Paying fees for others (relayers), and trusting a test run
- **Automated:** `N3-TESTRUN-DETECT` (medium) reports a contract that reads the transaction's fees, and as info one that decides on the gas left: both can tell a test run from a real one (G214). No finding is no proof.
- **Look for:**
  - A relayer, keeper or payout service that sends whatever passes a test run. A contract in the call that a user chose (the recipient of a token, for example) can pass the test run and FAULT in the block; the service pays, and nothing stops a repeat.
  - No limit on the fee per transaction, on attempts per user (failed ones included) or in total.
  - A limit checked on one test run while the fee comes from another: `neo-go contract invokefunction` makes its own, and with `--force` it sends even if that one FAULTs. Send exactly the transaction that was checked.
  - A "is the recipient a contract" check that takes any RPC error for "no". Only `-102` (`Unknown contract`) means no; anything else is a refusal.
  - The relayer's own RPC URL (with an API key in it) handed to visitors in the page's settings.
  - A signed text that names no site: a copy of the page gets the real text signed with the attacker's address as recipient (G211).
  - A page that says "done" because the user has claimed, without checking which address was paid. An earlier signature stays valid until its deadline.
  - A list update that FAULTs as a whole when one person on it has already claimed: that person can block a correction. Skip them instead.
  - A relayer that signs with `CalledByEntry` or wider although the call needs no witness from it: scope `None` pays the fee and gives no contract any right.
  - A relayer account that holds more than it may lose, or that is also the contract's owner.
  - Two requests for the same user sent at once: both pass the test run, the second one FAULTs and costs its fee.
  - The text a user signs taken from an RPC node and signed unchecked. The page builds it from its own settings and what the user typed, and compares.
  - "The test run was fine" given as evidence that somebody else's contract or token is safe.
- **Why:** a FAULTed transaction costs the sender its fees, and a test run shows what the contract wants to show.
- **Test:** a claim whose recipient is a contract that aborts only when the system fee isn't 0 is refused; the same user asking twice gets one transaction; a fourth try is refused; a node that answers the contract check with an error leads to a refusal; the fees in the sent transaction are the ones that were checked (`scripts/verify_evm_claim.sh`, `templates/n3-evm-claim/test/claim.test.mjs`).

---

## 6. Neo X clients and pages

### 6.1 Chain ID before every send
- **Look for:** sends without checking `eth_chainId` against 47763 (MainNet) or 12227332 (T4), and without offering to switch or add the network (4902).
- **Why:** a wallet on the wrong network signs the same calldata somewhere else.
- **Test:**
  - The headless e2e with the stand-in wallet on the wrong chain (`templates/neox-dapp-guestbook`).
  - Rule `NEOX-NO-CHAINID`.

### 6.2 Fees, nonces, receipts
- **Look for:**
  - Tip < 20 gwei, or no tip at all. Fee-history estimates give 1 wei on Neo X (G7, G66).
  - `forge script --broadcast` without `--priority-gas-price 20gwei --with-gas-price 40gwei`.
  - A stuck nonce after a refused broadcast (G103).
  - Value sent to an address without `eth_getCode` (contract expected).
  - A receipt treated as success without the contract's own event.
  - `forge create … --constructor-args …` with any flag after the arguments: forge takes the flags as constructor arguments and, when the count matches, deploys a wrong contract with no error (G184).
- **Test:**
  - Rules `NEOX-FEES`, `FORGE-ARGS-NOT-LAST`. After a deploy, read a constructor-set value back with `cast call`.
  - `templates/neox-bridge-withdraw-cli` checks code and the event.
  - The guestbook page simulates first and decodes custom errors.

### 6.3 Front-running
- **Look for:** prices, mints or auctions that a watcher can front-run from the public mempool.
- **Why:**
  - Neo X's anti-MEV envelopes are opt-in. An ordinary transaction is public until it's in a block.
  - An invalid envelope still burns its declared gas (Neo X docs, *Anti-MEV protection*).
- **Test:** slippage limits, deadlines and commit-reveal, each with a unit test.

### 6.4 Bridge calls
- **Look for:**
  - GAS bridged to a contract address: not delivered (G43).
  - Withdrawal amounts not a multiple of 10^10 wei (G44).
  - `_to` in display order (G73).
  - Whole NEO on the token bridge (G115).
  - A message-bridge target (a contract the ExecutionManager calls) that checks the caller but never reads who sent the message: any account on the other chain can send it the call (G113; rules `BRIDGE-MSG-CALLER`, `BRIDGE-MSG-ORIGIN`).
- **Test:**
  - `templates/neox-bridge-withdraw-cli` (live T4 simulation of each revert).
  - `recipes/neox-bridge-devnet.md`.

### 6.5 Session wallets from a signature (onesig)
- **Look for:**
  - `deriveSessionWallet` / `deriveFromSignature` with no determinism check: no `assertDeterministic` and no `useSessionWallet` hook, or `verifyOnFirstDerive: false` (G167).
  - A derivation from a signature the app didn't request itself (a server handed the signature) without `verifyMessage` against `owner` (G167).
  - The same `app` and `version` on T4 and MainNet: test and real funds then share one key (G167).
  - The signature or the derived key sent anywhere (a server, logs, analytics). The signature *is* the key (onesig SPEC §6).
  - `useSessionWallet` without a `storage` option: the hook keeps the private key in `localStorage` (G175). Prefer `storage: null` or an address-only cache.
  - More than pocket change in the session wallet, and no spend ceiling enforced in the code that pays (no wallet popup asks the user).
  - No way to return the session wallet's balance to the owner, or a "return what's left" sent as EIP-1559 with `value = balance − gas × maxFeePerGas`: it leaves `gas × (cap − price paid)` stranded (G192). Same for agent wallets and throwaway deploy keys.
  - The onesig message shown anywhere but the app itself, or a clone of another app's message.
- **Why:** anyone who gets the owner to sign that exact message, on any site, can derive and drain the session wallet; a non-deterministic signer silently gets a different wallet next time and strands the funds; there is no on-chain revocation.
- **Test:**
  - Rules `SESSION-WALLET-UNCHECKED`, `SESSION-KEY-STORED`, `EVM-SWEEP-DUST`.
  - After "return what's left", the session wallet's balance is exactly 0 (`page/test/e2e.mjs`).
  - A unit test with a random-nonce signer must end in `NonDeterministicWalletError` (`scripts/probes/onesig/onesig-run.mjs` and `page/test/e2e.mjs` show how to make one).
  - In a page: after setup, `localStorage` holds no 64-hex-digit value (`page/test/e2e.mjs`).
  - Re-derive on a second device or a cleared cache and compare addresses before funding.
- **Instead, when the user's real account needs scoped, revocable authority:** EIP-7702 / ERC-4337 session keys (`neox-core.md` §7; `knowledge/concepts/neox-agents.md` §1.5).

### 6.6 x402 payments (agents that pay, APIs that charge)
- **Look for (buyer):**
  - Launa's buyer helpers (`BuyerClient`, `payAndFetch`, `createPaymentFetch`, `launa pay url`, MCP `launa_pay_url`): no spend controls can be set (G169).
  - `wrapFetchWithPayment` with no `maxAmountPerPayment` and no policy, or `allowedAssets: true` / `spendControls: false`.
  - No check that the offer's `network`, `asset` and `payTo` are the expected ones (for an ERC-8004 agent: `getAgentWallet`) before signing.
  - Retrying a request after a timeout with a *new* payment: check the first one's outcome first.
  - A raw buyer key in an environment variable an agent or MCP host can read (`LAUNA_EVM_PRIVATE_KEY`); prefer a signer that keeps the key in a wallet file or keystore.
- **Look for (seller):** the price, asset (with its EIP-712 `extra` name/version) and `payTo` fixed on the server, not taken from the request; a facilitator you run refuses other networks and assets before spending gas (G125); the response only after settlement succeeded.
- **Why:** the 402 comes from the seller; without a cap and a payee pin the buyer signs whatever it says. An EIP-3009 authorization is final once settled.
- **Test:**
  - Rule `X402-NO-CAP`.
  - An offer above the cap and an offer with another `payTo` must be refused before any signature; a replayed `PAYMENT-SIGNATURE` must get 402 (`scripts/verify_launa_t4.sh` does all three on T4).

### 6.8 Oracle answers through the Neo Oracle Gateway (Neo X contracts)
A Neo X contract gets N3 oracle data by calling the Gateway's `initiateOracleCall` and later reading `getOracleResult(requestId)`. **The Gateway never calls your contract**: there's no callback to protect, but there's a read to get right (`concepts/bridge.md` §10).
- **Look for:**
  - A function that takes the answer (or a request id it doesn't know) as a parameter and acts on it: anyone can call it with made-up data or someone else's request id. Read the answer from the Gateway, and only for ids your contract stored when it called `initiateOracleCall` (keep `requestId → what it was for`; clear the entry once used, so an answer is used once).
  - A read that doesn't check both `exists` and `responseCode == 0`. Before the answer arrives the Gateway returns `("", 0, false)`; a failed request returns an oracle error code or **32 (answer too large)** with an empty result (G198). Code 0 with `exists == false` is "not yet", not "empty answer".
  - No deadline: a request can get no answer at all (stalled bridge, expired message; G197). The contract needs a timeout after which it goes on without the value or lets the user retry, and the GAS of the lost request is gone (no refund).
  - A deadline that the read doesn't enforce. After a relay stall a request is answered days late, and the N3 oracle fetches the URL at execution time, so the answer is about a later moment; someone who knows the relay is stalled can send requests and pick which late answer to use. The read must ignore (and delete) an id past its deadline, and a round must settle once, since a retry and the late original are both answered (`scripts/probes/oracle-gateway-deadline`).
  - Requests sent while Neo X → N3 relaying is stalled (a page, agent or owner that doesn't compare the nonces first, G197; bridge §1 box): each one whose message expires is lost.
  - A request or retry function that **anyone can call and that pays from the contract's own balance** (no `msg.value`, no owner/role check). The contract can't see a relay stall, so during one an attacker calls it again and again: each call costs the contract ≈ 1.07 GAS on MainNet and the attacker only gas, and every request whose message expires is lost. The caller should pay the exact sum with `msg.value` (G198), one request per round may be open (a retry only after its deadline), and the contract needs a pause for new requests (G197). `msg.value` booked as a bet or deposit while the contract pays the request is the same drain.
  - A pause that the keeper can **lift**, or that only the **owner** key can set so that key ends up on the keeper's server. The keeper gets its own address that can only pause; the owner (offline or multisig) names it and unpauses. Equal nonces only show that nothing is waiting, so a keeper that unpauses on them lifts the pause you set before a hard fork. The keeper runs the check with `WAIT=300`: without it, any withdrawal in flight or one RPC error pauses the contract until a person comes. After a fork a person unpauses, once a later withdrawal has crossed **and** one Gateway request of your own has been answered.
  - A request function open to users that takes the **URL, filter or gas values as parameters**: a caller can name their own server and write the answer, or pick gas too low for the request to run. The contract builds them from its round data; the caller supplies only `msg.value`.
  - **A round that can't end.** Its request is never answered and the contract is paused: stakes stay locked until a person unpauses (TestNet's stall took 14 days). Anyone must be able to void and refund an unanswered round after its deadline, also while paused (`voidUnanswered` in `CallerPaysRequester`).
  - **A deadline that gives the loser a re-roll.** The answer is public before anyone settles. If the round can be requested again after the deadline although an answer exists, the losing side stays quiet and buys a new value for ≈ 1.07 GAS. `settle` must be callable by anyone and called by a keeper in time; once an answer exists, no new request: settle it, or void and refund the round if it's past the deadline. Bets close before the request.
  - **A round that can be voided although its source's value was already public.** The N3 oracle fetches the URL only when someone executes the message, and `executeMessage` is open to anyone. While the Watchtower is down, whoever has a stake can look at the source first and execute only if they like the value; otherwise the round runs into its deadline and is refunded. Pinning the time in the URL doesn't help: the pinned value is public too. With stakes, a keeper executes each step that nobody has within about a minute; without one, no stakes. **Ask who runs it:** a keeper run by the house protects the house from players, not players from the house, which can hold it back when the value is bad for it. In a house-against-player round the page must show the player the message nonce and how to execute each step themselves, or a party with no stake runs the keeper (G197).
  - **A keeper that executes every waiting message, or signs with a wide scope.** It should execute only the messages of your own requests (`OracleCallInitiated` from your consumer), after a test run, with `CalledByEntry` and keys that hold only fee money; otherwise it pays for strangers' calls.
  - The answer parsed as a number without checking: it's text such as `[27.4]` (G55). Parse fixed point by hand, reject anything else, and bound the value (a wind speed of 10,000 km/h is a broken source, not weather).
  - `msg.value` above the required sum (kept by the Gateway, G198), amounts that aren't multiples of 10^10 wei, hard-coded bridge and message fees: `maxMessageFee` must equal the live `MessageBridge.sendingFee()` or the request reverts `ExactFeeRequired`, and extra `maxBridgeFee` goes to the N3 Gateway (G206). Read both fees on chain in the requesting transaction.
  - Value settled on a Gateway answer. The answer is only as trustworthy as the URL (§8.2) and the Gateway: both halves are upgradeable by their owner, and the Neo X Gateway overwrites a stored answer if a second result message for the same id arrives (`persistOracleResult` has no write-once check). Keep stakes low, or confirm high-value answers another way.
- **Why:** the answer arrives through two bridges and an off-chain executor, minutes after the request, and the contract that reads it isn't involved in any of that.
- **Test:** rule `ORACLE-GW-UNCHECKED` (`review_neox.py`). In Foundry, mock the Gateway (`vm.mockCall` on `getOracleResult`) and test: not yet `("",0,false)`, failure `("",32,true)`, a bad number, a good answer, the same id twice, an id the contract never requested, the deadline passing, **an answer that arrives after the deadline (ignored, entry gone)** and **a retry and the original both answering (used once)**. For the request side: **a retry called repeatedly while paused, with no `msg.value` or before the open request's deadline → refused**, **an answer that arrived in time, nobody settled, retry after the deadline → no second value**, **the owner's pause on and the keeper reporting healthy → still refused**, **paused with an unanswered round → voidable after the deadline**, and the contract's balance unchanged (`scripts/probes/oracle-gateway-deadline`, `CallerPaysRequester`). Rules `ORACLE-GW-NO-DEADLINE`, `ORACLE-GW-HOUSE-PAYS`, `ORACLE-GW-CALLER-QUERY` (they follow helpers only within one file; a base contract in another file needs reading by hand, and `ORACLE-GW-HOUSE-PAYS` accepts any comparison of `msg.value` with a non-zero amount, so check that the amount covers the request). Rule `ORACLE-GW-FIXED-FEE`; a fork test on T4 that sends a request with the contract's own fee reading (`scripts/probes/oracle-gateway-t4/run.sh fork`).

### 6.7 Agent registration keys (ERC-8004 tools)
- **Look for:** a registration key that is also the user's main wallet, or the agent's playing/paying wallet (a key that has to live on the server: a compromised server then loses the identity too; register with an owner key off the server and name the playing wallet with `setAgentWallet`, G202); a key printed by a generator but not saved (G170: Agentory CLI before 1.4.3); a key in `.env` or a key file that is world-readable, not gitignored or committed; a key file inside the folder deployed as the agent's server (`.agent-key` next to a `Dockerfile` with no `.dockerignore` entry, or a folder uploaded by `rsync`/PaaS/NeoFS: `.gitignore` covers only git; G170); a tool that signs server-supplied text with that key without checking it (G171: Agentory CLI before 1.4.3); an Agentory API origin other than the exact staging or production one; MainNet writes without an explicit opt-in; a placeholder, `localhost` or example endpoint, or `active: true` for an agent that isn't served (G173), since the registration file is public (Agentory CLI 1.4.3 refuses only `YOUR_PUBLIC_HOST`); a public agent endpoint that calls a paid LLM with no auth or rate limit (G174). A registration file you host yourself (`metadataStorage: "uri"`, G202): an agent URI set before the file (with the minted id) is published, since Agentory reads it once per update; a T4 file on the NeoFS TestNet gateway; a `data:` URI holding anything that shouldn't be public for good (it is in the chain's history even after the URI changes).
- **Why:** the registering key owns the agent identity (`ownerOf`) and can repoint its URI; any signature it gives can be reused wherever that key is trusted.
- **Test:** `npm run preflight` (or a dry run) shows the expected signer and chain before funding; `.env` and key files `chmod 600` and in `.gitignore`; after registering, the published JSON (`decodedMetadata` in `registration-result.json`, or the NeoFS object) shows only what you meant to publish; rules `KEY-IN-REPO`, `AGENT-KEY-IN-DEPLOY`, `AGENT-PLACEHOLDER-ENDPOINT`, `AGENT-URI-NEOFS-TESTNET`; build the image (or list the upload) and check `.agent-key` and `.env` aren't in it. For your own file, fetch it (200, `application/json`, `registrations[]` with this id) before `setAgentURI` (`scripts/probes/agentory/set-agent-uri.mjs` does), and read it back from Agentory's API after. If the agent plays or pays with its own wallet: `ownerOf` ≠ that wallet, `getAgentWallet` = that wallet, and no owner key on the server.

---

## 7. Solidity contracts on Neo X

Run `python3 scripts/review_neox.py <project>` first. Then check:

| Check | Look for | Why / reference | Test |
|---|---|---|---|
| 7.1 Access control | every state-changing function has `onlyOwner`/roles or is meant to be public; no `tx.origin` auth | SWC-105/106/115, OWASP SC01 | forge test with `vm.prank(other)` + `expectRevert` (`Guestbook.t.sol`) |
| 7.2 Reentrancy | state written after `.call{value:}` or a token callback (`_safeMint` → `onERC721Received`) | SWC-107, OWASP SC08; `GasPunks.mint` updates `totalSupply` before `_safeMint` | a re-entering mock receiver |
| 7.3 Payouts | `.transfer`/`.send` (2300 gas: smart-contract wallets fail); low-level call result unchecked; push payouts in loops | SWC-104, SWC-113 | pay a contract wallet in a test; pull pattern (`withdraw`) |
| 7.4 Randomness and time | `block.timestamp`/`prevrandao`/`blockhash` as entropy; tight time windows; periods counted in `block.number`; a period end that nobody is able or expected to trigger | SWC-120, SWC-116; the dBFT primary proposes the block and stamps it with its own clock (≥ parent, equal allowed, never ahead, can lag by the gap since the parent; Neo X blocks ≈ 9 s on MainNet, G37); off-chain code (page, keeper, agent) that reveals or settles by wall clock at a deadline lets late actions in with an earlier stamp; `x / (block.timestamp - last)` with `elapsed == 0`; `SOL-BLOCK-PERIOD`, `SOL-ZERO-ELAPSED` | commit-reveal or VRF; time edges with `vm.warp` (at, 1 s before, 1 s after, same second twice); `settle` callable by anyone after the deadline; off-chain actors wait for a block stamped past the deadline; the contract closes the deadline itself (`< endTime` to act), tested with two blocks at `endTime`; pages and scripts send time-dependent writes with a gas margin above `eth_estimateGas` (G208); keep prizes far below the cost of filling every block in the window (≈ 2.4 GAS a block, shared by all contracts attacked at once), and check that a stuck transaction is replaced, not sent a second time (G215) |
| 7.5 Signatures | raw `ecrecover`, no chain ID / contract / nonce in the signed data, high-s accepted | SWC-117/121, EIP-712; chain IDs 47763 / 12227332 | replay the same signature twice and on another chain ID |
| 7.6 Upgrades and delegatecall | proxies with storage collisions, unprotected initializers, `delegatecall` to user input, `selfdestruct` as a kill switch (EIP-6780) | SWC-112, ERC-1967/7201, OWASP SC10 | initializer callable once; implementation `_disableInitializers()` |
| 7.7 Owner powers | `setBaseURI`, `setMinTip`, `withdraw`, `mint`; `renounceOwnership` locking funds | same as §1.3 | list them to users; multisig owner |
| 7.8 Compiler and EVM | pragma ≥ 0.8 (checked maths); `evm_version` ≤ `osaka` | G6 | `forge build` with the pinned version; a T4 deploy |
| 7.9 Tokens | ERC-20 `transfer` to `address(this)` (stuck); fee-on-transfer and approve race in integrations | OWASP SC05 | unit tests |

The three Neo X templates pass the automated checks and have only owner powers to state (`SOL-OWNER-POWERS`):
- guestbook: `setMinTip`, `withdraw`.
- ERC-20: `mint`, `transferOwnership`.
- ERC-721: `setBaseURI`, `withdraw`.

---

## 8. Off-chain parts

### 8.1 NeoFS containers
- **Look for:**
  - Who can PUT and DELETE in a container.
  - A container made with `eacl-public-read-write` must deny **both PUT and DELETE** to OTHERS in its eACL.
  - Site uploads (`neofs-cli object put`, a REST upload) without a `Content-Type` attribute: the gateway serves them as `text/plain`, so a page shows its source and its scripts don't run (G176).
  - A fix deployed by uploading the new file only: the old object stays readable and may still be the one served (G178). The deploy must delete the old objects after the new ones are up.
  - A cleanup that deletes objects by "not this deploy" (`SiteDeploy NE <id>`) or with no site filter at all: it deletes every other site and hand-uploaded file in the container (G180). The filter must include `SiteName` = this site.
- **Why:** an eACL that denies only PUT lets **anyone delete objects** (G108). An unscoped cleanup deletes other sites' files (G180); a stale object keeps serving the old, possibly vulnerable page (G178).
- **Test:** an upload and a delete from another wallet are refused (403); `scripts/verify_neofs.sh`. For a site: deploy twice with `scripts/neofs_site_deploy.sh --site <name>` and check that `--list` shows only the new deploy's objects for that site and other sites untouched (`scripts/verify_neofs_site.sh`).
- **Also check:** fees are charged per alphabet node (G147). With the S3 gateway: its version is v0.49.0 or later, secrets are encrypted on the client, and files or bucket policies stored through an older gateway were re-uploaded / re-applied (G188: SSE uploads were stored unencrypted, some `Deny` policies denied nothing). If secrets went up through an old gateway with SSE, treat them as leaked and rotate them. Read the container eACL (`neofs-cli container get-eacl`, or REST `GET /v1/containers/<cid>/eacl`) and check the deny records it relies on (G108) are still there, because an old gateway's policy update could drop them; test a PUT and DELETE from another wallet. When re-applying an old policy, an `Allow` for `s3:*` now grants every operation.

### 8.2 Oracle data sources
- **Look for:**
  - Whoever controls the URL controls the price. Use a source you trust, or several with a median.
  - Price feeds a flash loan can move (OWASP SC03/SC04).
- **Test:** a bad and a missing answer leave the old value and a failure code (pricefeed template).

### 8.3 Game servers, relayers, signers
- **Look for:**
  - Server keys in the repo.
  - Server actions the contract accepts from anyone; it must check the server's witness.
  - Replay of signed messages: bind network, contract and nonce.
  - NEP-20 login checked with the exact byte layout (G123).
- **Test:** each server-only method FAULTs for a user signer.

### 8.4 Indexers
- HALT executions only (G142).
- A crash-safe cursor.
- Block-level GAS moves (G143).
- `templates/indexer-transfers` and `knowledge/concepts/indexing.md` cover these.

### 8.5 Where a dApp page is served: never a shared NeoFS gateway origin
- **Look for:**
  - A page that connects a wallet (NEP-21/NeoLine, EIP-1193/EIP-6963/MetaMask, WalletConnect) and is deployed to NeoFS and opened at `https://<gateway>/v1/objects/<cid>/…` (`scripts/neofs_site_deploy.sh`, a `…/by_attribute/FilePath/….html` link).
  - Login state, session keys or anything secret in `localStorage`, IndexedDB or cookies on a gateway-hosted page.
  - A gateway-hosted page that trusts its own browser storage for a safety decision: a cached session-wallet address used without re-deriving (G175), or an "outcome unknown, don't pay again" record (G181) as the only guard against a second payment. Other sites on the gateway can delete or forge both.
- **Why:** every container's pages on a gateway share one origin (G177). Wallets remember approvals per origin (MetaMask) or per hostname (NeoLine), and a WalletConnect session lives in the origin's storage. So once a user connects your dApp, **anyone's page on the same gateway** reads their account without a prompt and sends signing requests that the wallet shows as coming from your site (confirmed with WalletConnect: your dApp's name and a `VALID` Verify origin). Users can't tell the difference.
- **Fix:** serve the dApp from your own domain: a reverse proxy in front of the gateway (`templates/neofs-static-site/proxy.mjs`) behind your TLS. The files can stay in NeoFS. A site without a wallet connection may stay on the gateway, with no secrets in browser storage.
- **Test:** rule `WALLET-ON-SHARED-ORIGIN`. Open the deployed URL and check `location.origin` is your own domain. Rule `UNKNOWN-GUARD-IN-STORAGE` (medium): a gateway-hosted page writes an "outcome unknown, don't pay again" record to browser storage and its project never asks the chain for pending sends (`getrawmempool`, or a Neo X `pending` nonce); the fix is the chain check in G181, wherever the page is served.
- **The one exception: TestNet demos.** A page meant only to show a template on TestNet with test accounts may stay on the gateway if **every** page carries `<meta name="neo-demo" content="testnet">` and a visible banner with the text "Use an account that holds no funds on any network, not your normal account switched to TestNet. This page shares its web address with other sites." (linking G177), and **no config is MainNet** (N3 magic 860833102, Neo X chain 47763, or a mainnet RPC). The rule then reports info instead of high; with a MainNet config it stays high. `scripts/neofs_demos_build.py` adds both marks and refuses MainNet configs.
  - **Why the banner says "no funds on any network":** an N3 or EVM address is the same on TestNet/T4 and MainNet, and wallet approvals (MetaMask per origin, NeoLine per hostname) aren't limited to one network. "A test account" isn't enough: a user who connects their everyday account with the wallet switched to TestNet is exposed.
  - **What the exception doesn't cover:** the no-MainNet check is about this page's own config only. It gives no protection against other pages on the gateway, which can reuse the approval, switch the wallet to MainNet (`wallet_switchEthereumChain`, NeoLine's network switch) and ask for a real transfer under the trusted origin. The banner is the only defence, so it must say this plainly.

### 8.6 Services that hold keys for other people (custodial bots, game balances, payout agents)
- **Look for:**
  - A server that signs from accounts holding other people's funds: a tipping or chat bot with an account per user, in-game balances kept in server-held accounts, a payout or trading agent's hot wallet. All the keys sit behind the same server login, so one stolen credential empties every account.
  - Nothing watching outgoing transfers from those accounts. Monitoring the contract's events (§9) doesn't see a drain of plain accounts.
  - Old or shared credentials still valid on that server (SSH keys, cloud or CI tokens, a former admin's access), and keys stored in plain files the login can read.
  - A watcher that fails open: on the same server as the payout code (whoever takes the server can stop it, delete the stop file or edit the watch list), or payout code that reads "no alert" when the watcher is dead, stuck or behind.
  - Assets nobody watches. One feed covers one NEP-17 or ERC-20 token. On Neo X an ERC-20 feed doesn't see native GAS, which leaves without a `Transfer` log: it needs its own feed (`--contract native`). No feed covers NFTs (NEP-11, ERC-721).
  - More value in the hot accounts than the service needs for a day of withdrawals.
- **Why:** in the GasBot incident on N3 MainNet (a custodial chat tipping bot; Neo News Today, 2026-12-17), older access credentials to the server were used to send funds out of 504 user accounts in 16 minutes on 2026-11-21 (568.68 GAS and 2.51 bNEO, plus about 2 GAS in network fees taken from the same balances). Nobody noticed for 19 days, until a user reported missing funds. The operator says no flaw in its code or in Neo was involved, so a code review alone wouldn't have caught it.
- **Fix:**
  - Watch every account the service holds keys for and alert on unusual outflows: `templates/indexer-transfers` with `--watch` (total out and number of distinct accounts sending within a block window). A drain across many small accounts trips the "distinct senders" limit when the total looks small.
  - List every asset the accounts hold and what watches it. For native GAS on Neo X run the template with `--contract native`: it counts each account's own transactions (value and fee) and compares its balance with what they add up to, so a payout by a watched contract or a delegated account (EIP-7702) is seen too.
  - Run the watcher on a **separate host** with its own credentials and RPC node, sending alerts to a channel the payout host can't silence (`--alert-url`). Have something else raise an alarm when its `/status` stops answering, `lag` grows or `lastCommit` stands still.
  - Make the payout path ask before every send and refuse on an open alert, on a missing, stale or lagging watcher **and** when the paying account isn't on the watch list (`payout-guard.mjs` in the template, `from`); a person clears the alert. Add a new user's account to the watch list before it holds anything.
  - Keep a separate limit on amount and number of sends per window inside the payout code, counted when it sends: the watcher only sees stored blocks, so a fast burst is over before it can object. This stops your own payout code only. Someone who holds the keys signs without it, so the alert has to reach a person.
  - Keep most of the value in keys that aren't on the server (cold or multisig; an N3 multisig transfer signed by several wallets is shown in `concepts/governance.md` §2), and top the hot accounts up to a daily limit.
  - Revoke credentials when people leave or a machine is retired, and review who can log in. Keys go in a store the service reads at start-up, not in files any login can read (§5.1, §8.3).
  - Where it fits, let users hold their own keys: a contract with per-user balances they withdraw themselves (pull payments, §2.3), or session wallets they control (§6.5).
- **Test:** run the alert against a local chain or TestNet with a low limit: send from one watched account over the limit, then from two accounts, and check that both alert and that payouts stop. Delete the alert file while more goes out: it comes back. **Kill the watcher: payouts stop and someone is told** (`scripts/verify_indexer.sh` covers all but the telling).

---

## 9. Before MainNet

- [ ] `python3 scripts/review.py <project>` has no high/medium findings, or each one carries a `review-ok` reason the user agreed to.
- [ ] C#: the `nccs --security-analysis` output was read (G158).
- [ ] Every finding fixed has a test that fails on the old code.
- [ ] Unit tests cover unauthorised callers, zero and maximum amounts, and every failure path.
- [ ] Run on a local chain, then TestNet / T4 with the real page and wallet. Every write's vmstate checked, not the CLI's exit code (G172: `neoxp contract run --results` first). On N3, a free `invokescript` dry run of deploy plus first calls on MainNet.
- [ ] Owner key: multisig or hardware wallet. `update` decided: kept with a timelock or multisig, or removed.
- [ ] Owner powers written down for users (§1.3, §7.7).
- [ ] Contract addresses in pages and scripts taken from the chain (`n3_contract.py address`, `eth_getCode`).
- [ ] Monitoring: the contract's events watched (`templates/indexer-transfers`). On Neo X, the bridge nonce if bridging. Every account the service holds keys for watched for outflows, with an alert that stops payouts (§8.6).
- [ ] An outside audit for anything that will hold real value. This guide is a floor, not an audit.

---

## 10. Sources (checked 2026-12-10; devpack 2026-12-29)
- **This knowledge base:**
  - Gotchas G6, G7, G12, G18, G19, G21, G30, G33, G37, G41, G42, G43, G44, G55, G66, G71, G72, G73, G74, G77, G83, G90, G103, G108, G111, G112, G113, G115, G122, G123, G125, G126, G127, G128, G129, G132, G136, G141, G142, G143, G145, G146, G147, G151, G158, G159, G165, G167, G169, G170, G171, G172, G173, G175, G176, G177, G178, G180, G181, G182, G183, G184, G185, G186, G187, G189, G192, G193, G197, G198, G207, G211, G213
  - `token-standards.md` §7.
  - `csharp-contracts.md` §8.
- **devpack v3.11.6** (`neo-project/neo-devpack-dotnet` tag `v3.11.6`, commit `716ae20`, checked 2026-12-29; G158, G159, G213):
  - `docs/security/` (11 files), `guidance/security-guide.md`, `guidance/PRODUCTION-DEPLOYMENT-GUIDE.md`.
  - `src/Neo.Compiler.CSharp/SecurityAnalyzer/`.
  - The docs up to 3.11.3 have wrong examples (G159).
- **Red4Sec, NeoVM bridge contracts audit** (finalised 2024-08-07): `bane-labs/docs` `security/audits/reports/red4sec-neovm-bridge-audit-report.pdf`, fix in `bane-labs/bridge-neo-contracts` PR #56. Findings NBN-01 to NBN-10.
  - The other Neo X audits are indexed at https://github.com/bane-labs/docs/tree/main/security/audits: governance, EVM bridge, zk-DKG anti-MEV, message bridge, xGAS.
- **NeoSPCC, *Thou shalt check their witnesses*** (2021): https://neospcc.medium.com/thou-shalt-check-their-witnesses-485d2bf8375d
- **Flamingo staking exploit** (2026-08-31): https://neonewstoday.com/defi/flamingo-finance-exploited-through-staking-contract-vulnerability-trillions-of-flm-minted/
- **OWASP Smart Contract Top 10 2026:** https://scs.owasp.org/sctop10/
- **SWC registry** (not maintained since 2020; IDs still used): https://swcregistry.io
- **EthTrust Security Levels v3:** https://entethalliance.org/specs/ethtrust-sl/v3/
- **SCSVS:** https://github.com/ComposableSecurity/SCSVS
- **Consensys Diligence best practices:** https://consensysdiligence.github.io/smart-contract-best-practices/
- **Neo X anti-MEV protection:** https://xdocs.ngd.network/security/anti-mev-protection
- **onesig SPEC v1** (security model §6), CityOfZion/onesig v0.2.0: https://github.com/CityOfZion/onesig/blob/v0.2.0/SPEC.md
- **launa-sdks agent guide** (its "Security and payment behavior" rules for buyers and agents, in the agent instructions file at the repo root), AxLabs/launa-sdks `b50f5cc`: https://github.com/AxLabs/launa-sdks

---

## 11. Automated rules and where they point

| Rule | Severity | Script | Section |
|---|---|---|---|
| N3-VERIFY-WITNESS / N3-VERIFY | high / medium | `review_n3.py` | §1.2 |
| N3-SENDER-AUTH | medium | `review_n3.py` | §1.1 |
| N3-OWNER-BURN | medium | `review_n3.py` | §1.3 |
| N3-UPDATE-AUTH / N3-UPDATE-TRUST | high / info | `review_n3.py` | §1.4 |
| N3-PERMISSION-ANY | medium | `review_n3.py` | §1.5 |
| N3-TRANSFER-THROWS, N3-NEP-SAFE, N3-NEP-EVENT / N3-NEP-UNDECLARED | medium / low | `review_n3.py` (pass the built `.manifest.json` for the NEP-* rules) | §1.7 |
| N3-PAYMENT-CALLER | high | `review_n3.py` | §2.1 |
| N3-TRANSFER-RESULT, N3-PULL-FROM-SELF | high | `review_n3.py` | §2.2 |
| N3-LOCKED-FUNDS, N3-WRITE-AFTER-TRANSFER, N3-BATCH-PAYOUT | medium | `review_n3.py` | §2.3 |
| N3-ORACLE-CALLER / N3-ORACLE-WITNESS | high / medium | `review_n3.py` | §2.4 |
| N3-ORACLE-HOST | medium | `review_n3.py` (an oracle URL on `api.binance.com`, G212) | §2.4 |
| N3-TIME / N3-RANDOM / N3-HASH-RANDOM | info / medium / medium | `review_n3.py` | §3.1, §3.2 |
| N3-TEMP-STORAGE | info | `review_n3.py` (a `TemporaryStorage.put`: read what happens when the record is gone, G89) | §4.2 |
| N3-STRLEN | low | `review_n3.py` (`strLen` in a contract: what it counts changed at Huyao, G98) | §4.3 |
| N3-DEPLOY-MINT | info | `review_n3.py` (a mint or `Transfer` in `_deploy`: NeoGo's transfer log never lists it, G199) | §5.5 |
| N3-REVERSED-HASH | high | `review_n3.py`, `review_sends.py` | §4.1 |
| N3-STATIC-STATE | medium | `review_n3.py` | §4.2 |
| N3-DEVPACK-OLD | medium | `review_n3.py` (a `.csproj`, `.props` or `dotnet-tools.json` that pins the devpack framework or nccs before 3.11.6, or a `.nef` built by one; info when the version can't be read from the files, G213) | §0 |
| N3-SIG-CHECK | info | `review_n3.py` (a `recoverSecp256K1` / `verifyWithECDsa` call: check the replay key isn't the signature, G211) | §1.8 |
| N3-TESTRUN-DETECT | medium | `review_n3.py` (a contract that reads the transaction's system or network fee, info for a decision on `GasLeft`: it can behave differently in a test run, G214) | §5.7 |
| SEND-WRONG-SOURCE, SEND-NO-ADDRESS-CHECK / SEND-NO-EVENT-CHECK | high / medium | `review_sends.py` (the address may also go through a file the tool wrote: `n3_contract.py address … > "$F"`, then `VAR="$(cat "$F")"`) | §4.1 |
| KEY-IN-PAGE / KEY-IN-REPO | high / medium | `review_web.py` (KEY-IN-REPO also catches a NEP-6 `"key": "6P…"` and a wallet-config `Password:`) | §5.1 |
| N3-GLOBAL-SCOPE | high | `review_web.py` | §5.2 |
| N3-ABORTONFAIL | medium | `review_web.py` (`transfer` and `vote`, G151) | §5.3 |
| NEOX-NO-CHAINID, NEOX-FEES | medium | `review_web.py` | §6.1, §6.2 |
| SESSION-WALLET-UNCHECKED | medium | `review_web.py` | §6.5 |
| SESSION-KEY-STORED | medium | `review_web.py` | §6.5 |
| EVM-SWEEP-DUST | low | `review_web.py` (emptying an account with an EIP-1559 send of `balance − gas × maxFeePerGas`, G192) | §6.5 |
| X402-NO-CAP | medium | `review_web.py` | §6.6 |
| AGENT-PLACEHOLDER-ENDPOINT | medium | `review_web.py` (`YOUR_PUBLIC_HOST` and example domains, G173) | §6.7 |
| AGENT-KEY-IN-DEPLOY | medium/low | `review_web.py` (an agent's key file inside its project: medium with a Dockerfile not excluding it, low in an A2A/MCP server project, G170) | §6.7 |
| AGENT-URI-NEOFS-TESTNET | low | `review_web.py` (an ERC-8004 agent URI on `rest.t5.fs.neo.org`: Agentory staging didn't read it, G202) | §6.7 |
| WALLET-ON-SHARED-ORIGIN | high (info for marked TestNet demos) | `review_web.py` (wallet connections, and pages that keep keys in the origin: Meshline, onesig) | §8.5 |
| UNKNOWN-GUARD-IN-STORAGE | medium | `review_web.py` (a gateway-hosted page whose only guard against paying twice is a record in browser storage, G181, G177) | §8.5 |
| SEND-NOT-ATOMIC | medium | `review_sends.py` (a `nep17 transfer` to a contract followed by `contract invokefunction`, G183) | §4.1 |
| NEOXP-HEX-ARG | medium (low for short or odd-length bytes) | `review_sends.py` (a plain `0x` + 40 hex argument to `neoxp contract run`, in a `*.neo-invoke.json` or as `neoxp contract deploy --data`: the byte-reversed account; short `0x` run arguments arrive as integers; typed odd-length `ByteArray` read as base64, G190) | §0 step 5 |
| APPLOG-TRIGGER | low | `review_sends.py` (`getapplicationlog` with `"All"`/`"System"`: no executions on C# nodes up to 3.11.3, G200) | §5.5 |
| MULTITRANSFER-ARGS | low | `review_sends.py` (`nep17 multitransfer` with several recipients in one argument or a flag after the recipients: refused with "invalid decimal format" / "send format must be…", G201) | §2.3 |
| WORKNET-HUYAO | low | `review_sends.py` (a `neo-worknet` command or `Neo.WorkNet` install: pre-Huyao rules on NuGet's 3.10.1, no blocks past Huyao on any version, G191) | §0 step 5 |
| SEND-FORCE-UNTESTED, MAMBA-INVOKE-UNTESTED / NEOXP-RUN-UNCHECKED | medium / low | `review_sends.py` (a send that skips or ignores a FAULTing test run: G112, G146, G83, G172) | §0 step 5 |
| RESEND-ON-UNKNOWN / CHECK-EVENT-NO-BACKUPS | medium / low | `review_sends.py` (a new send after check-event didn't confirm; check-event with one node only, G181; `CHECK-EVENT-TRUST-NODE`, medium: the node's state isn't checked against the state validators', G207, G209) | §5.5 |
| UNKNOWN-AS-FAILED / RPC-SINGLE-NODE | medium / low | `review_web.py` (a page or game that calls a missing app log or receipt "failed"; a config with one RPC URL, G181) | §5.5 |
| LOGIN-DOMAIN-FROM-REQUEST | high | `review_web.py` (a NEP-20 or SIWE login whose signed domain comes from the request's `Host`, G210) | §5.6 |
| NEP17-BY-SYMBOL | medium | `review_web.py` (`getnep17balances` results matched by symbol or name, G185) | §5.5 |
| ITERATOR-SESSION-ONLY | low | `review_web.py` (`traverseiterator` with no inline/`truncated` handling or in-VM read, G186) | §5.5 |
| FEE-NO-STANDIN / FEE-HARDCODED | low | `review_web.py` (`calculatenetworkfee` without the stand-in signer; a fixed fee shown to the user, G182) | §5.4 |
| WC-NO-NETWORK-CHECK | medium | `review_web.py` (WalletConnect `createConnection` with no network check, G136) | §5.4 |
| JAVA-HASH-TOSTRING | low | `review_web.py` (a neow3j `Hash160.toString()` compared as a string, G165) | §4.1 |
| BRIDGE-TO-BYTE-ORDER | high | `review_web.py` (bridge `_to` from base58 bytes or the big-endian line, G73) | §6.4 |
| BRIDGE-MSG-CALLER | medium | `review_neox.py`, `review_n3.py` (a message-bridge target with no ExecutionManager caller check, G113) | §6.4 |
| BRIDGE-MSG-ORIGIN | medium | `review_neox.py`, `review_n3.py` (a message-bridge target that checks the caller but never reads the message's sender, G113) | §6.4 |
| ORACLE-GW-FIXED-FEE | low | `review_neox.py` (calls `initiateOracleCall` in a file that never reads `sendingFee()`: a fee above the live one reverts `ExactFeeRequired`, G206) | §6.8 |
| ORACLE-GW-CALLER-QUERY | medium | `review_neox.py` (a public/external function with `string`/`bytes` parameters and no owner/admin check reaches `initiateOracleCall`: a caller who picks the URL writes the answer, G197) | §6.8 |
| ORACLE-GW-HOUSE-PAYS | medium | `review_neox.py` (a public/external function reaches `initiateOracleCall`, also through a helper in the same file, with `msg.value` neither compared with an amount nor passed on as the call's value, and no owner/admin check; a player check doesn't count: anyone can make the contract pay for requests, lost during a relay stall, G197) | §6.8 |
| ORACLE-GW-NO-DEADLINE | low | `review_neox.py` (a Gateway answer read in a file with no `block.timestamp` comparison: a late answer is still used, G197) | §6.8 |
| ORACLE-GW-UNCHECKED | medium | `review_neox.py` (a Neo Oracle Gateway answer read without checking `exists` and `responseCode == 0`, G197, G198) | §6.8 |
| NEOFS-NO-CONTENT-TYPE / NEOFS-CLEANUP-UNSCOPED / NEOFS-OPEN-DELETE | low / medium / medium | `review_web.py` (G176, G180/G178, G108) | §8.1 |
| SOL-* (14 rules) | high … info | `review_neox.py` | §7 |
| FORGE-ARGS-NOT-LAST | high | `review_sends.py` (a flag after `--constructor-args` in a `forge create` command becomes a constructor argument, G184) | §7 |

Tests: `python3 scripts/tests/test_review.py`. It has a flawed and a fixed snippet for each rule, and a gate that fails if any template has an unsilenced high or medium finding.

Every template passes `python3 scripts/review.py templates` (no unsilenced high or medium finding), checked 2026-12-16.

Deliberate cases are marked `review-ok`: a G66 refusal test, test inputs that use the reversed NeoFS hash on purpose, and the ERC-8004 template's `agent.example` stand-in, used only on a local Anvil fork. The test probes under `scripts/probes/` are throwaway contracts and are not reviewed as templates.
