# Neo N3 ↔ Neo X Bridge

**Sources:** `bane-labs/docs` `bridges/` (2026-09-09). `bane-labs/bridge-evm-contracts` and `bridge-neo-contracts` (2025-11-19). `@bane-labs/bridge-sdk-ts` 1.0.2 package source (2026-04-23). `AxLabs/bridge-examples-ts` (2026-02-20). `AxLabs/neox-bridge-devnet` (2026-07-02).
**Checked:** 2026-11-18; address byte order (§4a) from source 2026-11-23. **Run-verified:** partly. **Neo X side of a withdrawal ✅ 2026-11-24**: live T4 `eth_call` (all `withdrawNative` revert paths) and a real `withdrawNative` on an Anvil T4 fork (`templates/neox-bridge-withdraw-cli`, `scripts/verify_bridge_withdraw.sh`, `recipes/neox-bridge-withdraw.md`). **Native bridge both ways ✅ 2026-12-03 on `AxLabs/neox-bridge-devnet`** with a hand relay (`scripts/verify_bridge_devnet.sh`): deposits N3 → Neo X (EOA and contract recipient, `claimNative` on Neo X), withdrawals Neo X → N3 (display-order and byte-reversed `_to`, contract recipient, `claimNative` on N3); §9. **Real T4 → N3 TestNet withdrawal sent 2026-12-03** (§4b): mined on T4, **not relayed to N3 through 2026-12-07** (hard-fork relay stall). **Token bridge (NEO) and message bridge both ways ✅ 2026-12-03 on the same devnet** (`verify_bridge_devnet.sh` steps 3–4; §5, §6, §9).
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/bridge.md`](../gotchas/bridge.md).

---


**Deployed vs source (refmap, 2026-12-07):** the live Bridge implementation on Neo X MainNet (`0x671bcb1b…35c6`) and T4 (`0x7ad472d4…b3ca`) has every selector of `BridgeImpl.sol` in `bane-labs/bridge-evm-contracts` `a70b698` **except `setMinTokenWithdrawalAmount(address[],uint256[])`**: the repo and the deployed code differ. `knowledge/reference/neox-system-contracts.md`.
## 1. Three bridges in one system

| Component | Moves | Direction names |
|---|---|---|
| **Native bridge** | GAS (N3, 8 decimals) ↔ native GAS (Neo X, 18 decimals) | N3→X = *deposit*, X→N3 = *withdrawal* |
| **Token bridge** | Registered NEP-17 ↔ ERC-20 pairs (e.g. NEO on N3 ↔ NEO ERC-20 on Neo X) | same |
| **Message bridge** | Arbitrary payloads, including **executable cross-chain calls** | N3→EVM, EVM→N3 |

**Security model:** validators watch each chain and sign the new hash-chain root. A single **relayer** collects **5 validator signatures** (the multisig threshold) and submits batches to the destination contract. That contract checks the signatures against BridgeManagement and recomputes the root. Each token and direction keeps its own `(nonce, root)` hash chain.
**Timing:** typically **1–2 minutes** per transfer. On TestNet that held for **deposits only** (2026-12-07: N3 → T4 in under a minute); T4 → N3 withdrawals were stalled from 2026-12-03 to at least 2026-12-07 (§4b). Message relay takes "a couple of seconds" plus execution.

**Separate system:** the **Chainlink CCIP bridge** (app.transporter.io) for WETH and USDC.e to other chains. MainNet WETH `0xCFB6EE7f9E42f4A3406221FA5B5578b026EB08Cf`, USDC.e `0x028447684F3fFb6d27042D6c3Da7B088332c6576`.


> **Hard forks can stall the relay (2026-12-08).** After Huyao went live on N3 TestNet (2026-12-03/04), Neo X T4 → N3 TestNet native withdrawals stopped being relayed (N3 `nativeWithdrawalNonce` stuck at 564 while T4 reached 570; N3 → Neo X deposits kept working). The cause is the new N3 node version for the hard fork; a fix is in progress (confirmed by the bridge maintainers (AxLabs), 2026-12-08). **Before relying on a withdrawal around a hard fork, compare the two nonces** (N3 bridge `nativeWithdrawalNonce` vs the latest `NativeWithdrawal` nonce on Neo X); a gap that doesn't close within minutes means the relay is down, and the funds wait, not lost. Watch MainNet around Huyao (block 15,990,000, ≈ 2026-12-24).

## 2. Contract addresses

**Neo X** (same on MainNet and TestNet T4)
| Contract | Address |
|---|---|
| TokenBridge (native + token) | `0x1212000000000000000000000000000000000004` |
| BridgeManagement | `0x1212000000000000000000000000000000000005` |
| MessageBridge | `0x1212000000000000000000000000000000000009` |
| ExecutionManager | `0x85776439bbE26A3B6F91baB0fb8Ef3fDc769f385` |

**Neo N3** (from `bridge-neo-contracts` README)
| Contract | MainNet | TestNet (for T4) |
|---|---|---|
| NeoXBridgeManagement | `0x148b3e0ca4f77476252862645e58f06b2562c414` | `0x7c83816fb00b95b87119f7e28f7b044e4ac7bac8` |
| NeoXBridge (native + token) | `0xbb19cfc864b73159277e1fd39694b3fd5fc613d2` | `0x2ba94444d43c9a084a5660982a9f95f43f07422e` |
| MessageBridge | `0xde9cc59df7484ae2f2d2c1ce7a66dccbd5c8bd11` | `0xde9cc59df7484ae2f2d2c1ce7a66dccbd5c8bd11` ✅ |
| ExecutionManager | `0x1c8a07253c148555bb22cfd514ef7f8777b0dfea` | `0x1c8a07253c148555bb22cfd514ef7f8777b0dfea` ✅ |

✅ **All N3 hashes above verified on-chain 2026-11-18.** MessageBridge and ExecutionManager really do share hashes across networks (same deployer + NEF + name), with different contract IDs (G45 resolved).
UIs: MainNet **xbridge.neo.org**, TestNet **testnet.bridge.banelabs.org**.

---

## 3. GAS: N3 → Neo X (deposit)
Call **`NeoXBridge.depositNative(from: Hash160, to: Hash160, amount: Integer, maxFee: Integer[, feeSponsor: Hash160])`** on N3.
- `to` = the Neo X `0x…` address, passed as a `Hash160` hex value exactly as the SDK does (`contractParam('Hash160', to)`). Don't byte-reverse it yourself.
- `amount` and `maxFee` in **datoshi** (GAS 8 decimals). The deposit aborts if the bridge's current fee > `maxFee`. Amounts have to be within the configured min/max, and the fee is always < min deposit.
- **Signer scope: `CustomContracts` with `allowedContracts = [GAS]`.** The bridge contract calls `GAS.transfer(from, …)` itself, so `CalledByEntry` isn't enough. This is what `bridge-sdk-ts` does (G42).
- On Neo X, the relayer credits `amount × 10^10` wei to `to`.
- **After sending, check the bridge's own event** with `python3 scripts/n3_contract.py check-event <rpc1>,<rpc2> <txid> <bridge hash> NativeDeposit`. HALT and a GAS `Transfer` alone don't prove the deposit was recorded. Exit 3 means the outcome is unknown: don't deposit again (G181). Take the bridge's hash from the chain or the bridge SDK config, never converted by hand (G71).
- **TestNet values, read live 2026-12-07** (read them live, they can change): `nativeDepositFee` 0.01 GAS, `minNativeDeposit` 0.1 GAS, `maxNativeDeposit` 100,000 GAS, max total deposited 4.5 M GAS (3,910,392 deposited). `getNativeBridge()` returns `[paused, totalDeposited, [depositNonce, depositRoot], [withdrawalNonce, withdrawalRoot], [fee, min, max, maxWithdrawals (100), maxTotalDeposited, GAS hash (LE bytes), 0]]`. A TestNet `depositNative` cost **0.0082 GAS** (sysfee 0.00812445 + netfee 0.00007891, tx `0x987b09d0…`), more than the devnet's ≈ 0.0014 (ExecFeeFactor 1 there).
- **Signer: `[GAS]` alone is enough**: a TestNet deposit (2026-12-07) had `allowedcontracts` [GAS] only and HALTed. The devnet runs listed [GAS, bridge] (§9), which also works.
- ⚠️ **If `to` is a contract on Neo X, the GAS is not sent.** It becomes a *claimable* (`NativeClaimable` event), and **anyone** must call `TokenBridge.claimNative(nonce)` to push it to `to` (G43).

## 4. GAS: Neo X → N3 (withdrawal)
Call **`TokenBridge.withdrawNative(address _to, uint256 _maxFee)` payable** at `0x1212…0004`.
- `msg.value` = amount **+ fee**. Reverts: `InsufficientFee` if `msg.value < fee`, `MaxFeeExceeded` if fee > `_maxFee`, `AmountBelowMinAmount` / `AmountExceedsMaxAmount`.
- ⚠️ **`msg.value − fee` must be a multiple of 10^10 wei** (N3 GAS has 8 decimals), otherwise it reverts with **`InvalidAmount`** (G44).
- `_to` = the N3 account's script hash **in display order**: the same 40 hex digits as the `0x…` script hash that neo-cli, Neo-Express, explorers and RPC parameters show (neon-js: `'0x' + wallet.getScriptHashFromAddress(n3Address)`; neow3j: `Hash160.toString()`; NeoGo: the **"LE"** value of `util convert`, G71). **Not** the bytes inside the base58 address, which are the stored order and are reversed (G12, G73). *Run-verified on the devnet 2026-12-03 (§4a, §9).*
- ⚠️ **If the N3 recipient is a contract, the GAS isn't sent.** The N3 bridge stores a *claimable* (`NativeClaimable` event), and anyone must call `NeoXBridge.claimNative(nonce)` on N3. It also becomes claimable if the GAS transfer returns false. Mirror of G43. *(From source: `NativeBridgeImpl.executeNativeTokenTransfers`, 2026-11-23.)*
- The Neo X tx also needs the usual fees (tip ≥ 20 gwei, G7). It used **61,819 gas** (≈ 0.0025 GAS at 40 gwei).
- **Read the live config:** `nativeBridge()` returns `(bool paused, (nonce, root) depositState, (nonce, root) withdrawalState, (fee, minAmount, maxAmount, maxDeposits, decimalScalingFactor) config)`; also check `bridgePaused()` and `withdrawalsPaused()`. **Live 2026-11-24:** T4 fee **0.01 GAS**, min **0.1 GAS**, max 100,000 GAS, scaling 10 (10^10 wei); MainNet fee **0.03 GAS**, min 0.1, max 100,000 (read-only `eth_call`). These are governance-set, so read them; don't hard-code.
- Event: `NativeWithdrawal(uint256 indexed nonce, address indexed to, uint256 amount, address from, bytes32 withdrawalHash, bytes32 withdrawalRoot)`. **`amount` is in N3 datoshi** (wei ÷ 10^10).
- All four reverts confirmed on live T4 by simulation (2026-11-24): `InvalidAmount` (G44), `AmountBelowMinAmount`, `AmountExceedsMaxAmount`, `MaxFeeExceeded`. A withdrawal to an N3 contract does **not** revert on Neo X; the claimable only shows up on N3.
- **Simulating without an account** (`eth_call` + state override for a dummy sender's balance): the balance must cover `value` + gas cap × `maxFeePerGas` (G79).

### 4a. Address byte order across the bridge (from source; EVM side run-confirmed 2026-11-24; N3 side 2026-12-03 on the devnet)
**Rule, both directions: the 20 bytes of the EVM `address` equal the N3 `Hash160` in display order (`0x…`).** The bytes are never reinterpreted as N3 stored order.

Why this is fixed by the contracts, not by convention: each direction keeps one hash chain, and the destination contract recomputes it and must match the root the validators signed (§1).
- Neo X `NativeBridgeLib._hashNativeBrideOp(nonce, to, amount)` = `keccak256(abi.encodePacked(uint256 nonce, address to, uint256 amount))`, so `to` enters the hash as its 20 bytes in the order the hex is written.
- N3 `NativeBridgeLib.concatNativeBridgeOpData` builds `amount(32 B, LE) ‖ to.toByteString() (stored order) ‖ nonce(32 B, LE)` and then **reverses the whole array** before `keccak256`. After the reverse: nonce big-endian, `to` in **display order**, amount big-endian, i.e. the same layout as `abi.encodePacked`.
- The N3 contract then pays `GAS.transfer(bridge, withdrawal.to, …)`, where `withdrawal.to` is the `Hash160` whose display form equals the EVM `_to` hex. The contract tests build the hash the same way (`TestHelper.concatDepositData`: `reverseArray(recipient.toArray())` then reverse all; neow3j `Hash160.toArray()` is big-endian = display order).
- The token bridge does the same (`TokenBridgeLib.concatTokenBridgeOpData` ↔ `_hashTokenBridgeOp(neoN3Token, neoXToken, nonce, to, value)`), so **`neoN3Token` in Neo X token configs is also in display order**.
- Deposits (N3 → Neo X) use the same function, which is why passing the Neo X address as a `Hash160` hex string to neon-js (`contractParam('Hash160', '0x…')`, which pushes the reversed bytes) delivers to that same address (§3).

**Worked example** (the address from G71): N3 address `Nhfg3Tbpwog…` → base58 payload (stored order) `ee9ea22c…48b2` → display form `0xb248508f…9eee`. Withdraw with `_to = 0xb248508f…9eee`. Passing `0xee9ea22c…48b2` sends the GAS to a different, valid-looking account that almost certainly nobody controls, so the GAS is lost (G73).

Neither `@bane-labs/bridge-sdk-ts` 1.0.2 (EVM side is a plain ABI wrapper) nor `bridge-evm-contracts`' ops CLI (`ops/commands/bridgeWithdrawals.ts`, `parseAddress`) converts N3 addresses: they take a hex `address` and pass it through. The conversion is your job. The relayer/validator source (`bane-labs/bridge`) isn't public, but it can't change the rule, because the N3 contract only accepts withdrawals whose recomputed root matches the signed one.

**EVM side run-confirmed 2026-11-24** (Anvil T4 fork): the `NativeWithdrawal.withdrawalHash` equals `keccak256(uint256 nonce ‖ _to ‖ uint256 amountDatoshi)` with `_to` = `0xb248508f…9eee` as written, and neon-core's `getScriptHashFromAddress` gives that display form (same as NeoGo's "LE", G71). **N3 side run-confirmed 2026-12-03** (devnet, `scripts/verify_bridge_devnet.sh`): a withdrawal with `_to` = display form of a random N3 script hash credited exactly that account (0.4 GAS → +40,000,000 datoshi); the same withdrawal with the bytes reversed credited the **reversed** hash instead (0.2 GAS), with no revert or warning anywhere (G73). The N3 contract accepted the batch with the **Neo X `withdrawalRoot` bytes unchanged**, so both chains compute byte-identical roots. Deposits likewise: the Neo X bridge accepted the N3 `nativeDepositRoot` bytes unchanged, and the N3 `NativeDeposit` event's `Recipient` ByteString is the stored order (reverse it to get the EVM address).

### 4b. Real T4 → N3 TestNet withdrawal (2026-12-03)
`withdraw.ts --to <maintainer's NeoLine address> --amount 0.1 --keystore t4-account --send` (`scripts/verify_bridge_withdraw.sh` step 6): T4 tx `(tx omitted)`, block 11,418,831, 61,819 gas at 40 gwei (0.00247276 GAS) + 0.1 + 0.01 bridge fee; `NativeWithdrawal` nonce **565**, `to` `0xec0e4523…e0c8` (display order), 10,000,000 datoshi. **It was not relayed to N3 TestNet:** the NeoXBridge `nativeWithdrawalNonce` stayed at 564 and the recipient's balance didn't change, through 2026-12-07, while T4 withdrawals 565–570 waited (570 = a 0.1 GAS withdrawal to a TestNet account, `_to` in the right byte order) and deposits were delivered (1173 of 1173). This is the hard-fork relay stall in the box under §1; the docs' "1–2 minutes" did not hold. Don't promise TestNet withdrawal timing to users; poll `nativeWithdrawalNonce` on the N3 bridge. A page should show this: read both nonces and show "relayed so far" per direction.
Sources: `bane-labs/bridge-evm-contracts` main `a70b698` (2025-11-19) `contracts/library/NativeBridgeLib.sol`, `TokenBridgeLib.sol`, `bridge/BridgeImpl.sol`; `bane-labs/bridge-neo-contracts` main `9a697e3` (2025-11-19) `lib/NativeBridgeLib.java`, `lib/TokenBridgeLib.java`, `bridge/NativeBridgeImpl.java`, `src/test/.../TestHelper.java`; neon-js master `packages/neon-core/src/wallet/core.ts` `getScriptHashFromAddress` (returns `reverseHex` of the payload); neow3j main `core/.../types/Hash160.java`. Read 2026-11-23.

