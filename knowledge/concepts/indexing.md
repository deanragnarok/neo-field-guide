# Indexing and event listening (N3 and Neo X)

**Checked:** 2026-12-07: NeoGo v0.124.0 privnet, Anvil 1.10.1, N3 TestNet (`testnet1.neo.coz.io` NeoGo 0.124.0, `seed1t5.neo.org` Neo 3.11.3), Neo X T4 (`neoxt4seed1`, `testnet.rpc.banelabs.org`, `neoxt4wss1/2`) and MainNet (`mainnet-1.rpc.banelabs.org`). Template: `templates/indexer-transfers/` (Node ≥ 22.13, no dependencies). Recipe: `recipes/indexer-transfers.md`. Gotchas: G142, G143 (N3), G119 (viem block cache).

## 1. What to build on (both chains)
- **Both chains have one-block finality (dBFT):** no reorgs on N3 or Neo X, so a block is final once it exists. You don't need a confirmation window or rollback logic. Still store the last block's hash and check it before continuing: a different hash means the wrong network (a TestNet RPC in a MainNet config) or a local chain that was reset (Anvil `anvil_reorg`). Stop then; don't mix data.
- **Pull blocks by number from a cursor; treat push as a hint.** WebSocket messages can be missed (disconnects, NeoGo `event_missed`). The template reads every block by index from the cursor and uses WebSocket only to wake up sooner, with polling as the fallback. Backfill and live follow are then the same code.
- **Exactly once across restarts:** write a block's rows **and** the cursor in one database transaction, and make rows idempotent with a primary key (`(tx, index)`). A crash then repeats at most one block, and the re-insert does nothing. SQLite: use `ON CONFLICT (…) DO NOTHING`, not `INSERT OR IGNORE`, which also silently drops rows that break `NOT NULL` (found by the template's unit test).
- **Amounts:** store as decimal strings or integers of the raw value (NEP-17/ERC-20 amounts exceed 2^53); format with the token's decimals at display time.

## 2. N3
| Read path | Nodes | Calls per block | Notes |
|---|---|---|---|
| `getblocknotifications(blockHash, {contract, name})` | **NeoGo only** (C#: `-32601`) | 2 (`getblock` + this) | HALT executions only; grouped `onpersist` / `application` / `postpersist`; each item has `container` (tx hash, or the block hash for the two block triggers) |
| `getapplicationlog(blockHash)` + `getapplicationlog(txHash)` per tx | any node with ApplicationLogs (public seeds have it) | 2 + txs | **Filter `vmstate == "HALT"` yourself** (G142); the block log has OnPersist and PostPersist executions |
| WebSocket `/ws` `subscribe` (`block_added`, `notification_from_execution` with `contract`/`name`/`parameters` filters, `transaction_executed`) | **your own NeoGo node** (public COZ endpoints refuse the upgrade, C# has none, G143) | – | Order is the chain's order; only successful executions; reconnect = resubscribe; `event_missed` = catch up by polling |

- **GAS moves outside transactions:** OnPersist burns each tx's fees (`Transfer(sender, null, sysfee+netfee)`), PostPersist mints the primary's reward (`Transfer(null, validator, …)`); a GAS indexer that reads only tx logs misses them. Key these rows by block hash + trigger (both share the block hash as container).
- **Transfer payload:** `[from, to, amount]`; `from`/`to` are 20-byte ByteStrings in **stored (little-endian) order**: address = base58check(`0x35` + those bytes) directly; `Any`/null = mint/burn. Contract hashes in `contract` fields are the `0x` display form (reversed; G12).
- **Head:** `getblockcount − 1` is final. Throughput from Australia to public TestNet nodes: ~2 blocks/s one at a time, 13–17 blocks/s with 8 blocks fetched in parallel and committed in order (500 blocks: 292 s → 38 s on COZ, 216 s → 29 s on seed1t5). A full TestNet backfill (21.6 M blocks) through public RPC isn't realistic; start at the contract's deploy block (`getcontractstate` doesn't give it: use the deploy tx's height, or the first block you care about).
- **C# nodes cap JSON-RPC batches at 10** (G131), which is why the template sends single calls in parallel instead of batches.
- **Node transfer logs (`getnep17transfers`/`getnep11transfers`) are not an index.** NeoGo nodes never list transfers a contract makes in its deploy block, such as a mint in `_deploy` (G199); C# nodes leave out fee burns and GAS rewards, so their history doesn't add up to the balance (G111). Index from app logs as above.
- **Call `getapplicationlog` without a trigger filter.** `"All"` and `"System"` return no executions on C# nodes (G200); filter by each execution's `trigger` yourself.

## 3. Neo X
- **`eth_getLogs` range:** the public RPCs had no block-range cap (2026-12-03, `neox-core.md` §9; 200k-block query on T4 answered at once), but other providers cap at 1k–10k blocks or by result size. Read in chunks from the deploy block, halve on a "too many / range / limit" error, grow back after successes (`templates/indexer-transfers/neox.mjs`; tested against a proxy that refuses > 5 blocks).
- **Finality tags:** `finalized` and `safe` are **latest − 1** on T4 and MainNet (2026-12-07); index up to `finalized`. (Anvil with `--slots-in-an-epoch 1`: latest − 2; default 32 → latest − 64.)
- **Logs carry `blockTimestamp`** (T4/MainNet geth 1.17), so no extra `eth_getBlockByNumber` per block for times.
- **WebSocket:** `wss://neoxt4wss1.ngd.network` / `wss2` (T4), `wss://mainnet.wss1.banelabs.org` (MainNet, `neox-core.md` §1): `eth_subscribe newHeads` delivered every block (~6 s on T4); `logs` subscriptions accepted. Use as a signal, as on N3.
- **ERC-20 vs ERC-721 Transfer:** same topic0; ERC-721 has the tokenId as a 3rd indexed topic (4 topics). Filter by topic count.
- **viem clients:** `getBlockNumber()` is cached (G119); an indexer should use raw RPC or `cacheTime: 0`.

## 4. Serving
The template serves `GET /status` (cursor, head, lag, counts, last error) and `GET /transfers?address=&limit=&before=<block>` (newest first, amounts as strings, CORS `*`) from the same process, so a dApp page can list an account's history without scanning logs in the browser. Lag = blocks between the cursor and the final head; alert if it grows.
