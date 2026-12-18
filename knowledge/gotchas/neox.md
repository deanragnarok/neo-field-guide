# Gotchas: Neo X: chain, Foundry, viem, ERC-8004, agent tools

Read this when the task involves any Neo X (EVM) contract, script or client. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G6](../gotchas.md#g6), [G7](../gotchas.md#g7), [G66](../gotchas.md#g66).

<a id="g14"></a>
### G14 · Neo X
**Gotcha:** Chainlist and some third-party docs list the block gas limit as 30,000,000.

**Fix:** Live value is **60,000,000** on MainNet and TestNet. Read it from `eth_getBlockByNumber` rather than trusting chain registries.

**Confirmed:** Live RPC, 2026-11-17

<a id="g16"></a>
### G16 · Neo X
**Gotcha:** `web3_clientVersion` reports the Neo X release (e.g. `v0.7.0-stable-0e43a826`), not the upstream geth version, so it can't tell you the EVM fork.

**Fix:** Read the fork schedule from the node repo's `config/genesis_{mainnet,testnet}.json` (`cancunTime`, `pragueTime`, `osakaTime`).

**Confirmed:** Live RPC + node source, 2026-11-18

<a id="g35"></a>
### G35 · Neo X
**Gotcha:** The docs list Multicall3 at non-canonical addresses (MainNet `0xD6010D102015fEa9cB3a9AbFBB51994c0Fd6E672`, TestNet `0x82096F92248dF7afDdef72E545F06e5be0cf0F99`). The **canonical `0xcA11bde05977b3631167028862bE2a173976CA11` is also deployed** on both networks (3,808 bytes of code), so libraries that assume it work.

**Fix:** Either works. Prefer the canonical address for library compatibility.

**Confirmed:** Live `eth_getCode`, MainNet + T4, 2026-11-18

<a id="g36"></a>
### G36 · Neo X
**Gotcha:** viem's built-in `neoxT4` chain uses RPC `https://testnet.rpc.banelabs.org/`, which isn't in the official docs list.

**Fix:** **Verified working** (returns chain id 12227332). No override needed. The docs RPCs (`neoxt4seed1-3.ngd.network`) also work.

**Confirmed:** Live RPC, 2026-11-18

<a id="g37"></a>
### G37 · Neo X
**Gotcha:** Observed MainNet block interval ≈ **9 s**, not the configured 5 s (`dbft.period`). TestNet ≈ 4.9 s.

**Fix:** Never derive time from block counts. Use `block.timestamp` for deadlines, cooldowns and periods (rule `SOL-BLOCK-PERIOD` flags `block.number` arithmetic or comparisons). Finality is still one block.
- **How the timestamp is set** (from source, not run-verified): the dBFT primary writes its own clock in whole seconds when it proposes the block (`header.Time = time.Now().Unix()`). Nodes reject a block whose timestamp is below its parent's (an **equal** timestamp is allowed, unlike Ethereum's strictly increasing rule) or ahead of their own clock (`ErrFutureBlock`). So a primary can't push time forward, but a lagging or dishonest primary can stamp a block up to the gap since the parent **behind** real time, and after a stall or view changes that gap can be far more than one block. A block made *after* a deadline can therefore carry a pre-deadline timestamp, and the primary also chooses what goes in it. Don't build anything that pays out on a single-second race; a margin inside the contract doesn't bound this. Asked upstream whether equal timestamps and the missing lower bound are intended: [bane-labs/go-ethereum#701](https://github.com/bane-labs/go-ethereum/issues/701) (2026-12-16).
- **Off-chain actors act on chain time only.** A dApp, keeper or agent that reveals a secret, publishes a price or settles "at the deadline" by its own clock lets anyone (the primary included) still get a late action in with an earlier stamp: a bid after the auction "ended", a commit after the reveal began. Wait until a block stamped **past** the deadline (`timestamp > deadline`) is mined (final in one block), then act: the next block may carry the **same** timestamp as the last one, so a block stamped exactly at the deadline doesn't close a contract that still accepts actions at it (`block.timestamp <= endTime`). In the contract, make the deadline itself closed (`require(block.timestamp < endTime)` to act, `>= endTime` to settle), and test two blocks at `endTime` with `vm.warp`. (On N3 every block is stamped later than the last, G193.) A page shows the on-chain deadline and the latest block's time; a wall-clock countdown is only a hint. N3 has the same problem and can also run ahead (G193).
- **Equal timestamps break code ported from Ethereum.** Two blocks in a row can have the same `block.timestamp` (a dishonest primary can do it on purpose), so `block.timestamp - last` can be **0**: `x / (block.timestamp - last)` reverts with division by zero, `require(block.timestamp > last)` blocks a second action in the next block, and `block.timestamp` as an id or nonce collides. Handle `elapsed == 0` (skip the update, or treat it as "same period"); test it with `vm.warp` to the same second. Rule `SOL-ZERO-ELAPSED` (low) flags division by a `block.timestamp` difference with no zero check.
- **Periods need a trigger.** Nothing runs on-chain when a period ends: make `settle`/`finish` callable by anyone after the deadline (or settle the old period lazily on the next action), and say in the README who is expected to call it.

**Confirmed:** Two live readings 335 s apart, 2026-11-17 (small sample). **Over a full week:** 68,045 MainNet blocks between 2026-11-30 and 2026-12-07 00:00 UTC = **8.89 s** average (boundary blocks 8,452,508 / 8,520,553, timestamps read with `cast block -f timestamp`); N3 MainNet the same week 190,101 blocks = 3.18 s. Timestamp rules read 2026-12-14 in `bane-labs/go-ethereum` `consensus/dbft/dbft.go` at v0.7.0 (`0e43a82`) and `bane-main` `3255f57` (same code): `Prepare` sets `header.Time`, `verifyHeader` checks `parent.Time > header.Time` and `header.Time > now`; backups refuse proposals older than the last block's timestamp. Off-chain and equal-timestamp bullets: consequences of those rules (2026-12-15 review), not run.

<a id="g59"></a>
### G59 · Foundry
**Gotcha:** **`forge create --with-gas-price` is rejected** (`error: unexpected argument '--with-gas-price' found`) in Foundry 1.9.0. That flag only exists on `forge script`. `forge create` and `cast send` take **`--gas-price`** (max fee per gas for EIP-1559 txs). Older Neo X snippets use `--with-gas-price` with `forge create`: change it to `--gas-price`.

**Fix:** `forge create … --priority-gas-price 20gwei --gas-price 40gwei`. `forge script … --priority-gas-price 20gwei --with-gas-price 40gwei`. `cast send … --priority-gas-price 20gwei --gas-price 40gwei`.

**Confirmed:** 2026-11-19, Foundry 1.9.0 (6056c58): error above, then deploy succeeded with `--gas-price`; flags checked in `forge create --help` / `forge script --help`

