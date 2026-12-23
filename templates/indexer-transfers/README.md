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

## Outflow alert for accounts you hold keys for
A service that holds keys for other people (a tipping or chat bot with an account per user, a game server's balances, a payout agent's hot wallet) loses everything at once if its server or credentials are taken, and nobody notices unless something watches the accounts. In the GasBot incident on N3 MainNet (a custodial chat tipping bot), old server credentials were used to drain 504 user accounts in 16 minutes on 2026-11-21; it was found 19 days later when a user reported missing funds (Neo News Today, 2026-12-17). This mode is the "something watches".
```bash
# N3: alert when the hot accounts send more than 50 GAS, or when more than 3 of them send anything, within 1,200 blocks (≈ 1 h at 3 s blocks; read `Policy.getMillisecondsPerBlock`, G11)
node indexer.mjs --chain n3 --rpc <your node> --contract 0xd2a4cff31913016155e38e474a2c06d08be276cf --from <current height> \
  --watch-file hot-accounts.txt --alert-window 1200 --alert-max-out 5000000000 --alert-max-senders 3 \
  --alert-file /var/run/payouts/STOP --alert-url https://alerts.example/hook --port 8080
curl localhost:8080/alerts
```
- `--watch N…,N…` and/or `--watch-file <file>` (one address per line, `#` comments). **The file is read again when it changes: add a new user's account to it before the account holds anything.** If it's unreadable, empty or has a wrong address, the old list stays in use and payouts stop until it's fixed. Only transfers **out** of these accounts count, including GAS fee burns (`to` = `null`).
- `--alert-max-out` is in the token's **integer units** (GAS: 8 decimals, so 50 GAS = `5000000000`). `--alert-max-senders` catches a drain of many accounts with small balances, which a total limit misses.
- On an alert: an `ALERT fire` line on stderr (also with `--quiet`), the record at `GET /alerts`, a POST of the same JSON to `--alert-url`, and `--alert-file` written. File and webhook are independent, and each is retried until it works. While the limit is still exceeded, every further outflow sends a `repeat` and writes the file again if someone deleted it. The file stays when the window clears: a person deletes it after looking. That's why `--alert-file` is required: without it payouts would resume by themselves once the window has passed.
- **Payout code asks before every send:** `payoutsBlocked([statusUrl, …], { from: payingAddress })` from `payout-guard.mjs` (or `node payout-guard.mjs --from <address> <status url>…`, exit 1 = stopped). With `from` it also refuses an account that isn't on the watch list. It refuses while an alert is open (over the limit, or the file still there) **and** when the watcher is unreachable, behind, or hasn't stored a block for 60 s, so killing the indexer stops payouts instead of allowing them.
- **The guard can't stop a burst.** The watcher knows only stored blocks, so every send made before the first one is indexed hears "allowed". Keep your own limit on amount and number of sends per window in the payout code, counted when it sends.
- **Run the watcher on another host than the payout code,** with its own login and RPC node. On the same server, whoever takes it can stop the indexer, delete the file and edit the watch list. `--host <private address>` lets the payout host read `/status` (default `127.0.0.1`; the API has no login, so private network only). Have a third party (an uptime monitor) alert when `/status` stops answering or `lastCommit` stands still.
- None of this stops someone who holds the keys and signs directly. The alert has to reach a person who can move the remaining funds with keys the attacker can't reach, and revoke credentials.
- **Native GAS on Neo X needs its own feed:** a plain transfer has no `Transfer` log, so an ERC-20 feed can't see a hot wallet's main balance leave. Limits are in wei:
  ```bash
  node indexer.mjs --chain neox --rpc <your node> --contract native --from <current height> --watch-file hot-accounts.txt \
    --alert-window 600 --alert-max-out 50000000000000000000 --alert-max-senders 3 --alert-file /var/run/payouts/STOP --port 8081
  ```
  It stores the accounts' own transactions (value, and the fee as a row to `null`, also for failed ones) and plain deposits, then compares `eth_getBalance` with what those add up to. GAS that left without a transaction of the account's own (a watched contract paying out, an EIP-7702 delegated account) becomes a row with tx `<block hash>:balance:<address>`. Limits of that second check: it starts at the first block read, it has the last block of the range read as its block, and GAS received inside a contract call in the same range can hide the same amount. Cost: one full block per block plus one `eth_getBalance` per account per step, so use your own node for long lists. A node that has dropped old state (full nodes keep about 128 blocks) is fine: after a long downtime the balances are compared at the first block it still has. Near the head a missing balance stops the feed, and with it the payouts.
