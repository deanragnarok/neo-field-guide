# Recipe: index a token's transfers (N3 + Neo X) into SQLite and serve them as JSON

**Status:** ✅ Tested end to end, 2026-12-07 (`scripts/verify_indexer.sh`, §4).
**Tested on:** macOS 27.2 arm64 · Node 24.22.3 (`node:sqlite`, SQLite 3.54.1) · neo-go v0.124.0 privnet · Foundry/Anvil 1.10.1 · N3 TestNet (COZ NeoGo 0.124.0, seed1t5 Neo 3.11.3) · Neo X T4 + MainNet RPCs.
**Automated check:** `bash scripts/verify_indexer.sh` (~1 min; local chains only).
**Template:** `templates/indexer-transfers/`. **Background:** `knowledge/concepts/indexing.md`.

## 1. Pick the node
- **N3:** any public node works for polling if it passes `python3 scripts/check_huyao_live.py mainnet` (or `testnet`); the feed keeps checking the node's confirmed state while it runs (G207, G209). Before crediting a deposit of value, confirm the recipient and the amount on two nodes: `python3 scripts/n3_contract.py check-event <rpc1>,<rpc2> <txid> <token hash> Transfer --to <your address> --amount <raw integer> --confirm 2`. Without `--to` and `--amount` it says `ok` for any transfer of that token, to anyone. Exit 3 means unknown: don't credit yet. It compares nodes of two different operators, and prints the payer and the event's number in the transaction: record **txid + event number** for each credit, so each deposit is credited once and a transaction with two deposits counts twice. **Know whose deposit it is before crediting:** txids are public, so never credit the person who hands one in; use a deposit address per customer, an order id your contract stores with the payment, or an address the customer has proved is theirs by signing in. With a NeoGo node (`*.neo.coz.io`) each block is 2 calls (`getblocknotifications`); with a C# node (`seed*.neo.org`) it is 2 + one per tx, and you must drop FAULTed executions (G142). For WebSocket push you need **your own NeoGo node** (public ones refuse `/ws`, G143).
- **Neo X:** the public RPCs answer any `eth_getLogs` range; WebSocket `wss://neoxt4wss1.ngd.network` (T4), `wss://mainnet.wss1.banelabs.org` (MainNet).

## 2. Backfill, then follow
```bash
cd templates/indexer-transfers
```
```bash
node indexer.mjs --chain n3 --rpc https://testnet1.neo.coz.io:443 --contract 0xd2a4cff31913016155e38e474a2c06d08be276cf --from 21658986 --to 21659186 --db gas.db
```
Ran 2026-12-07: 204 rows (1 tx transfer = a Neon wallet self-send `0xacdc…b861` in block 21,659,086, 102 fee burns / mints from the block triggers); the same command against `http://seed1t5.neo.org:20332` gave identical rows. Drop `--to` and add `--port 8080` to keep following; `--ws ws://<your NeoGo>:20332/ws` for sub-second updates.
```bash
node indexer.mjs --chain neox --rpc https://neoxt4seed1.ngd.network --ws wss://neoxt4wss1.ngd.network --contract 0xd4ac6b385c16cd94a8e54ab422138833804ae443 --from 11290000 --port 8080
```
Ran 2026-12-07: 200,000 blocks (492 transfers) backfilled in a few seconds with chunks growing 2,000 → 50,000, then followed T4 live (`/status` lag 0–1).

## 3. Use it
```bash
curl -s localhost:8080/status
```
```bash
curl -s 'localhost:8080/transfers?address=0x…&limit=20&before=11490000'
```
`/status`: `next` (first block not yet indexed), `head` (final head), `lag`, `transfers`, `errors`, `lastError`. `/transfers`: newest first; `amount` is the raw integer as a string; `from`/`to` `null` for mint/burn; `time` in seconds (N3 block time, Neo X `blockTimestamp`).

## 4. What the check script proves (`verify_indexer.sh`)
| Case | Result |
|---|---|
| N3: 3 GAS transfers with polling every 60 s and `--ws` | in `/transfers` within 1 s of `--await` (WebSocket signal) |
| N3: GAS to a contract without `onNEP17Payment`, sent with `invokefunction --force` | tx FAULT, its app log still has the `Transfer` (NeoGo), **not indexed** |
| N3: SIGKILL, 2 transfers while down, restart | resumes at the cursor, all 5 transfers, no duplicates |
| N3: same blocks via `--read applog` | identical rows to `getblocknotifications` |
| Neo X: transfers in the 2 newest (unfinalized) Anvil blocks | not indexed until 2 more blocks |
| Neo X: SIGKILL, restart through a proxy refusing > 5-block `eth_getLogs` | 5 refusals, chunk 50 → 3, all 6 transfers once |
| Neo X: `anvil_reorg 4` below the stored tip | indexer exits 3 with "hash changed", writes nothing |

## 5. Adapting it
- **Another event:** change the decoder (`decodeTransfer` / `decodeTransferLog`) and the table; keep `commit()` (rows + cursor in one transaction) and the `(tx, idx)` key.
- **NEP-11 / ERC-721:** N3 NEP-11 `Transfer` has 4 values (`tokenId` last); ERC-721 has 4 topics. Both are skipped by the current decoders on purpose.
- **Postgres or another store:** keep the same transaction boundary and an `ON CONFLICT DO NOTHING` insert.
- **Speed:** N3 latency dominates; raise `--concurrency` (8 → ~8× faster from Australia; stay polite to public nodes). Neo X: `--chunk`.