<a id="g60"></a>
### G60 · Neo X local testing
**Gotcha:** **Anvil doesn't model Neo X's fee policy.** With `--block-base-fee-per-gas 20000000000` the base fee still falls block by block (EIP-1559 on empty blocks: 20 → ~17.6 → ~15.4 gwei), and a **1 gwei tip is accepted**. The same happens with `--fork-url` on T4. A tx that works locally can fail on Neo X with `transaction underpriced` (G7).

**Fix:** Always pass the Neo X fee flags explicitly (tip ≥ 20 gwei, max fee ≥ 40 gwei) even locally, so the same commands work on T4. Don't use local gas *prices* as estimates; gas *used* matches. Cost on Neo X ≈ gasUsed × 40 gwei.

**Confirmed:** 2026-11-19, anvil 1.9.0 with `--hardfork osaka`: plain and T4-fork runs, low-tip send status 1, effectiveGasPrice 16.4 gwei

<a id="g75"></a>
### G75 · Neo X / viem
**Gotcha:** **`client.multicall()` throws on viem's Neo X chains**: `Chain "Neo X Testnet T4" does not support contract "multicall3".` (same for `neoxMainnet`). viem 2.58.4's `neoxMainnet`/`neoxT4` definitions have no `contracts.multicall3`, even though canonical Multicall3 is deployed on both (G35). `batch: { multicall: true }` doesn't throw; it silently falls back to one `eth_call` per read.

**Fix:** Extend the chain: `{ ...neoxT4, contracts: { ...neoxT4.contracts, multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } } }`, or pass `multicallAddress` to each `multicall()` call. Fee estimation is fine: viem picked tip 20 gwei, max fee 44 gwei on both networks (it uses `eth_maxPriorityFeePerGas`, unlike `forge script`, G66).

**Confirmed:** 2026-11-23, viem 2.58.4 (npm latest), live T4 + MainNet RPCs: stock chain throws, override and `multicallAddress` both return chain ids 12227332 / 47763. `scripts/verify_neox_erc721.sh` step 4

<a id="g76"></a>
### G76 · Foundry deps
**Gotcha:** **A copied Foundry project doesn't restore its dependencies from `foundry.lock`.** `forge install` with no arguments reads `.gitmodules`, so in a copy without git it fails (`git submodule exited with code 128: fatal: not a git repository`), and after `git init` it fails with `pathspec … did not match any file(s) known to git`. `forge install <dep>` also fails outside a git repo. Matters for templates copied out of this repo (and for zips/`cp -R` of any project).

**Fix:** In the copy: `git init`, then install the pinned tags explicitly, e.g. `forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.7.0`. Or `forge install --no-git <dep>@<tag>` (clones into `lib/` without submodules; worked). Don't run it inside another repo's subfolder unless you want submodules added to that repo. Foundry 1.10 doesn't need `--no-commit`.

**Confirmed:** 2026-11-23, Foundry 1.10.0, all three cases run in `/tmp`

<a id="g79"></a>
### G79 · Neo X / eth_call
**Gotcha:** **Simulating a payable call with fee fields fails with `insufficient funds` even though the account (or state-override balance) covers `value`**: `insufficient funds for gas * price + value: address 0x… have 1000000000000000000 want 3210000000000000000 (supplied gas 50000000)`. When `eth_call` gets `maxFeePerGas` but no `gas`, the node uses its gas cap (50,000,000 on Neo X T4) and requires `value + cap × maxFeePerGas`. With Neo X's ≥ 40–60 gwei fee cap (G7) that's **2–3 GAS extra**. Bites when simulating from a dummy address with a balance override, or from a lightly funded wallet.

**Fix:** Give the override balance `value` + a few GAS (the template uses +100 GAS), or pass an explicit `gas` limit to the call, or leave the fee fields out of the simulation.

**Confirmed:** live T4, 2026-11-24: raw `eth_call` to `withdrawNative` with a 1 GAS override → the error above; 100 GAS → OK (`templates/neox-bridge-withdraw-cli`)