- NFTs (NEP-11, ERC-721) aren't watched. On N3, GAS and NEO are NEP-17 tokens and are covered, one feed each. Read N3 from a node that was upgraded before every active hardfork. **Past the fork on MainNet and TestNet the feed reads only blocks whose state the state validators confirmed on that node** (`getstateheight`, about one block behind the tip; the node needs StateService, NeoGo has it built in). It stands still on a node that doesn't list the fork, was upgraded too late, or computes differently from the network (G209), and the payout guard then stops payouts. On another network the check is off. If a wrong node was used past the fork with an older copy of this template, index again from the fork height into a new `--feed`: the rows are wrong and the block hashes don't show it (G207).
- Transfers of amount 0 are ignored: on many ERC-20s anyone can emit one "from" your account.
- One feed is one token: run one indexer per token you hold and give the guard every status URL (`--feed` names keep them apart in one database).
- After a restart the window is rebuilt from the database, so an alert that was firing fires again.
- The alert sees only final, HALT transfers (the same rows as `/transfers`), so it lags a transfer by one block on N3 and by finality on Neo X.

| File | What |
|---|---|
| `indexer.mjs` | Loop + HTTP API. Reads blocks by number from the cursor up to the **final** head (N3 `getblockcount − 1`, Neo X `finalized`); WebSocket (`block_added` / `newHeads`) only wakes it up, polling is the fallback. Checks the stored tip's hash before continuing and stops (exit 3) if it changed |
| `n3.mjs` | `getblocknotifications` on NeoGo nodes, else `getapplicationlog` for the block (OnPersist/PostPersist: fee burns, GAS mints) and each tx; **HALT executions only** (G142); LE script-hash bytes → `N…` address; mint/burn = `null` |
| `neox.mjs` | `eth_getLogs` by address + Transfer topic in chunks that halve on range/size errors and grow back; skips ERC-721 (4 topics) and `removed` logs; uses `blockTimestamp` |
| `neox-native.mjs` | Native GAS of the watched accounts (`--contract native`): blocks with transactions + receipts, checked against `eth_getBalance` |
| `db.mjs` | SQLite: `transfers (feed, block, tx, idx, from, to, amount, time)` PK `(feed, tx, idx)`, `blocks`, `balances`, `cursor`; a block's rows + cursor in **one transaction** (crash-safe, re-insert = no-op via `ON CONFLICT DO NOTHING`) |
| `watch.mjs` | Outflow alert: rolling window of transfers out of the watched accounts, judged at every block (also in a long catch-up range): fire, repeat, clear; delivery to the file and the webhook with retries |
| `payout-guard.mjs` | The check payout code makes before each send; fails closed |
| `rpc.mjs` | JSON-RPC with timeout and retries for network errors/5xx/429; node errors are thrown at once |
| `test/unit.test.mjs` | 12 tests: decoders (N3 address bytes, mint/burn, malformed; ERC-20 vs ERC-721), range halving against a fake capped node, DB idempotency, rollback and paging, the outflow alert (total, senders, repeat, clear, long range, restart), its delivery and the payout guard, native GAS (failed tx, contract payout, one hidden by a deposit, dropped state) |

| Status | Detail |
|---|---|
| ✅ Local chains | `scripts/verify_indexer.sh` (2026-12-07, incl. parallel N3 fetch): NeoGo v0.124.0 privnet with WebSocket (transfers visible within 1 s with polling at 60 s; FAULTed tx's transfer not indexed; SIGKILL + transfers while down + restart → caught up, no duplicates; both N3 read paths identical) and Anvil 1.10.1 (only finalized blocks; WebSocket `newHeads`; restart through a proxy capping `eth_getLogs` at 5 blocks; a reorg below the stored tip → exit 3). Outflow alert (2026-12-20): under the limit no alert, over it an alert (file, `/alerts`, stderr); a second sender trips the senders limit; the file deleted during a drain comes back; SIGKILL + restart fires again; the payout guard refuses during an alert, with the indexer killed, and for an account not on the list; an account added to the list while running is watched, an emptied list stops payouts (2026-12-21); on Anvil a drain 300 blocks back is found while catching up. Native GAS (2026-12-21, Anvil): an account's own transfer, a watched contract paying out in someone else's transaction, and the same while the indexer was down |
| ✅ N3 TestNet | GAS backfills through COZ (NeoGo, `getblocknotifications`) and seed1t5 (C# 3.11.3, app logs) give identical rows, incl. tx transfers, fee burns and mints; 500 blocks in 29–38 s with 8 in parallel |
| ✅ Neo X T4 | 200,000-block backfill of an ERC-20 (`0xd4ac…e443`, 492 transfers) = a direct `eth_getLogs`; same rows through a second RPC with chunk 500, SIGKILL and restart; live follow on `neoxt4wss1` |
| Not covered | NEP-11/ERC-721 (different payload: add a decoder), MainNet, Postgres (the `commit` contract is the part to keep), a page (the dApp templates can read `/transfers`) |