## 5. NEP-17 ↔ ERC-20 (token bridge)
- N3: `NeoXBridge.depositToken(token, from, to, amount, maxFee[, feeSponsor])`. The fee is paid in **GAS** (`tokenDepositFee(token)`). Only **registered** tokens are accepted (`isRegisteredToken`, `getRegisteredTokens`); anything else aborts with "Unregistered token" or "Token not registered". **Signer scope: `CustomContracts` [GAS, token]** (`CheckWitness` runs inside GAS and the token; the bridge needn't be listed). `CalledByEntry` → `Fee transfer failed`; [GAS, bridge] → `Token transfer failed` (G42, run 2026-12-03).
- Neo X: `TokenBridge.withdrawToken(neoXToken, to, amount)` **payable**: `approve(bridge, amount)` first (it pulls with `transferFrom`), fee in GAS as `msg.value` (`tokenBridges(neoXToken).config.fee`).
- Each pair has its own fee, min, max and **a `decimalScalingFactor` on each side** (max 36). Devnet NEO pair: N3 config scaling **0**, fee 0.1 GAS, min 1, max 10,000 NEO; Neo X config scaling **18**, fee 0.1 GAS, min 10^18, max 10^22 wei. So a Neo X withdrawal must be a whole number of NEO (multiple of 10^18 wei) or it reverts `InvalidAmount`; min/max are checked on the wei amount first (G115).
- Read state: Neo X `tokenBridges(neoXToken)` → `(paused, (depositNonce, depositRoot), (withdrawalNonce, withdrawalRoot), (neoN3Token, fee, minAmount, maxAmount, maxDeposits, decimalScalingFactor))`; N3 `getTokenBridge(token)` → `[paused, [nonce, root], [nonce, root], [neoXToken (stored order), fee, minAmount, maxAmount, maxWithdrawals, decimalScalingFactor]]`, also `tokenDepositNonce/Root`, `tokenWithdrawalNonce/Root(token)`.
- Events: N3 `TokenDeposit(neoN3Token, neoXToken, nonce, to, amount, from, depositHash, newRoot)` (Hash160s in stored order; `amount` already divided by the N3 scaling), Neo X `TokenDeposit(neoXToken, nonce, to, amount)` / `TokenDepositRootUpdate`; Neo X `TokenWithdrawal(neoXToken, neoN3Token, nonce, to, amount, from, withdrawalHash, withdrawalRoot)` (amount in N3 units), N3 `TokenWithdrawal(token, nonce, to, amount)` / `TokenClaimable` / `TokenClaim`.
- **Contract recipients:** on Neo X a token deposit to a contract is **paid directly** (ERC-20 `transfer` succeeds; `TokenClaimable` only if it fails). On N3 a withdrawal to a contract is always a `TokenClaimable`; anyone calls `claimToken(token, nonce)`; it fails for good if the contract's `onNEP17Payment` refuses the token (e.g. the N3 MessageBridge takes only GAS) (G43, G116).
- Hash per op: `keccak256(neoN3Token ‖ neoXToken ‖ nonce(32 B) ‖ to ‖ amount(32 B))`, both token addresses and `to` in display order; roots chain per token pair; validator signatures exactly as for the native bridge (§9).
- ⚠️ The docs' example NEO ERC-20 address on T4 (`0xc28736dc…828f`) **has no code** (checked 2026-11-18, G57). Get bridged-token addresses from the bridge's registered-token config or the bridge UI.
- The user docs' quick-start still says "only GAS". The contracts, SDK and examples support registered NEP-17s, but **which tokens are registered on MainNet hasn't been checked**.
- Measured on the devnet (2026-12-03, ExecFeeFactor 1): N3 `depositToken` 133,146–137,146 datoshi; Neo X `withdrawToken` 87,062 gas (138,362 first ever) + `approve` 46,367; Neo X relay `depositToken` 122,523–195,735 gas (1–2 deposits); N3 relay `withdrawToken` 81,164–231,324 datoshi (1–4 withdrawals); N3 `claimToken` ≈ 52,000.

## 6. Message bridge (cross-chain calls)
**Not automatic:** messages are relayed, but **someone must call `executeMessage(nonce)` on the destination chain.** Bane Labs doesn't run an executor (G46). **Run both ways on the devnet 2026-12-03** (`scripts/probes/bridge-relay/message.ts`); names below are from that run (`bridge-evm-contracts` `230563c`, `bridge-neo-contracts` `e342a95`). The docs use other names (`MessageDeposit`, `MessageExecuted`, `getResult`, `ExecutionResult`) that these sources don't have; check the deployed ABI before relying on either.

**Live TestNet config (read-only, 2026-12-03):** Neo X `0x1212…0009` `sendingFee` 0.035 GAS, `maxMessageSize` 800, `executionWindowSeconds` 604,800; N3 `0xde9cc5…bd11` `sendingFee` 3,500,000 (0.035 GAS), `maxMessageSize` 800, `executionWindowMilliseconds` 1,209,600,000, `maxNrMessages` 10; nonces in sync both ways (N3→X 54, X→N3 75), and `getEvmExecutionResult` exists on T4 while `getResult` doesn't. Three message types on both sides: **executable** (0), **store-only** (1, just data, readable but not executable), **result** (2, sends the stored result of an executed message back). Limits, units and result formats differ per side (G117).

### Neo X → N3 (EVM calls an N3 contract)
1. Serialise the N3 call with the N3 ExecutionManager's `serializeCall(target, method, callFlags, args)` (a read-only `invokefunction`; it is `StdLib.serialize([target, method, callFlags, args])`), or the bridge SDK's `serializeCall`, or Java `getSerializedN3MethodCall`. Use the narrowest `callFlags` that still work and test-invoke the call first: a call that FAULTs on N3 can never be executed (G114).
2. On Neo X: `MessageBridge.sendExecutableMessage{value: sendingFee}(rawMessage, storeResult)` (or `sendStoreOnlyMessage(bytes)`, `sendResultMessage(nonce)`). Event `MessageSend(nonce, sender, encodedMetadata, message, messageHash, newEvmToNeoRoot)`.
3. The relayer calls N3 `storeMessages(root, signatures, [[nonce, [metadataBytes, rawMessage]], …])`: events `EvmToNeoRootUpdate` and `Store(nonce, metadataBytes)`. Metadata on N3 is `StdLib.serialize([type, timestamp, sender, storeResult|relatedNonce])`; the contract has `serializeMetadataExecutable/StoreOnly/Result` helpers for relayers.
4. On N3: anyone calls `executeMessage(nonce)`. The ExecutionManager calls the target (so the target's caller is the ExecutionManager; origin via `getExecutingNonce()` + `getMetadata(nonce)`, G113). Events: target events + `Execution(nonce, totalChunks, chunkIndex, result)` (chunked if the serialized result exceeds `maxMessageSize`).
5. Read: `getExecutableState(nonce)` → `[executed, expiration ms]`, `getNeoExecutionResult(nonce)` (stored if `storeResult`), `getMessage/getMetadata(nonce)`.
6. Optional reply: N3 `sendResultMessage(nonce, feeSponsor, maxFee)` → a result message to Neo X, where `getNeoExecutionResult(nonce)` returns the StdLib bytes (e.g. `0x21010d` = Integer 13).

### N3 → Neo X (N3 calls an EVM contract)
1. ABI-encode `AMBTypes.Call { address target; bool allowFailure; uint256 value; bytes callData }` as a tuple (≥ 192 bytes before calldata; N3 max message 800 bytes on the devnet).
2. On N3: `MessageBridge.sendExecutableMessage(rawMessage, storeResult, feeSponsor, maxFee)` (or `sendStoreOnlyMessage(raw, feeSponsor, maxFee)`, `sendResultMessage(nonce, feeSponsor, maxFee)`); signer scope `CustomContracts` [GAS] for the fee payer (`CalledByEntry` → `Fee transfer failed`). The nonce is the return value or comes from `MessageSend(nonce, metadataBytes, rawMessage, messageHash, newRoot)`. **The recorded sender is the calling script hash, i.e. the entry script when a wallet calls directly (G113).**
3. The relayer calls Neo X `storeMessages(root, signatures, [(nonce, abi.encode(metadata), message)])`: events `NeoToEvmRootUpdate` and `Store(nonce, metadata)`. Then anyone calls `executeMessage(nonce)` (payable: send exactly `call.value`). `allowFailure` decides what a failing target does (G114). Read `getExecutableState(nonce)` → `(executed, expirationTimestamp s)`, `getEvmExecutionResult(nonce)` → `(success, returnData)`, `getEvmMessage(nonce)`, event `Execution(nonce, (success, returnData))`.
4. Optional reply: Neo X `sendResultMessage{value: sendingFee}(nonce)`; on N3 `getEvmExecutionResult(nonce)` returns `abi.encode((bool, bytes))`.

**Measured on the devnet (2026-12-03):** N3 `sendExecutableMessage` 82,125–86,125 datoshi + 0.1 GAS fee; Neo X `sendExecutableMessage` ≈ 58,000–109,000 gas + 0.1 GAS; Neo X `storeMessages` for 4 messages 1,168,187 gas (1 result message 246,788); Neo X `executeMessage` 251,217 (view call) – 282,827 gas; N3 `storeMessages` for 6 messages 723,424 datoshi; N3 `executeMessage` 12,106–32,109 datoshi.

**Design implications:** cross-chain calls are **asynchronous** (minutes) and need an executor (your backend, a keeper, or the user). Avoid reading fast-changing state across chains. Design for idempotency and expiry. Authenticate the origin through the ExecutionManager + metadata, never through `msg.sender`/the caller (G113).

## 7. Tooling
- **`templates/neox-bridge-withdraw-cli`** (this repo): viem + neon-core CLI for Neo X → N3 GAS withdrawals: address conversion, live config, rounding, contract-recipient check, simulation, Anvil send. ✅ 2026-11-24.
- **`@bane-labs/bridge-sdk-ts`** (ESM, v1.0.2): `EvmMessageBridgeFactory` (viem), N3 `MessageBridge`, native and token bridge classes, `neonAdapter` (ESM wrapper over neon-js). It handles signer scopes for you.
- **`AxLabs/bridge-examples-ts`**: npm scripts per operation (`neo:nb:deposit`, `evm:nb:withdraw`, `neo:tb:deposit`, message-bridge examples…), configured via `.env` (no quotes or semicolons).
- **`AxLabs/neox-bridge-devnet`**: `docker compose up` gives a local **N3 (RPC :40332) + Neo X (RPC :8562) + bridge contracts + relayer infra** (RabbitMQ, Grafana) with pre-funded accounts. **The best place to test cross-chain code.** Clone with `--recurse-submodules`.
- Java: the N3 bridge contracts are written with **neow3j** (`./gradlew neow3jCompile`), which makes them a good reference for Java contract style.

## 8. Checklist
- [ ] GAS deposits to Neo X **contracts** need a `claimNative(nonce)` step (token deposits arrive directly). Withdrawals to N3 contracts need `claimNative`/`claimToken`, and the contract must accept that token (G116).
- [ ] Withdrawal amounts after fee are multiples of 10^10 wei (GAS).
- [ ] Withdrawal `_to` = N3 script hash in display order (`0x…`), not the base58 payload bytes (§4a, G73). Withdrawals to N3 **contracts** need `claimNative(nonce)` on N3.
- [ ] N3 deposit signer scope `CustomContracts` [GAS (+ token)].
- [ ] Read live `fee`/`sendingFee`, min and max from the contracts. Always pass a `maxFee`.
- [ ] Message bridge: plan who calls `executeMessage`, and handle expiry; don't trust the metadata sender of wallet-sent N3 messages (G113); test-invoke N3 calls before sending them from Neo X (G114).
- [ ] Token withdrawals: approve first; amount a multiple of 10^scaling (G115).
- [ ] Get bridged ERC-20 addresses from the bridge, not doc examples (G57).

## 9. Local end-to-end testing on `AxLabs/neox-bridge-devnet` (run 2026-12-03)
**What the devnet gives you:** a Neo X node (geth fork `bane-labs/go-ethereum` v0.5.1, chain id **2312051126**, RPC :8562, dBFT single node, min tip 1 gwei), a neo-cli **3.9.1** N3 privnet (:40332, network magic from `getversion`), all bridge contracts deployed and configured (native bridge: N3 side GAS, min deposit 1 GAS, deposit fee 0.1 GAS; Neo X side fee 0.001 GAS, min 0.1; NEO token bridge registered), funded public test wallets (`tools/neon3-funding/neon3-wallets`, `tools/neox-funding/neox-wallets`, empty passwords), 2 validators, threshold 2. **What it doesn't give you: a relayer or validators.** `RELAYER_AND_VALIDATOR.md` points at `bane-labs/bridge`, which is **private (404)**, so nothing crosses between the chains by itself.

**Hand relay** (`scripts/probes/bridge-relay/relay.ts`, neon-js 5.10.1 + viem + cast): does one relayer round with the devnet's public validator wallets.
- **Neo X → N3:** collect `NativeWithdrawal` events with nonce > N3 `nativeWithdrawalNonce`; take Neo X's `nativeBridge().withdrawalState.root` as is; each validator signs `toByteArray(Runtime.getNetwork()) ‖ toByteArray(linkedChainId) ‖ root` (NeoVM integer bytes: little-endian, minimal; chain id 2312051126 → 5 bytes `b63ace8900`) with **secp256r1 + SHA-256** (`CryptoLib.verifyWithECDsa(…, secp256r1SHA256)`, 64-byte r‖s); the relayer account calls `withdrawNative(root, Map<pubkey, sig>, [[nonce, to, amount], …])`. Verification is in `BridgeManagement.verifyValidatorSignatures`.
- **N3 → Neo X:** read `NativeDeposit` notifications (`Nonce, Recipient, Amount, Depositor, DepositHash, NewDepositRoot`), take N3's `nativeDepositRoot` bytes as is; each validator signs `keccak256(abi.encodePacked(block.chainid, root))` as an **EIP-191 personal message** (`cast wallet sign <32-byte hash>`); relayer calls `depositNative(root, (v,r,s)[] in validator order, (nonce, to, amount)[])`; `amount` stays in N3 units and the contract scales by 10^10.
- Measured (devnet): N3 `depositNative` from a user ≈ 0.0014 GAS execution (139,151–145,151 datoshi at the devnet's ExecFeeFactor 1); Neo X `depositNative` batch of 2: 178,331–212,315 gas; Neo X `withdrawNative` 61,860–61,872 gas (113,172 for the first ever, cold storage); N3 `withdrawNative` batch of 3: 170,288 datoshi; N3 `claimNative` 51,075 datoshi.

- **Token bridge** (`token.ts`): same signatures as native, but per token pair: N3 → Neo X the relayer calls `depositToken(neoXToken, root, sigs, [(nonce, to, amount)])` with N3's `tokenDepositRoot` bytes as is; Neo X → N3 `withdrawToken(token, root, Map<pubkey, sig>, [[nonce, to, amount]])` with Neo X's token `withdrawalRoot` as is.
- **Message bridge** (`message.ts`): N3 → Neo X `storeMessages(neoToEvmRoot, sigs, [(nonce, abi.encode(metadata), message)])`, Neo X → N3 `storeMessages(evmToNeoRoot, Map<pubkey, sig>, [[nonce, [StdLib metadata, message]]])`. The relayer must **translate the metadata** (N3 StdLib struct ↔ ABI tuple, sender bytes reversed between N3 stored order and the EVM address); the probe checks `keccak256(encodePacked(nonce, type, timestamp, sender, storeResult|relatedNonce, message))` against N3's `messageHash` before sending. Same root/signature scheme as the other bridges.
- The devnet's N3 deployer starts with 10 NEO; `token.ts fund-n3 <n>` tops it up from the node's consensus wallet the way the devnet's funding job does (`openwallet` with the published password + `sendtoaddress`). `token.ts n3-sink` deploys a small N3 contract (`n3-sink/`, NeoGo 0.124.0) that accepts any NEP-17 and records calls (10 GAS deploy fee).

**Confirmed there:** G42 (a `CalledByEntry` signer makes N3 `depositNative` FAULT with `Fee transfer failed`; `CustomContracts` [GAS, bridge] works), G43 on **both** sides (contract recipients get `NativeClaimable`; anyone can `claimNative(nonce)`, a second claim aborts `No claim found`), G73 both orders (§4a). **Token and message bridges (steps 3–4; steps 1–4 take ≈ 6.5 min):** G42 for `depositToken` and message fees, G73 for tokens, G43 (corrected: tokens to Neo X contracts arrive directly), G113–G117.

**Setup traps** (G107): Colima only shares `$HOME`, so clone under `$HOME`; submodules use `git@github.com:` URLs (use `git -c url."https://github.com/".insteadOf=git@github.com: submodule update --init --recursive`); `docker compose` and `buildx` plugins needed (`brew install docker-compose docker-buildx`, link into `~/.docker/cli-plugins`); run `npx hardhat compile` in `bridge-evm-contracts` once (in `node:20`) or the Neo X deploy stops at `Cannot find module '../../typechain-types'`; the devnet's EVM keystores have a capital `Crypto` key that Foundry rejects (`missing field crypto`), so hand cast a copy with the key renamed; re-running the Neo X deploy job on a used chain hits G66 inside the job (1 wei tip), so reset instead; **`docker compose stop`/`start` leaves the Neo X chain stuck at block 2** (unclean geth shutdown), so recreate all six services (`up -d --force-recreate …`, same addresses) after a stop. Full steps: `recipes/neox-bridge-devnet.md`.