<a id="g97"></a>
### G97 · Neo X / ERC-8004
**Gotcha:** **ERC-8004 registries (canonical v2.0.0 on Neo X): three traps when reading reputation.** (1) **`agentId` starts at 0**: the first `register()` on an empty registry returns 0 (`_lastId++`), so 0 is a real agent, not "none". Both Neo X registries already hold agents (T4: ids 0–4, MainNet: id 0 exists, read 2026-12-09), so **read your id from the `Registered` event** (or `register()`'s return value in a simulation), never assume it. (2) **`getSummary` averages in 18-decimal math, then truncates to the most frequent `valueDecimals`** (ties go to the lowest): feedback 95 (0 decimals) + 98.75 (2 decimals) summarises as **96 with 0 decimals**, not 96.875. (3) **`getSummary` reverts `clientAddresses required` with an empty list**, and the owner or an approved operator can't rate their own agent (`Self-feedback not allowed`); feedback for an unknown id reverts with the ERC-721 custom error `ERC721NonexistentToken(uint256)` (add it to your ABI or viem shows no reason). Feedback indexes start at **1**.

**Fix:** Never use 0 as a "no agent" sentinel; take the id from the `Registered` event. Pick one `valueDecimals` per tag for all your feedback, or compute summaries off-chain from `readAllFeedback`. Fetch the client list with `getClients(agentId)` (and filter to clients you trust) before `getSummary`.

**Confirmed:** 2026-12-01: `scripts/verify_neox_erc8004.sh` on an Anvil fork of T4 against the live registries (viem 2.58.8, Foundry 1.10.1), plus source `erc-8004/erc-8004-contracts` `b9e466c` (`ReputationRegistryUpgradeable.getSummary`, `IdentityRegistryUpgradeable.register`); live `ownerOf(0)` on MainNet and T4 read 2026-12-01.

<a id="g99"></a>
### G99 · Neo X / ERC-8004 / NeoFS
**Gotcha:** **`neofs:` agent URIs don't say which NeoFS network, and Neo X T4 agents' files live on NeoFS MainNet.** The first two agents on T4 (ids 0, 1, 2026-12-01) have `tokenURI` = `neofs:<containerID>/<objectID>`. The ERC-8004 spec only names `ipfs://`, `https://` and `data:` ("MAY use any URI scheme"), so generic ERC-8004 clients can't open them. Fetched from `https://rest.fs.neo.org/v1/objects/<cid>/by_id/<oid>` (**NeoFS MainNet**) → 200 `application/json`; the NeoFS TestNet gateway `rest.t5.fs.neo.org` → 404 `container not found`. So you can't pick the NeoFS network from the Neo X network. The container (`agentory-managed-metadata-staging`, `AmFH4rLw…5SRX`) is `eacl-public-read-write`, but its eACL denies PUT, DELETE and SEARCH to OTHERS and allows only GET and HEAD (read 2026-12-09), so only the owner can add or delete files (G108's fix is in place). Also: agent 0's file has `"agentId": "0"` (string), agent 1's `1` (number); the spec's example uses a number.

**Fix:** Resolve `neofs:` through the NeoFS REST gateways, **MainNet first** then TestNet (`templates/neox-erc8004-agent/resolve.ts`), cap the size and only `JSON.parse` (untrusted content). Compare `registrations[].agentId` as `BigInt(String(x))`, accept both types. When writing your own file, use a number. Objects are immutable, so a `neofs:<cid>/<oid>` reference can't change under you. The container's owner can still delete it: treat a 404 as "file gone", not as a malformed agent.

**Confirmed:** eACL read 2026-12-09 (`GET https://rest.fs.neo.org/v1/containers/AmFH4rLw6zWGKAj2bR42WT6N7Uqho4x6zEsqTRKy5SRX/eacl`). 2026-12-02 (chain reads 2026-12-01): `cast call` `ownerOf`/`tokenURI` on T4 (`neoxt4seed1.ngd.network`), `curl` both REST gateways (`/v1/objects/…/by_id/…`, `/v1/containers/<cid>`), and `scripts/verify_neox_erc8004.sh` step 4 resolving agents 0, 1 (neofs) and the fork's own agent (data:). Spec: `ethereum/ERCs` `ERCS/erc-8004.md` master. MainNet registry: no agents

<a id="g103"></a>
### G103 · Foundry
**Gotcha:** **After a refused `forge script --broadcast` (e.g. the G66 low tip), the next broadcast of the same script fails at once:** `Error: the previous broadcast …/broadcast/<Script>.s.sol/<chainId>/run-latest.json has unfinished operations; finish it with --resume, or pass --start-fresh to archive it and broadcast anew`. Adding the right fee flags isn't enough. `--resume` would resend the transactions already recorded, i.e. the same 1 wei tip. An Anvil T4 fork and real T4 share chain id 12227332, so both write to the same `broadcast/…/12227332/` folder.

**Fix:** Re-run with **`--start-fresh`** (archives the unfinished run) plus the fee flags `--priority-gas-price 20gwei --with-gas-price 40gwei`. Scripts that may retry should always pass `--start-fresh`. Don't read a fork run's `run-latest.json` as the real deploy.

**Confirmed:** 2026-12-03, Foundry 1.10.1, `verify_neox_erc721.sh` step 5 on T4: G66 attempt refused, the next deploy with fee flags failed with the error above; with `--start-fresh` it deployed (`0x93d3ae0e…455a`). Flag text from `forge script --help`

<a id="g104"></a>
### G104 · Foundry
**Gotcha:** **Foundry 1.10.1 wraps some `cast … --json` output in an envelope, others not.** `cast send --json`, `cast tx --json` and `cast block --json` print `{"schema_version":1,"success":…,"data":{…},"errors":[…],"warnings":[…]}`, so `jq .transactionHash` / `['contractAddress']` read null or KeyError; `cast receipt --json` still prints the bare receipt. Errors also come back inside the envelope (`success: false`, `errors[].message`) on stdout.

**Fix:** Unwrap: `j = JSON.parse(out); r = j.schema_version !== undefined ? j.data : j` (`scripts/probes/bridge-relay/relay.ts castJson`), or use `cast receipt <hash> --json` / `cast receipt <hash> <field>` after a plain `cast send`. Check `success` before reading `data`. **Single fields:** `cast block <n> timestamp` fails in 1.10.1 (`error: unexpected argument 'timestamp' found`); use `cast block <n> -f timestamp` (re-checked 2026-12-07).

**Confirmed:** 2026-12-03, cast 1.10.1 (`7c15a1d`), against live T4 and the bridge devnet: keys of `cast tx --json` and `cast block --json` = `schema_version, success, data, errors, warnings`; `cast receipt --json` = `status, cumulativeGasUsed, logs, …`

<a id="g119"></a>
### G119 · Neo X / viem
**Gotcha:** **A dApp that re-reads events right after a transaction misses the new event.** viem caches `getBlockNumber()` for the client's `cacheTime`, which defaults to `min(pollingInterval, blockTime / 2)`. viem's `neoxT4`/`neoxMainnet` (2.58.8) and a `defineChain` without `blockTime` fall back to 12 s blocks, so the cache lasts **4 s**. `waitForTransactionReceipt` polls the block number, so the cached value is the block *before* the receipt's. A refresh that runs `getLogs({ toBlock: await getBlockNumber() })` straight after the receipt stops one block short. The counters (`readContract`) already show the new state, but the event list doesn't.

**Fix:** `getBlockNumber({ cacheTime: 0 })` before a log scan (or use `toBlock: "latest"`, or the receipt's `blockNumber` as the upper bound), or create the client with `cacheTime: 0`. Optionally set `blockTime` on the chain (Neo X T4 ≈ 5 s, MainNet ≈ 9 s, G37), but that only shortens the window.

**Confirmed:** 2026-12-03, viem 2.58.8 (`clients/createClient.ts`: `blockTime ?? 12_000`, `cacheTime = min(pollingInterval, blockTime/2)`; `actions/public/getBlockNumber.ts` `withCache`). In `scripts/verify_neox_dapp.sh` (Anvil, headless page), the entry count went 3 → 4 but the list still showed the old top entry. With `{ cacheTime: 0 }` the new entry is listed (also with live T4 reads)

<a id="g124"></a>
### G124 · Neo X / Anvil
**Gotcha:** **`anvil --port N &` on a busy port fails, but the script keeps going against someone else's chain.** The second `anvil` prints `Error: Address already in use (os error 48)` and exits. A script that started it in the background then runs `forge create`, `cast send` and `evm_increaseTime` against whatever already listens on that port. It deploys there, uses up the dev accounts' nonces and moves that chain's clock, and the other user's tests break in strange ways. Two agents or two scripts that take the same fixed port from a recipe (8545, or 8551 in `recipes/neox-dapp-guestbook.md`) hit this.

**Fix:** before starting Anvil, check that nothing answers on the port (`cast chain-id --rpc-url http://127.0.0.1:$PORT` must fail), or pick a free port. After starting it, check that the background process is still alive (`kill -0 $PID`) before using it. Never reuse a node you didn't start.

**Confirmed:** 2026-12-07, two builds in parallel on port 8551 from the recipe: the second Anvil exited, and the second build deployed at block 3 of the first one's chain and moved its clock ~19.4 h (seen in its log and on the first node). Reproduced with Anvil 1.10.1: a second `anvil --port P --chain-id 999` exits with os error 48, and `cast chain-id` on P still answers 31337 from the first. `scripts/verify_neox_dapp.sh` and `verify_neox_erc8004.sh` refuse a busy port.

<a id="g125"></a>
### G125 · Neo X / x402
**Gotcha:** **The x402 TypeScript SDK (`@x402/*` 2.33.0) has no Neo X entries, and its client refuses to pay in any non-default token.** `x402Client` spend controls allow only the SDK's built-in USD stablecoins by default. Paying an agent in **xGAS** on T4 fails *after* the 402 with `Failed to create payment payload: All payment requirements were rejected by spendControls: only default assets or entries in spendControls.allowedAssets are allowed`. The server side also can't use `price: "$0.10"` on `eip155:12227332`/`47763` (no default asset), and the EIP-3009 client needs the token's EIP-712 `name`/`version` in `extra`.

**Fix:** Server: give an explicit `AssetAmount`: `price: { amount: "1000000000000000", asset: "0x3eE9da67D85475a250423138cBf56aF511277958", extra: { name: "Extended GAS", version: "1" } }` (T4 xGAS). Client: `x402Client.fromConfig({ schemes: [...], spendControls: { allowedAssets: [{ network: "eip155:12227332", asset: <xGAS>, maxAmountPerPayment: "<atomic cap>" }] } })`. Keep a policy that pins `payTo` to the agent's ERC-8004 `getAgentWallet`. The full client pattern (allowed asset + per-payment cap + network/asset/payee policy) is in G169's Fix; `scripts/review.py` flags an uncapped client (`X402-NO-CAP`, security review §6.6). xGAS on T4 is EIP-3009 (`transferWithAuthorization` v/r/s and bytes forms, `receiveWithAuthorization`, `authorizationState`), `eip712Domain()` = `"Extended GAS"`, `"1"`, 12227332, and `deposit()` wraps GAS 1:1. So the x402 default `exact`/EIP-3009 path works and the buyer pays no gas per request. WGAS10 has no `eip712Domain()` and needs the Permit2 path (`x402ExactPermit2Proxy` `0x4020…0001`, the same address the SDK hard-codes). There's no hosted facilitator without an account (Ax402 needs an API key); a self-hosted one is `x402Facilitator` + `@x402/evm/exact/facilitator` `ExactEvmScheme` behind `/supported`, `/verify`, `/settle`.

**Confirmed:** 2026-12-07 (SDK error string, no Neo X chain ids in `@x402/*`, xGAS `eip712Domain()` on T4 re-checked separately), `@x402/core|evm|express|fetch` 2.33.0, viem 2.58.8. The spendControls error was hit on an Anvil T4 fork. With the fix: a full x402 round trip on the fork (plus replay/tamper/no-funds refusals) and on **live T4**: agent #3, settlements `0x02a38428…be2c` (82,996 gas) and `0x2671f3f2…0c50` (65,884 gas), paid by the facilitator, buyer native GAS unchanged. xGAS functions checked by selector in the code and by `cast call`

<a id="g138"></a>
### G138 · Neo X / WalletConnect
**Gotcha:** **Bundling `@walletconnect/ethereum-provider` for a no-build page pulls in Reown AppKit: ~2.0 MB instead of ~0.5 MB.** `ethereum-provider` 2.26.1 depends on `@reown/appkit` 1.8.19 and loads `@reown/appkit/core` with a dynamic `import()` for its QR modal; esbuild without code splitting inlines all of it (Lit UI, a second `@walletconnect/universal-provider` 2.23.7). With `showQrModal: true` the page also needs that modal's assets and Reown's hosted wallet list.

**Fix:** Use `EthereumProvider.init({ projectId, showQrModal: false, optionalChains: [12227332, 47763], rpcMap: {…} })`, listen for `display_uri` and draw your own QR code; bundle with `--external:@reown/appkit/core` (never loaded when the modal is off). `templates/neox-dapp-guestbook` does this (`test/wc-entry.mjs`, `web/walletconnect.js`).

**Confirmed:** 2026-12-07, esbuild 0.28.2: the same entry bundles to 2.0 MB without the flag and 500 KB with it (`--splitting` instead gives 76 chunk files); with the flag, `scripts/verify_neox_dapp.sh` step 4b pairs, signs, switches chains and disconnects over the real relay with no console errors (no failed `import()`).

<a id="g161"></a>
### G161 · Neo X / Nethereum (.NET)
**Gotcha:** **Nethereum's default fee suggestion picks a 2 gwei tip on Neo X**, below the 20 gwei minimum (G7). `web3.FeeSuggestion.GetSimpleFeeSuggestionStrategy()` (what Nethereum's transaction manager uses for EIP-1559 unless told otherwise) returned **tip 2 gwei, max 42 gwei on T4** and tip 2 / max 4 on Anvil. `GetTimePreferenceFeeSuggestionStrategy()` (fee-history based) gave tip 22.5 / max 52.5 gwei on T4, but only 20.9 gwei max on Anvil (below base + tip). The same family of bug as G66 (Foundry) for .NET callers, including Godot and Unity games.

**Fix:** Set both fields yourself on every `TransactionInput`: `Type = 2`, `MaxPriorityFeePerGas = max(20 gwei, eth_gasPrice − baseFee)`, `MaxFeePerGas = max(40 gwei, 2·baseFee + tip)` (`templates/godot-neo-game/game/scripts/NeoXChain.cs` `FeesAsync`). Don't rely on a strategy's output without checking it against 20/40 gwei.

**Confirmed:** Read-only probe 2026-12-08, Nethereum.Web3 7.1.0 on .NET 11 inside Godot 4.7.2 (`verify_godot_game_live.sh t4`, `[probe]` lines): T4 SimpleFee tip 2 / max 42 gwei, TimePreference 22.50 / 52.48; Anvil 1.10.1 SimpleFee 2 / 4. The 2 gwei tip was **not sent** (by G7 T4 refuses it at the RPC); the game's explicit 20/60 gwei payment mined first time on T4.

<a id="g167"></a>
### G167 · Neo X / onesig session wallets
**Gotcha:** **An onesig session wallet is `keccak256(signature bytes)`, so it follows the bytes, not the person.** Three consequences: (1) the signed message names no chain (`personal_sign` has no chain ID), so **the same owner gets the same session wallet on T4, Neo X MainNet and every EVM chain**: a T4 test funds the key the user also has on MainNet; (2) the same signature with `v` = 0/1 instead of 27/28, or its equally valid high-`s` twin, derives a **different** wallet, so moving the account to another wallet client (or a WalletConnect wallet that encodes `v` differently) can lose the session wallet and its funds (SPEC §8 says so; v1 doesn't normalise); (3) `deriveFromSignature` (v0.2.0) never checks that `owner` signed: any well-formed 65-byte signature derives a wallet.

**Fix:** Put the network in `app` or `version` (`"MyGame T4"`) when test and real funds must not share a key. **Choose these names before launch:** they are part of the signed message, so changing `app` or `version` on a live app gives every user a new, empty session wallet and leaves their funds at the old one. If you must change them, have each user sweep the old session wallet first (derive it with the old names, send its balance to the owner), as for a rotation (`knowledge/concepts/neox-agents.md`). Check `verifyMessage({ address: owner, message: buildMessage(p), signature })` before deriving from a signature you didn't request yourself. Run the determinism check once per device (`useSessionWallet` with the default `verifyOnFirstDerive: true`, or `assertDeterministic`) before funding, keep pocket change only, and tell users the session wallet belongs to this wallet app on this device. `scripts/review.py` flags derivation without a check (`SESSION-WALLET-UNCHECKED`). **Serve the page from your own domain** (G177): on a shared NeoFS gateway origin, another container's page can ask for the same `personal_sign`, the wallet shows the same origin, and that signature *is* the session key.

**Confirmed:** 2026-12-09 with onesig v0.2.0 (`8e1f323`) itself, `scripts/verify_onesig_t4.sh` (viem 2.58.10, Node 24.22.3), owner a Foundry keystore signing through `cast`: `buildMessage` has no chain; the session wallet equals `keccak256(signature)`; the v 0/1 form and the high-s twin of the owner's signature verify for the owner and derive two other wallets; `deriveFromSignature` derives a wallet from an Anvil dev account's signature for a different `owner`, which `verifyMessage` rejects. The same derivation was funded and paid from on Anvil and on T4.

<a id="g168"></a>
### G168 · Neo X / onesig install
**Gotcha:** **`@cityofzion/onesig` (installed from GitHub; it's not on npm) is built during install.** The repo has no committed `dist/`; npm runs its `prepare` script (tsup) when installing `github:CityOfZion/onesig#v0.2.0`. With `npm install --ignore-scripts`, or any setup that skips dependency lifecycle scripts, the installed package holds only `README.md`, `SPEC.md`, `LICENSE` and `package.json`, and `import "@cityofzion/onesig"` fails with `ERR_MODULE_NOT_FOUND … dist/index.js`.

**Fix:** Install it with scripts on, pinned to the tag: `npm i github:CityOfZion/onesig#v0.2.0 viem`. npm 11.19 then warns `install-scripts … @cityofzion/onesig@0.2.0 (prepare: npm run build) not yet covered by allowScripts` and still builds `dist/`; check that `node_modules/@cityofzion/onesig/dist/index.js` exists. Or vendor the two source files (`src/index.ts`, `src/react.ts`, ~300 lines, MIT) after reading them. Re-check when a release reaches npm.

**Confirmed:** 2026-12-08 and 2026-12-09, npm 11.19.1, Node 24.22.3: `npm install --ignore-scripts` of `"@cityofzion/onesig": "github:CityOfZion/onesig#v0.2.0"` gave a package without `dist/`, and the import failed with `ERR_MODULE_NOT_FOUND`; a plain `npm i github:CityOfZion/onesig#v0.2.0 viem` printed the allowScripts warning, built `dist/` and the import worked. `npm view @cityofzion/onesig` → 404.

<a id="g169"></a>
### G169 · Neo X / Launa x402 buyer
**Gotcha:** **Launa's buyer helpers can't pay xGAS on Neo X with a spend limit.** `@launaio/sdk/buyer` 0.0.7 (`BuyerClient.create`, `payAndFetch`, `createPaymentFetch`, `buyerClientFromEnv`; also `launa pay url` and the MCP tool `launa_pay_url`) builds a bare `new x402Client()` and offers no option for spend controls or policies. The x402 packages are optional dependencies (`^2.12.0`), so behaviour depends on which version gets installed: with **`@x402/*` 2.33.0** (a fresh `npm install`) it refuses xGAS before signing (`rejected by spendControls: only default assets …`, G125); with **2.14.0** (the version in launa-sdks' own lockfile) it pays **any asset and any amount the 402 asks**, with no cap.

**Fix:** For Neo X agents, pay with `@x402/fetch` directly: `x402Client.fromConfig({ schemes: [{ network: "eip155:12227332", client: new ExactEvmScheme(signer) }], spendControls: { allowedAssets: [{ network, asset: <xGAS>, maxAmountPerPayment: "<atomic cap>" }] }, policies: [(v, reqs) => reqs.filter(r => r.network === network && r.asset === <xGAS> && r.payTo === <expected payee> && BigInt(r.amount) <= cap)] })` (`recipes/neox-x402-launa.md`). Pin the `@x402/*` versions. `scripts/review.py` flags the Launa helpers and uncapped `wrapFetchWithPayment` (`X402-NO-CAP`).

**Confirmed:** 2026-12-08 on live T4 through Launa's testnet facilitator (`scripts/verify_launa_t4.sh`): with @x402 2.33.0 `BuyerClient.pay` threw the spendControls error and made no signature; with 2.14.0 it paid 0.0001 xGAS, and a 0.001 xGAS (10×) route with no question (settlement `0xf49ade4527d5d0eb82960d97ff42755b9db52960a6916b157de6562de881fefa`). `@x402/fetch` with allowedAssets + cap + policy paid and refused the 10× offer before signing in both versions. Source: `packages/typescript/src/buyer/index.ts` (`b50f5cc`) and the npm 0.0.7 `dist/buyer/index.js`.

<a id="g170"></a>
### G170 · Neo X / Agentory CLI keys
**Gotcha:** **Agentory CLI 1.4.2 and earlier (`717f7d8` and before) don't keep a generated key for a Neo X project.** The wizard prints "Back up your wallet" with only the address and writes the key nowhere, so GAS sent to that address can't be moved; `--config` generates no key at all. Other EVM targets write the key to `.env` with the default file mode.

**Fix:** Use agentory-cli **1.4.3 or later** (`a59d7e3`). With no wallet given (wizard or `--config`), it saves the generated key to `.agent-key` in the project (mode 600, in `.gitignore`), writes `.env` (mode 600) with `PRIVATE_KEY_FILE=.agent-key`, and prints the address and the file's path, never the key. Generating again into the same folder stops with "already exists" instead of overwriting the key. Back up `.agent-key` before funding, and fund only after `npm run preflight` shows that address as the signer. **Then move the key out of the project before deploying it:** the project is also the A2A/MCP server you deploy, and `.gitignore` covers only git, so a Docker build context, `rsync`/`scp`, a PaaS upload or a NeoFS upload of the folder ships the key that owns the agent's NFT (and any GAS on it) to a host whose A2A endpoint has no auth (G174). The CLI writes no `Dockerfile` or `.dockerignore`, and the A2A server doesn't read the key, so after registering put it outside the project (`mv .agent-key ~/keys/<agent>.key`, `chmod 600`, set `PRIVATE_KEY_FILE` in `.env` to that absolute path; `register`, `verify` and `setAgentURI` keep working) and keep a backup offline. If you must keep it in place, list `.agent-key` and `.env` (which may hold `OPENAI_API_KEY`) in `.dockerignore` and in every upload's exclude list. Rule `AGENT-KEY-IN-DEPLOY`. **On 1.4.2 or earlier:** never fund an address the wizard printed; make the key yourself (`scripts/probes/agentory/new-key-file.mjs` writes a mode-600 file and prints only the address) and set `PRIVATE_KEY_FILE` to it.

**Confirmed:** 2026-12-17, agentory-cli 1.4.3 (`a59d7e3`) with `--config` for `neox-t4` (`scripts/verify_agentory_t4.sh`): `.agent-key` and `.env` mode 600, `.agent-key` gitignored, the key not in the CLI output, preflight's signer equal to the printed address, a second generate refused; the same key then registered agent 7 on T4 and was swept to 0 (recipe §5–7). The wizard uses the same key generation and file writing (`src/wizard.ts`, `src/generator.ts`); it wasn't run interactively. Moving the key out: 2026-12-18, same script and commit (step 2b): no `Dockerfile`/`.dockerignore` generated, preflight with an absolute `PRIVATE_KEY_FILE` outside the project shows the same signer, no project file holds the key, and the A2A server answers every A2A check with no key reachable (`PRIVATE_KEY_FILE` pointing at a missing file); `src/a2a-server.ts` imports only `src/agent.ts` (OpenAI), not the signing code. 1.4.2's behaviour: 2026-12-09 with the same script at `717f7d8`.

<a id="g171"></a>
### G171 · Neo X / Agentory managed metadata
**Gotcha:** **Agentory CLI 1.4.2 and earlier sign whatever text the Agentory API returns as the managed-upload challenge, with the agent's registration key.** A wrong or hostile `AGENTORY_API_BASE_URL` can get a signature over any text from that key: a login message for another site, or an onesig session-wallet message (G167), whose signature *is* a key.

**Fix:** Use agentory-cli **1.4.3 or later**. It signs only Agentory's own upload statement, and only when every field matches this registration (signer, chain, registry, agent id, metadata hash) and the challenge hasn't expired (15 minutes at most); anything else stops with "Nothing was signed. Check AGENTORY_API_BASE_URL." Still set `AGENTORY_API_BASE_URL` to exactly `https://staging.agentory.xyz` (T4) or `https://agentory.xyz` (MainNet): there's no default and the CLI doesn't derive it from the chain. Register with a key that holds only the registration gas, not the user's main wallet. **On 1.4.2 or earlier**, that dedicated key is the only protection: it must sign nothing else.

**Confirmed:** 2026-12-17, agentory-cli 1.4.3 (`a59d7e3`) on an Anvil fork of T4 against a local stand-in for the API (`scripts/probes/agentory/fake-agentory-api.mjs`, run by `scripts/verify_agentory_t4.sh`): a login text for another site, the statement for another agent id, for other metadata, and an expired one were each refused with nothing signed and nothing uploaded; the matching statement was signed. A real registration against `https://staging.agentory.xyz` on T4 signed Agentory's challenge and published (agent 7). Source: `src/neox/storage/managed-upload-auth.ts` (`assertManagedUploadChallengeMessage`). 1.4.2 (`717f7d8`) checked only that the message was a non-empty string (read 2026-12-08).

<a id="g173"></a>
### G173 · Neo X / Agentory CLI service endpoint
**Gotcha:** **An Agentory A2A project starts with a placeholder endpoint and `active: true` in `src/agent-config.ts`** (`https://YOUR_PUBLIC_HOST/.well-known/agent-card.json`). **Agentory CLI 1.4.2 and earlier register it as-is**, without a warning, into the public registration file on NeoFS and Agentory; fixing it afterwards costs another upload and `setAgentURI`.

**Fix:** Use agentory-cli **1.4.3 or later**: preflight and `dry-run` warn about the placeholder, and `npm run register` refuses before minting ("Registration refused; nothing was sent"). It catches only the literal `YOUR_PUBLIC_HOST`, so still set `services` yourself: your real public card URL, or `services: []` with `active: false` for an agent that isn't served yet. A `localhost` or example-domain endpoint passes the CLI. Check the `decodedMetadata` in `registration-result.json` afterwards. **On 1.4.2 or earlier**, nothing warns you: edit `src/agent-config.ts` before `npm run register`. `scripts/review.py` flags the placeholder and example domains (`AGENT-PLACEHOLDER-ENDPOINT`, security review §6.7).

**Confirmed:** 2026-12-17, agentory-cli 1.4.3 (`a59d7e3`) with `scripts/verify_agentory_t4.sh`: preflight on T4 printed the placeholder warning; on an Anvil fork of T4 with a funded key, `npm run register` refused and the key's nonce stayed 0. Source: `src/neox/services.ts` (`findPlaceholderServices` matches the `YOUR_PUBLIC_HOST` text). On T4, agent 7 registered with `services: []` and `active: false` and was listed on Agentory staging. 1.4.2's silent preflight: 2026-12-09, same script at `717f7d8`.

<a id="g174"></a>
### G174 · Neo X / Agentory CLI A2A server
**Gotcha:** **The A2A server Agentory CLI 1.4.2 and earlier generate reads an older message shape and sends every message to OpenAI.** It reads `parts[].type`, so an A2A v0.3 message (`parts[].kind`, as A2A SDK clients send) reaches the agent as an **empty string**; replies aren't v0.3 Tasks; the card has no `protocolVersion` and a fixed `http://localhost:3000` url; without `OPENAI_API_KEY` each request still goes to OpenAI and returns its 401.

**Fix:** Use agentory-cli **1.4.3 or later**. Its server reads `kind` (and the older `type`), takes `contextId` from the message, returns v0.3 Tasks and Messages with the standard error codes, declares `protocolVersion: "0.3.0"` and `preferredTransport: "JSONRPC"`, and takes the card's url from `PUBLIC_URL`. Without `OPENAI_API_KEY` it answers "LLM not configured … You said: …" itself. It's still a starting point: put your own logic in `generateResponse` (`src/agent.ts`), set `PUBLIC_URL` when you deploy, and test with the A2A client callers will use. The endpoint has no authentication or rate limit: with `OPENAI_API_KEY` set, anyone who finds the public URL spends your OpenAI credit, so add a limit or auth before publishing it. **On 1.4.2 or earlier**, read both `kind` and `type` in `message/send` yourself and replace the OpenAI call. Neo X registration doesn't need the A2A server or OpenAI.

**Confirmed:** 2026-12-17, agentory-cli 1.4.3 (`a59d7e3`) with `scripts/probes/agentory/a2a-check.mjs` against a generated project started without a key (run by `scripts/verify_agentory_t4.sh`): a v0.3 message got a completed v0.3 Task with the text, `contextId` carried over, the older `type` shape was read, `tasks/get` worked, unknown task -32001 and unknown method -32601, the card declared 0.3.0/JSONRPC and `PUBLIC_URL`'s url. No auth or rate limit: `src/a2a-server.ts` has only `express.json()` and an error handler. 1.4.2 (`717f7d8`): v0.3 text arrived empty and the keyless reply was OpenAI's 401 (2026-12-09).

<a id="g175"></a>
### G175 · Neo X / onesig React hook cache
**Gotcha:** **onesig's React hook stores the session wallet's private key in `localStorage` by default.** `useSessionWallet` (`@cityofzion/onesig/react` v0.2.0) caches `{ privateKey, address, … }` under `onesig:…` keys unless `storage: null` is passed. Any script on the origin (an XSS, a compromised dependency, a browser extension with page access) can read it and drain the wallet, and it stays after the tab closes.

**Fix:** For anything but a demo, pass `storage: null` (the user signs once per visit) or a `sessionStorage`-backed store, keep the session wallet's balance small, and cap payments in the app. Or cache only the address, as `scripts/probes/onesig/page/app.js` does, and re-derive with one signature. On a shared origin (a NeoFS gateway, G177) another site can **overwrite** that cached address too, so treat it as a display hint, never as proof: re-derive from a fresh signature before sending anything to or from the session wallet, and expect a forged cache to show a wrong balance or make recovery report "signed differently" (no funds move, because the key always comes from the signature). Never put the page on a shared NeoFS gateway origin: every site there reads the same `localStorage` (G177). `scripts/review.py` flags a stored key (`SESSION-KEY-STORED`, security review §6.6).

**Confirmed:** 2026-12-09 by reading the built `dist/react.js` of v0.2.0 (`storage.setItem(key, JSON.stringify({ … privateKey … }))`, default `window.localStorage`) and its own doc comment ("The cache holds the private key"). The hook wasn't rendered here; the page example without the hook keeps `localStorage` key-free (checked in `page/test/e2e.mjs`). The shared-origin overwrite of the cached address: 2026-12-16, by reading a dApp's session code against onesig's `deriveSessionWallet` (a page that compares the fresh derivation with the cache refuses a mismatch), together with G177's cross-container `localStorage` run; not exploited.

<a id="g184"></a>
### G184 · Foundry / forge create
**Gotcha:** **`forge create … --constructor-args` takes every word after it as a constructor argument, flags included.** With `--constructor-args a b --json` for a two-argument constructor, forge stops with `Constructor argument count mismatch: expected 2 but got 3`. **When the count happens to match, it deploys a wrong contract without any error:** `--constructor-args x --json` deployed `T("x", "--json")`. `--broadcast`, `--priority-gas-price` and the rest are swallowed the same way.

**Fix:** Put `--constructor-args` **last** on the line, after every flag, as the recipes and templates do, or pass the arguments from a file with `--constructor-args-path <file>`. After deploying, read a constructor-set value back (`cast call <addr> "name()(string)"`). `python3 scripts/review.py` flags a `forge create` line with a flag after `--constructor-args` (`FORGE-ARGS-NOT-LAST`).

**Confirmed:** 2026-12-09, forge 1.10.1 (`7c15a1d`) against a local Anvil: `T(string, string)` with `--constructor-args "" "" --json` → count mismatch; `--json --constructor-args "" ""` → deployed, JSON output; `--constructor-args x --json` → deployed, `b()` = `"--json"`.

<a id="g192"></a>
### G192 · Neo X / emptying an account
**Gotcha:** **An EIP-1559 send of `balance − gas × maxFeePerGas` doesn't empty the account.** The transaction is charged `gas × (base fee + tip)`, not its cap, so `gas × (maxFeePerGas − price paid)` stays behind. With the usual cap of 2 × base + tip on T4 (base 20 gwei, tip 20 gwei: cap 60 gwei, paid 40 gwei) that is 0.00042 GAS on a plain transfer, and more with a higher cap. It is less than any transfer's fee, so it can never be sent: every "return what's left" of a session wallet, agent wallet or throwaway deploy key strands it.

**Fix:** Send the sweep as a **legacy-type** transaction: `type: "legacy"`, one `gasPrice`, `value = balance − gas × gasPrice`. A legacy transaction pays its whole `gasPrice`, so the fee is known before sending and the account ends at exactly 0. Pick `gasPrice` ≥ next block's highest base fee plus the 20 gwei tip (base + base/8 + 20 gwei; at least 40 gwei, G7), so the send doesn't wait if the base fee rises. Use the gas a plain transfer uses (21000 to an ordinary account; estimate it for any other recipient) and set `gas` to that exact figure: unused gas is refunded and would be left behind again. Read the balance first and skip the send when it is below the fee. Examples: the "Return what's left" button in `scripts/probes/onesig/page/app.js` and the sweep in `recipes/neox-agentory-register.md` §7. `scripts/review.py` flags `value = balance − … maxFeePerGas` (`EVM-SWEEP-DUST`, security review §6.5).

**Confirmed:** 2026-12-16 with `scripts/probes/neox-sweep/sweep-probe.mjs` (viem 2.58.10, Foundry 1.10.1): on Anvil (20 gwei base fee) and on live T4 (`T4=1`, ~0.003 GAS), an EIP-1559 send of `balance − 21000 × 60 gwei` left `21000 × (60 − 40) gwei` = 0.00042 GAS on T4 (tx `0x407ecf04ec6bfff4748f12df2407dace903bb0e63d0e13bec262f360b333127f`); a legacy send at 42.5 gwei paid exactly 42.5 gwei and left 0 (tx `0x86ef3bcca437388af4ea306e5656ea4c87a1612d7de137312fe167865f9dc5ab`). The onesig page's button is checked to end at 0 in `scripts/probes/onesig/page/test/e2e.mjs` (Anvil, headless Chromium).

<a id="g202"></a>
### G202 · Neo X / Agentory registration file (`uri` mode, `data:` URIs)
**Gotcha:** **Agentory reads an agent's registration file once, when it indexes the URI update, and doesn't retry a file that isn't there. Agentory CLI's `metadataStorage: "uri"` mode points the agent at your URL before you can publish the file.** In `uri` mode the CLI (1.4.3) checks only the URI's syntax: `https://`, `ipfs://` or `neofs:`, at most 2,048 characters, no spaces or credentials, and **no `data:`**. It never uploads, fetches or reads the file. `npm run register` sends `register()` and then, seconds later, `setAgentURI(agentId, metadataUri)`. The file has to name the new `agentId` in `registrations[]`, and the id is only known after `register()`, so the file can't be there in time. `npm run verify` compares only the `tokenURI` string, so it passes even when the URL is a 404. Running `register` again doesn't help either: the CLI refuses to update a finished registration. Agentory then shows "A registration metadata URI is set on-chain, but the referenced resource could not be found at index time" and the agent's page stays empty. Two more things:
- **A file on the NeoFS TestNet gateway** (`rest.t5.fs.neo.org`) **wasn't read for a T4 agent even when it was there.** A second `setAgentURI` to a URL that served 200 `application/json` was indexed, and Agentory still said "not found" ten minutes later (seen by a project building on this guide, 2026-12-17). The cause isn't confirmed from Agentory's code. Agentory's own managed files for T4 agents are on NeoFS **MainNet** (`recipes/neox-agentory-register.md` §6). On 2026-12-17 no T4 agent pointed at the TestNet gateway, so nobody else's case could be checked. Use another https host, a NeoFS MainNet object, or a `data:` URI.
- **A `data:application/json;base64,…` URI works and keeps extra fields** (e.g. an N3 address), **but it is stored on chain, in the registry's storage and the `URIUpdated` event.** On top of a short URI it costs about **22,100 gas per new 32-byte slot, ≈ 690 gas a byte**: a 1,397-character URI used 963,353 gas, 0.0385 GAS at T4's 40 gwei, against about 50,000 gas for a URL. Overwriting an earlier long URI costs much less (≈ 5,000 gas a slot): 273,717 gas for 1,249 characters over 1,397. Minify the JSON first. Anything in it is public for good: replacing the URI later doesn't remove it from history. Never put a key, an email address, an API token, private endpoints or anything else that shouldn't be public in it. The same goes for a URL file, but that one can at least be taken down.
`setAgentWallet` checked 2026-12-19 on an Anvil fork of T4 (Foundry 1.10.1, `scripts/probes/agentory/set-agent-wallet-fork.sh`, Anvil test accounts): the owner's send with the playing wallet's signature sets it; refused when the playing wallet sends it itself (`Not authorized`), with a deadline an hour ahead (`deadline too far`) or a signature by another key (`invalid wallet sig`); the playing wallet's `setAgentURI` reverts; a transfer clears it. Matches `IdentityRegistryUpgradeable.sol` in `erc-8004/erc-8004-contracts` `b9e466c`.
Reported upstream: [AxLabs/agentory-cli#23](https://github.com/AxLabs/agentory-cli/issues/23) (NeoFS TestNet file not read), [#24](https://github.com/AxLabs/agentory-cli/issues/24) (`uri` mode sets the URI before the file can list the id; `verify` passes a 404), [#25](https://github.com/AxLabs/agentory-cli/issues/25) (`agentWallet` not compared with the signer) (2026-12-18).

**Fix:**
- **To keep the CLI's fixed document** (name, description, image, services, `active`, `registrations[]`; `buildRegistrationMetadata` has no room for other fields), use `managed` storage (recipe §2–§6) and stay out of `uri` mode.
- **For your own file** (extra fields, your own host): register with `uri` mode and your planned URL, then publish the file with the minted id in `registrations[]`, check it loads, and send `setAgentURI` again from the owner key. Agentory reads the file again on the new update (a `data:` URI sent this way decoded at the first check). `scripts/probes/agentory/set-agent-uri.mjs <rpc> <agentId> <url> [--data] [--send]` does this from `PRIVATE_KEY_FILE`. It checks ownership, that the URL serves `application/json` listing the id on this registry, simulates, and checks `tokenURI` after. Recipe §11.
- **On T4, don't host the file on the NeoFS TestNet gateway.** Use a `data:` URI (budget ≈ 0.03 GAS per KB at 40 gwei) or an https host Agentory can read.
- **`agentWallet` in the CLI config** only stops the CLI generating a key; for Neo X it is used for the README and the x402 payee. The CLI signs with `PRIVATE_KEY_FILE` / `PRIVATE_KEY` and doesn't check that key against `agentWallet`; with `agentWallet` set it writes no `.env`, so add `PRIVATE_KEY_FILE=<file>` yourself. `ownerOf` and `getAgentWallet` are then the signer. **Don't register with the agent's playing wallet** (the key the server uses to play or pay): that key has to live on the server, and the registrant owns the agent's NFT and can repoint its URI, so a compromised server would lose the identity too (G170, security review §6.7). Register with a separate owner key kept off the server, then name the playing wallet with **`setAgentWallet(agentId, newWallet, deadline, signature)`**: the playing wallet signs EIP-712 `AgentWalletSet(uint256 agentId,address newWallet,address owner,uint256 deadline)` (domain `ERC8004IdentityRegistry`, version `1`, the chain ID, the registry address) on the server, and the owner sends the transaction from its own machine within the deadline (at most 5 minutes ahead). Only the signature leaves the server. `getAgentWallet` then returns the playing wallet and `ownerOf` stays the owner; the playing wallet can't change the URI or set itself. **Transferring the NFT clears `agentWallet`** (to 0x0): set it again after a transfer. Recipe §11.

**Confirmed:** 2026-12-17.
- **From source:** agentory-cli 1.4.3 (`a59d7e3`): `src/neox/metadata.ts` (`validateRegistrationMetadataUri`: "Validate syntax only… does not fetch", protocols `https:`/`ipfs:`/`neofs:`, `REGISTRATION_URI_MAX_LENGTH` 2048; `buildRegistrationMetadata`), `src/neox/storage/user-uri.ts` ("The CLI does not upload, fetch, or rewrite the document"), `src/neox/register.ts` (`register()` then `setAgentURI`; "This command does not update completed registrations"), `src/neox/verify.ts` (`uri` mode compares `tokenURI` only), `src/neox/config.ts` (signer from `PRIVATE_KEY_FILE`/`PRIVATE_KEY`), `src/generator.ts` (`.env` written only for a generated key).
- **On T4, read-only:** five agents (ids 17–21) registered by a project building on this guide. Agentory staging's API (`/api/agents/neox-t4/17`) shows `metadataStatus: "decoded"` with the custom `neoN3` field. Receipts: the `data:` update `0xb9ef01b0…dce16150` used 963,353 gas at 40 gwei, and the earlier URL update `0xdb0b9c2e…aa8390e9` used 50,500. The NeoFS TestNet miss is that project's observation. `tokenURI` of agents 1–130 on 2026-12-17: only `neofs:` (MainNet) objects and https hosts, none on `rest.t5.fs.neo.org`.
- **On an Anvil fork of T4** (Foundry 1.10.1, viem 2.58.8): `set-agent-uri.mjs` refused a key that isn't the owner, a file listing another agent id and a 404, and sent a URL and a `data:` URI (273,717 gas, over a 1,397-character one), with `tokenURI` checked each time.
