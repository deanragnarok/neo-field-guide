# Template: token transfer indexer (Neo N3 + Neo X)

One small Node program (≥ 22.13, **no dependencies**: `node:sqlite`, `fetch`, `WebSocket`) that follows one token's transfers into SQLite and serves them as JSON. Same code for N3 (NEP-17 `Transfer` notifications) and Neo X (ERC-20 `Transfer` logs). Background: `knowledge/concepts/indexing.md`.

```bash
# N3 TestNet GAS from block 21,659,000 (public node: polling only, G143)
node indexer.mjs --chain n3 --rpc https://testnet1.neo.coz.io:443 --contract 0xd2a4cff31913016155e38e474a2c06d08be276cf --from 21659000 --port 8080
# your own NeoGo node: add --ws ws://127.0.0.1:20332/ws   (new blocks within a second)
# Neo X T4 ERC-20, WebSocket head signal
node indexer.mjs --chain neox --rpc https://neoxt4seed1.ngd.network --ws wss://neoxt4wss1.ngd.network --contract 0x… --from <deploy block> --port 8080
curl localhost:8080/status
curl 'localhost:8080/transfers?address=N…&limit=20'      # Neo X: 0x… (any case)
curl 'localhost:8080/transfers?address=N…&limit=20&before=<cursor>'   # next page: the last row's "cursor" (block:tx:idx)
```
Options: `--to <block>` (backfill and exit), `--db <file>` (default `transfers.db`; several feeds can share one), `--poll <s>` (5), `--concurrency <n>` (N3 blocks fetched in parallel, 8), `--chunk <blocks>` (Neo X first `eth_getLogs` range, 2000), `--read auto|blocknotifications|applog` (N3), `--feed <name>`. Restarting resumes from the database; `--from` only applies to a new feed.

| File | What |
|---|---|
| `indexer.mjs` | Loop + HTTP API. Reads blocks by number from the cursor up to the **final** head (N3 `getblockcount − 1`, Neo X `finalized`); WebSocket (`block_added` / `newHeads`) only wakes it up, polling is the fallback. Checks the stored tip's hash before continuing and stops (exit 3) if it changed |
| `n3.mjs` | `getblocknotifications` on NeoGo nodes, else `getapplicationlog` for the block (OnPersist/PostPersist: fee burns, GAS mints) and each tx; **HALT executions only** (G142); LE script-hash bytes → `N…` address; mint/burn = `null` |
| `neox.mjs` | `eth_getLogs` by address + Transfer topic in chunks that halve on range/size errors and grow back; skips ERC-721 (4 topics) and `removed` logs; uses `blockTimestamp` |
| `db.mjs` | SQLite: `transfers (feed, block, tx, idx, from, to, amount, time)` PK `(feed, tx, idx)`, `blocks`, `cursor`; a block's rows + cursor in **one transaction** (crash-safe, re-insert = no-op via `ON CONFLICT DO NOTHING`) |
| `rpc.mjs` | JSON-RPC with timeout and retries for network errors/5xx/429; node errors are thrown at once |
| `test/unit.test.mjs` | 5 tests: decoders (N3 address bytes, mint/burn, malformed; ERC-20 vs ERC-721), range halving against a fake capped node, DB idempotency and rollback |

| Status | Detail |
|---|---|
| ✅ Local chains | `scripts/verify_indexer.sh` (2026-12-07, incl. parallel N3 fetch): NeoGo v0.124.0 privnet with WebSocket (transfers visible within 1 s with polling at 60 s; FAULTed tx's transfer not indexed; SIGKILL + transfers while down + restart → caught up, no duplicates; both N3 read paths identical) and Anvil 1.10.1 (only finalized blocks; WebSocket `newHeads`; restart through a proxy capping `eth_getLogs` at 5 blocks; a reorg below the stored tip → exit 3) |
| ✅ N3 TestNet | GAS backfills through COZ (NeoGo, `getblocknotifications`) and seed1t5 (C# 3.11.3, app logs) give identical rows, incl. tx transfers, fee burns and mints; 500 blocks in 29–38 s with 8 in parallel |
| ✅ Neo X T4 | 200,000-block backfill of an ERC-20 (`0xd4ac…e443`, 492 transfers) = a direct `eth_getLogs`; same rows through a second RPC with chunk 500, SIGKILL and restart; live follow on `neoxt4wss1` |
| Not covered | NEP-11/ERC-721 (different payload: add a decoder), MainNet, Postgres (the `commit` contract is the part to keep), a page (the dApp templates can read `/transfers`) |
