# Gotchas: N3 ↔ Neo X bridge

Read this when the task involves bridge deposits, withdrawals, claims, the token/message bridges, the local bridge devnet. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G42](../gotchas.md#g42) (signer scopes for deposits and message fees).

<a id="g43"></a>
### G43 · Bridge
**Gotcha:** **GAS** bridged N3 → Neo X **to a contract address is not delivered**: the EVM bridge records a *claimable* (`NativeClaimable`) instead of sending. **Tokens are different on Neo X:** `depositToken` calls the ERC-20 `transfer` to the contract directly, which succeeds, so a contract recipient is paid at once (`TokenDeposit` event); a `TokenClaimable` appears only if that transfer fails.

**Fix:** Someone (anyone) must call `claimNative(nonce)` (or `claimToken(token, nonce)` after a failed token transfer) on `0x1212…0004`. Prefer bridging GAS to an EOA, then forwarding. **On the N3 side, Neo X → N3 withdrawals to a contract become claimable for both GAS and tokens** (`BridgeHelper.isContract`), and also when the transfer returns false: anyone calls `NeoXBridge.claimNative(nonce)` / `claimToken(token, nonce)` on N3, and the claim can be stuck if the contract refuses the token (G116). **There's no getter for a waiting claim on N3:** test-run `claimNative(nonce)` (`invokefunction`, free): FAULT `No claim found` = nothing to claim, HALT = a claim is waiting (checked 2026-12-07 on TestNet and the devnet).

**Confirmed:** `bridge-evm-contracts` `BridgeImpl._executeNativeTransfers`, 2026-11-18. N3 side from source 2026-11-23 (`bridge-neo-contracts` `NativeBridgeImpl.executeNativeTokenTransfers`). **Both sides run-confirmed 2026-12-03** on `AxLabs/neox-bridge-devnet` (`scripts/verify_bridge_devnet.sh`, hand relay): deposit to a Neo X contract → `NativeClaimable`, balance 0, `claimNative(nonce)` from another account pays it; withdrawal to an N3 contract (MessageBridge) → `NativeClaimable`, `claimNative` from another account pays it, a second claim aborts `No claim found`. **Token bridge run 2026-12-03** (same devnet, `verify_bridge_devnet.sh` step 3): 1 NEO deposited to a Neo X contract arrived directly (balance 10^18, no claimable); 1 NEO withdrawn to an N3 contract → `TokenClaimable`, `claimToken` from another account paid it, second claim `No claim found`

<a id="g44"></a>
### G44 · Bridge
**Gotcha:** `withdrawNative` on Neo X reverts with `InvalidAmount` unless `msg.value − fee` is a **multiple of 10^10 wei** (N3 GAS = 8 decimals). Also `InsufficientFee`, `MaxFeeExceeded`, min/max checks.

**Fix:** Round the amount down to 8-decimal precision, then add the exact fee. Pass a `_maxFee` ≥ the current fee.

**Confirmed:** `bridge-evm-contracts` `BridgeImpl.withdrawNative`, 2026-11-18; **confirmed live on T4 2026-11-24** by `eth_call`: unrounded amount → `InvalidAmount()`, plus `AmountBelowMinAmount`, `AmountExceedsMaxAmount`, `MaxFeeExceeded` (`scripts/verify_bridge_withdraw.sh`)

<a id="g45"></a>
### G45 · Bridge
**Gotcha:** The `bridge-neo-contracts` README lists the **same** N3 MessageBridge (`0xde9cc5…bd11`) and ExecutionManager (`0x1c8a07…dfea`) hashes for MainNet and TestNet.

**Fix:** **The README is correct.** Both exist on both networks with different contract IDs (MainNet 480/479, TestNet 2782/2781). N3 contract hashes depend only on deployer + NEF checksum + name (n3-core §3), so an identical deployment gives an identical hash. Don't assume N3 hashes differ per network.

**Confirmed:** `getcontractstate` on MainNet + TestNet, 2026-11-18

<a id="g46"></a>
### G46 · Bridge
**Gotcha:** Message-bridge messages are relayed but **never executed automatically**. Bane Labs runs no executor.

**Fix:** Your app (backend/keeper/user) must call `executeMessage(nonce)` on the destination chain after the `Store`/`MessageDeposit` event, and handle expiry.

**Confirmed:** xdocs `messaging-bridge/n3-to-evm.md`, 2026-11-18

<a id="g57"></a>
### G57 · Bridge
**Gotcha:** The Neo X docs' example address for the **NEO ERC-20 on T4** (`0xc28736dc83f4fd43d6fb832Fd93c3eE7bB26828f`) has **no code**.

**Fix:** Look up the current bridged-token address from the bridge contract's registered tokens (`isRegisteredToken`/token config) or the bridge UI, not from doc examples.

**Confirmed:** Live `eth_getCode` on T4, 2026-11-18

<a id="g73"></a>
### G73 · Bridge / byte order
**Gotcha:** **Neo X → N3 withdrawals: `_to` must be the N3 script hash in display order (`0x…`), not the bytes from the base58 address.** Symptom: `withdrawNative`/`withdrawToken` succeeds on Neo X, the relayer completes it on N3 (`NativeWithdrawal` event), but the GAS lands on an account the user doesn't own. The reversed hash is still a valid `Hash160`, so nothing reverts and the funds are effectively lost. Easy to hit because the address payload bytes (stored order) look like a natural 20-byte `address`, and NeoGo calls that form "BE" (G71).

**Fix:** Build `_to` from the display form: neon-js `'0x' + wallet.getScriptHashFromAddress(addr)`, neow3j `Hash160.toString()`, NeoGo `util convert` **LE** value. Check it against an explorer's script hash for the address. The bridge SDK (EVM side) and the ops CLI do **not** convert for you. Same rule for N3 → Neo X deposits (`to` passed as `Hash160` hex = the EVM address) and for `neoN3Token` in token configs. Scraping `neo-go util convert` output: the **first** address line is the BE one (wrong here); take the `LE ScriptHash` line (G71; 0.1 devnet GAS was lost this way in a test build). Security review §6.4 (rule `BRIDGE-TO-BYTE-ORDER`).

**Confirmed:** **From source, not run-verified** (2026-11-23): Neo X hashes `abi.encodePacked(nonce, to, amount)`; N3 `NativeBridgeLib.concatNativeBridgeOpData` hashes `amount‖to(stored)‖nonce` then reverses the whole array, so `to` must be display order for the roots to match (`bridge-evm-contracts` `a70b698`, `bridge-neo-contracts` `9a697e3`, contract tests' `TestHelper.concatDepositData`). Details: `concepts/bridge.md` §4a. **EVM side run-confirmed 2026-11-24** (Anvil T4 fork): event `withdrawalHash` = keccak(nonce ‖ display-order `_to` ‖ amount); `templates/neox-bridge-withdraw-cli` converts with neon-core `getScriptHashFromAddress`. **N3 side run-confirmed 2026-12-03** on `AxLabs/neox-bridge-devnet` (`scripts/verify_bridge_devnet.sh`, hand relay): `_to` = display form of a random N3 hash → that account +0.4 GAS exactly; the same with the bytes reversed → the **reversed** account got the 0.2 GAS, no revert or warning on either chain. N3 accepted the Neo X root bytes unchanged. Real T4 → N3 TestNet send 2026-12-03 (`verify_bridge_withdraw.sh` step 6) mined but not relayed within 47 min (`bridge.md` §4b)

<a id="g107"></a>
### G107 · Bridge / local devnet
**Gotcha:** **`AxLabs/neox-bridge-devnet` deploys both chains and all bridge contracts but has no relayer, so nothing ever crosses**, and it needs four fixes on a Mac with Colima. The relayer/validators (`bane-labs/bridge`, per `RELAYER_AND_VALIDATOR.md`) are **private (GitHub 404)**. Setup traps: (1) Colima shares only `$HOME` with its VM; a clone under `/tmp` mounts config **files** as empty directories and the N3 node fails with `error mounting …config-consensus.privatenet3.json … not a directory`; (2) submodules use `git@github.com:` URLs (fail without an SSH key); (3) the Neo X deploy job stops at `TSError … Cannot find module '../../typechain-types'` (the types are never generated), after the contracts are deployed but before the native bridge is configured or unpaused; (4) the devnet's EVM keystores (ethers format, capital `Crypto`) fail in Foundry: `Failed to decrypt keystore … missing field crypto`. Re-running the Neo X deploy job on a used chain hits G66 inside the job (`gas tip cap 1, minimum needed 1000000000`), and its Foundry 1.5.1 has no `--start-fresh` (G103). `docker compose` / `buildx` aren't part of Colima's `docker` formula. (5) **`docker compose stop` then `start` breaks the Neo X chain**: geth isn't shut down cleanly, comes back with `Head state missing, repairing … Rewound to block with state number=2` while dBFT wants the old height (185), and never seals another block (stuck at 2, `Commit new sealing work number=3` forever; transactions sit in the pool, the funding job fails `insufficient funds`). The N3 node keeps its state, so re-deploying only Neo X gives new Neo X addresses that the N3 token config doesn't know.

**Fix:** Clone under `$HOME`; `git -c url."https://github.com/".insteadOf=git@github.com: submodule update --init --recursive`; `brew install docker-compose docker-buildx` and link both into `~/.docker/cli-plugins`; once, in `bridge-evm-contracts`: `docker run --rm -v "$PWD":/app -w /app node:20 sh -c "npm install && npx hardhat compile"`; start only the chain + deploy services; if a deploy fails, or after any `stop`, reset **both** chains: both keep their data inside the containers (no volumes), so `docker compose -p bridgedevnet up -d --force-recreate neox-node neox-funding neox-contracts neon3-node neon3-funding neon3-contracts` (or `down -v` + `up`) gives a fresh pair with the same contract addresses; don't re-run one job. Leave the devnet running between sessions, or expect to reset it. Relay by hand with `scripts/probes/bridge-relay/relay.ts` (signs with the devnet's public validator wallets; copies EVM keystores with the key renamed). `recipes/neox-bridge-devnet.md`. **Its RPCs send no CORS headers** (N3 Kestrel on :40332, geth on :8562: preflight 200 without `Access-Control-Allow-Origin`, checked 2026-12-07), so a page can't call them from the browser: serve the page and proxy the RPCs from one local server (G106 is the NeoGo-node version).

**Confirmed:** **Run** 2026-12-03: devnet `0374dec` (bridge-evm-contracts `230563c`, bridge-neo-contracts `e342a95`, go-ethereum v0.5.1), Colima 0.10.3, docker-compose 5.8.1, buildx 0.39.1; every symptom above seen, then `scripts/verify_bridge_devnet.sh` passed. (5) seen 2026-12-03 after a `stop`/`start`; `--force-recreate` of the six services gave the original addresses back

<a id="g113"></a>
### G113 · Bridge / message sender
**Gotcha:** **N3 → Neo X messages sent straight from a wallet carry a different "sender" every time, and it is not the user's account.** N3 `MessageBridge.sendExecutableMessage/sendStoreOnlyMessage/sendResultMessage` record `sender = Runtime.getCallingScriptHash()`; when a wallet calls the bridge directly, that is the hash of the **transaction script** (the entry script), which changes with every argument. So a Neo X contract can't tell who sent a message from the metadata, and the relayed `sender` address looks random. On both chains the target is called by the **ExecutionManager**, not by the sender (`msg.sender` on Neo X, `Runtime.getCallingScriptHash()` on N3).

**Fix:** If the destination must know who sent it, send from **your own N3 contract** (then `sender` = that contract's hash, stable) and put the user's identity in the payload, checked by that contract with `CheckWitness`. On the destination, the target gets the origin from the ExecutionManager's executing nonce (`getExecutingNonce()` on N3 / `executingNonce` on Neo X) plus the bridge's stored metadata (`getMetadata(nonce)` on N3, `getEvmMessage(nonce)` on Neo X), and must check that its caller is the ExecutionManager. Neo X → N3 messages from an EOA carry the EOA address (`msg.sender`), stable. Security review §6.4 (rule `BRIDGE-MSG-CALLER`).

**Confirmed:** **Run** 2026-12-03 on `AxLabs/neox-bridge-devnet` `0374dec` (bridge-evm-contracts `230563c`, bridge-neo-contracts `e342a95`, neo-cli 3.9.1, Neo X geth v0.5.1) with the hand relay (`scripts/probes/bridge-relay/{token,message}.ts`, `scripts/verify_bridge_devnet.sh` steps 3–4; a full run of steps 1–4 takes ≈ 6.5 min): three sends from the same account had metadata senders `d8483b86…e5ed`, `453a2ed2…0a22`, `cd6dae7c…05e2`, each equal to hash160 of its own tx script; signer `439498b9…d486`. N3 target `Record` saw caller = ExecutionManager `a4cda6c7…a050`. Source: `MessageBridgeImpl.sendExecutableMessage`.

<a id="g114"></a>
### G114 · Bridge / message execution
**Gotcha:** **A cross-chain call that fails behaves differently on each side.** **Neo X:** the message's `AMBTypes.Call.allowFailure` decides: `true` → `executeMessage` succeeds, the message is marked executed and the stored result is `(false, revertData)`; `false` → `executeMessage` reverts `ExecutionFailed(bytes)` (`0x15fcd675`) and the message stays executable (retry until the window ends). **N3 has no `allowFailure`:** if the target call FAULTs, the whole `executeMessage` transaction FAULTs, nothing is recorded and the message stays unexecuted; a call serialized with `callFlags` too narrow for the method (e.g. `ReadOnly` = 5 on a method that writes storage: `Cannot call this SYSCALL with the flag ReadOnly`) can **never** succeed, because the flags are part of the message. Store-only messages can't be executed on either side (Neo X `UnsupportedMessageType` `0x8309d873` already from `getExecutableState`; N3 `Message metadata type is not executable`).

**Fix:** Before sending Neo X → N3, test-invoke the exact N3 call (same target, method, args) and serialize it with the narrowest flags that still work (writing + events needs `States|AllowNotify` = 11, or `All` = 15; reads `ReadOnly` = 5). Make the N3 target method itself not throw for expected failures (return a status instead). On Neo X choose `allowFailure` deliberately and, for value calls, note that the executor must send exactly `call.value` with `executeMessage` (`ValueMismatch` otherwise).

**Confirmed:** **Run** 2026-12-03 on `AxLabs/neox-bridge-devnet` `0374dec` (bridge-evm-contracts `230563c`, bridge-neo-contracts `e342a95`, neo-cli 3.9.1, Neo X geth v0.5.1) with the hand relay (`scripts/probes/bridge-relay/{token,message}.ts`, `scripts/verify_bridge_devnet.sh` steps 3–4): Neo X allowFailure=true transfer from the ExecutionManager without balance → `(false, ERC20InsufficientBalance…)`, executed; allowFailure=false → `ExecutionFailed`, still executable; N3 `ReadOnly`-flag `record` and a throwing `fail()` → executeMessage FAULT, `getExecutableState` still `executed = 0`.

<a id="g115"></a>
### G115 · Bridge / token amounts
**Gotcha:** **Token bridge amounts scale differently on each side, and Neo X → N3 withdrawals of NEO must be whole NEO.** Each side keeps its own `decimalScalingFactor`: on the devnet's NEO pair N3 has **0** (NEO is indivisible; the hashed amount is whole NEO) and Neo X has **18** (the ERC-20 has 18 decimals). `withdrawToken(neoXToken, _to, amount)` checks min/max on the **wei** amount first (`AmountBelowMinAmount` `0xf6a1af31` for 0.5 NEO), then reverts `InvalidAmount()` (`0x2c5211c6`) unless `amount` is a multiple of 10^18 (1.5 NEO). The fee is separate, in GAS as `msg.value` (`InsufficientFee` `0xa458261b` if short; extra is refunded to an EOA). `withdrawToken` pulls with `transferFrom`, so without an `approve` every simulation only shows `ERC20InsufficientAllowance` (`0xfb8f41b2`) and hides the real error.

**Fix:** Read both configs (`tokenBridges(neoXToken).config` on Neo X, `getTokenBridge(token)` on N3) and round withdrawals down to 10^`decimalScalingFactor` wei; `approve(bridge, amount)` before simulating or sending. Deposits N3 → Neo X arrive as `amount × 10^scaling` wei (2 NEO → 2×10^18).

**Confirmed:** **Run** 2026-12-03 on `AxLabs/neox-bridge-devnet` `0374dec` (bridge-evm-contracts `230563c`, bridge-neo-contracts `e342a95`, neo-cli 3.9.1, Neo X geth v0.5.1) with the hand relay (`scripts/probes/bridge-relay/{token,message}.ts`, `scripts/verify_bridge_devnet.sh` steps 3–4): the four reverts above by `eth_call` after an approve; 2 NEO deposited → exactly 2×10^18 on Neo X; 1 NEO withdrawn (10^18 wei) → +1 NEO on N3. Source: `BridgeImpl.withdrawToken`, `TokenBridgeImpl.depositToken`.

<a id="g116"></a>
### G116 · Bridge / stuck claimables
**Gotcha:** **On N3, a token claimable can stay unclaimable for good.** Withdrawals to an N3 **contract** always become `TokenClaimable`/`NativeClaimable` (G43), and `claimToken` then does a NEP-17 transfer into that contract, which calls its `onNEP17Payment`. If the contract refuses that token, every claim aborts: e.g. the N3 **MessageBridge** accepts only GAS (`Only GasToken payments are accepted`), so NEO sent to it is stuck. Separately, a withdrawal the N3 bridge can't pay (its token balance is too low) silently becomes a claimable **even for an ordinary account**; `claimToken` aborts `Claim transfer failed` until the bridge holds enough. Neither reverts on Neo X.

**Fix:** Only withdraw tokens to N3 contracts whose `onNEP17Payment` accepts that token (check the contract source or test-invoke a transfer first). Watch for `TokenClaimable`/`NativeClaimable` on N3 after every withdrawal, not just for contract recipients. (On MainNet the bridge's locked NEO backs every bridged NEO, so the low-balance case is a devnet/test effect; the devnet pre-mints 10^6 NEO ERC-20 that no N3 NEO backs.)

**Confirmed:** **Run** 2026-12-03 on `AxLabs/neox-bridge-devnet` `0374dec` (bridge-evm-contracts `230563c`, bridge-neo-contracts `e342a95`, neo-cli 3.9.1, Neo X geth v0.5.1) with the hand relay (`scripts/probes/bridge-relay/{token,message}.ts`, `scripts/verify_bridge_devnet.sh` steps 3–4): 1 NEO withdrawn to the N3 MessageBridge → `TokenClaimable`, claim → `Only GasToken payments are accepted`; the same to the probe's accept-anything contract (`n3-sink/`) → claim pays (51,072 datoshi); a withdrawal of B+1 NEO with B in the bridge → `TokenClaimable` for an account, `Claim transfer failed`, paid after a 1 NEO deposit refilled the bridge.

<a id="g117"></a>
### G117 · Bridge / message limits and formats
**Gotcha:** **The two message bridges have different limits, units and result formats.** Devnet values (read them live; they are governance-set): **max message size N3 800 bytes, Neo X 10,240** (an ABI-encoded `AMBTypes.Call` is ≥ 192 bytes before the calldata, so N3 → Neo X leaves ~600 bytes of calldata); **execution window N3 `executionWindowMilliseconds` 1,209,600,000 (2 weeks, ms), Neo X `executionWindowSeconds` 86,400 (1 day, s)**; **live TestNet, read 2026-12-03: 800 bytes on both sides, fee 0.035 GAS on both, window T4 604,800 s (7 days), N3 1,209,600,000 ms**; the metadata **timestamp is in the origin chain's unit** (N3 messages ms, Neo X messages s), and on N3 a stored Neo X message carries seconds while N3's own expiry is in ms. Results: an N3 execution result is `StdLib.serialize(returnValue)` bytes (Neo X `getNeoExecutionResult(nonce)` returns e.g. `0x21010d` for Integer 13); a Neo X result is `abi.encode((bool success, bytes returnData))` (N3 `getEvmExecutionResult(nonce)`). Metadata itself is `StdLib.serialize([type, timestamp, sender, storeResult|relatedNonce])` on N3 and `abi.encode((uint8, uint256, address, bool|uint256))` on Neo X; the relayer translates, and both hash the same packed layout (`keccak256(nonce ‖ type ‖ timestamp ‖ sender ‖ storeResult|relatedNonce ‖ message)`, sender in display order).

**Fix:** Read `maxMessageSize`, `sendingFee` and the window on the sending and receiving side before sending; convert timestamps by origin; decode results with the other chain's format (StdLib on Neo X for N3 results, ABI on N3 for Neo X results). Sending fees: N3 `sendingFee` in GAS datoshi (devnet 0.1 GAS), Neo X `sendingFee` in wei as `msg.value` (devnet 0.1 GAS).

**Confirmed:** **Run** 2026-12-03 on `AxLabs/neox-bridge-devnet` `0374dec` (bridge-evm-contracts `230563c`, bridge-neo-contracts `e342a95`, neo-cli 3.9.1, Neo X geth v0.5.1) with the hand relay (`scripts/probes/bridge-relay/{token,message}.ts`, `scripts/verify_bridge_devnet.sh` steps 3–4): relayed metadata hashes matched N3 `messageHash` for all three types; N3 result 13 read on Neo X as `0x21010d`; Neo X result `(true, 9004×10^18)` read on N3 as ABI.

<a id="g134"></a>
### G134 · Bridge / Neo X ABI
**Gotcha:** **The live Neo X bridge's `withdrawNative(address,uint256)` returns no data**, although the contract source (`INativeBridge.sol`) declares `returns (uint256 nonce)`. With the source ABI, viem's `simulateContract` fails to decode the empty result and throws, so a page that simulates first refuses every withdrawal.

**Fix:** Use an ABI entry with **no outputs** for `withdrawNative` (as `templates/neox-bridge-withdraw-cli/withdraw.ts` does) and take the nonce from the `NativeWithdrawal` event in the receipt.

**Confirmed:** 2026-12-07: read-only `eth_call` on T4 to `0x1212…0004` with value 0.11 GAS, `_maxFee` 0.01, from a test account returned `0x`; a below-minimum value reverts with `AmountBelowMinAmount` as expected. The source's declared return value wasn't re-read in that check.

<a id="g197"></a>
### G197 · Bridge / Neo Oracle Gateway
**Gotcha:** **The Neo Oracle Gateway never calls your Neo X contract back, and each request rides a Neo X → N3 GAS withdrawal, so it stops whenever withdrawals stop.** The docs and the `callbackMethod` argument suggest a callback, but the answer is stored inside the Gateway (`persistOracleResult`, called by the ExecutionManager) and your contract has to read `getOracleResult(requestId)` later. `initiateOracleCall` bridges the request's GAS to the N3 Gateway with `withdrawNative` and the N3 side starts with `claimNative(withdrawalNonce)`, so while T4 → N3 withdrawals aren't relayed (stalled since Huyao, §1 box in `concepts/bridge.md`) no request can be answered. A request whose message expires unexecuted (7 days on T4, 2 weeks on N3, G117) gets **no answer and no refund**: its GAS stays as a bridge claimable for the N3 Gateway.

**Fix:** Keep the `requestId` that `initiateOracleCall` returns (in your own storage, per pending request), and read the answer with a function that takes no answer as a parameter: it calls `getOracleResult(id)` for one of *your* pending ids, checks `exists` and `responseCode == 0`, and clears the pending entry. Give each request a deadline in your own contract (e.g. 15 minutes on MainNet, where answers took 77–108 s) after which the game goes on without it or the user can retry, and treat the GAS of an unanswered request as spent. Before relying on the Gateway on TestNet, compare the withdrawal nonces (N3 `nativeWithdrawalNonce` vs T4 `nativeBridge().withdrawalState.nonce`): if N3 lags and doesn't catch up within minutes, don't send.

**Confirmed:** 2026-12-16, from source (`oracle-proxy-evm` `9529b94`, `oracle-proxy-neo` `289eab0`) and live reads. T4 withdrawal nonce **571**, N3 TestNet `nativeWithdrawalNonce` **564** (unchanged since 2026-12-03). A T4 → N3 store-only message sent the same day (nonce 76) wasn't relayed within 15 minutes either, so the Gateway's message leg is stalled too; N3 → T4 messages were relayed in seconds. The only T4 request (request 0, 2026-03-19): message 64 expired unexecuted on N3, dry-run `claimNative(521)` HALTs (its 1.0 GAS still unclaimed), no `OracleResultReceived` on T4. MainNet: 5 requests, 5 `OracleResultReceived` events, read with `eth_getLogs`.

<a id="g198"></a>
### G198 · Bridge / Neo Oracle Gateway parameters
**Gotcha:** **Several Gateway parameters behave differently from what the docs suggest.**
- **`callbackMethod` is ignored:** the N3 Gateway always registers its own `onOracleResponse`.
- **Every GAS amount must be a multiple of 10^10 wei** (`gasForOracle exceeds 8 decimal precision`), and `gasForOracle` ≥ 0.1 GAS and ≤ `gasOracleRequestExec`.
- **`msg.value` above the required amount is kept by the Gateway** (no refund).
- **The 0.1 GAS subsidy only works while the Gateway holds GAS:** it pays it from its own balance, which is 0 on T4 and MainNet, so a request with `msg.value` = total − 0.1 reverts in the bridge calls. Send the full `gasOracleRequestExec + gasOracleResponseReturn + maxBridgeFee + maxMessageFee`.
- **An answer longer than 448 bytes doesn't arrive:** the return message is capped by the N3 MessageBridge's `maxMessageSize` (800 bytes on TestNet and MainNet), and the ABI-wrapped `persistOracleResult` call takes 352 bytes plus the padded answer. A longer answer comes back as `responseCode` **32 (0x20)** with an empty `result`.
- **Oracle nodes must agree on the filtered answer:** a response field that changes on every fetch (Open-Meteo's `generationtime_ms`) must be filtered out: the oracle nodes each fetch the URL and sign one response, so answers that differ between nodes may never be answered (from how N3 oracles work; not tested here).

**Fix:** Build the request with `url`, a JSONPath filter that returns only the values you need (`$.hourly.wind_speed_10m[0]` → `[27.4]`), and any `callbackMethod` string. Send exactly the sum. Treat 32 like a failure. A page, agent or script that sends requests: show the total (≈ 1.2 GAS at MainNet's usual values) before the user signs, cap how many requests it may send, and after a send with an unclear outcome look for its `OracleCallInitiated` event (or the account's pending nonce) before sending again (G181), because a second request costs the full amount again. Read `nativeBridge().config.fee` and `MessageBridge.sendingFee()` live for the two max fees (T4: 0.01 and 0.035 GAS on 2026-12-16; MainNet 0.03 and 0.035).

**Confirmed:** 2026-12-16 from source: `OracleProxy.sol` (`_requireMax8Decimals`, `appliedSubsidy`, `withdrawNative{value: gasToBridge}`), `OracleProxy.java` (`oracle.request(url, filter, "onOracleResponse", …)`, `RESPONSE_CODE_MESSAGE_TOO_LARGE = 0x20`), `EvmSerializerLib.encodeAmbTypesCall`/`encodeFunctionCallWithDynamic` for the size (32 + 4×32 + 32 + 160 + padded answer ≤ 800). Balances 0 on both networks (`eth_getBalance`); N3 `maxMessageSize` 800 (TestNet) and Neo X `maxMessageSize` 800 (MainNet). The Open-Meteo answer for `latitude=-56&longitude=-65&hourly=wind_speed_10m,wind_direction_10m&start_hour=2026-12-16T12:00&end_hour=2026-12-16T12:00` is served as `application/json; charset=utf-8` with a `generationtime_ms` field; URL 160 bytes (curl, 2026-12-16). The size limit and code 32 weren't seen on chain (MainNet answers were ≤ 429 bytes).
