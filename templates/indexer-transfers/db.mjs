// SQLite store (node:sqlite, Node ≥ 22.13 / 24). One database can hold several chains/tokens ("feeds").
// Restart safety: a block's transfers and the cursor move in ONE transaction, so after a crash the indexer
// redoes at most the block it was in, and the primary key makes a re-insert a no-op.
import { DatabaseSync } from "node:sqlite";

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS transfers (
      feed TEXT NOT NULL, block INTEGER NOT NULL, tx TEXT NOT NULL, idx INTEGER NOT NULL,
      from_addr TEXT, to_addr TEXT, amount TEXT NOT NULL, time INTEGER,
      PRIMARY KEY (feed, tx, idx));
    CREATE INDEX IF NOT EXISTS transfers_from ON transfers (feed, from_addr, block);
    CREATE INDEX IF NOT EXISTS transfers_to ON transfers (feed, to_addr, block);
    CREATE INDEX IF NOT EXISTS transfers_block ON transfers (feed, block);
    CREATE TABLE IF NOT EXISTS blocks (feed TEXT NOT NULL, number INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (feed, number));
    CREATE TABLE IF NOT EXISTS balances (feed TEXT NOT NULL, address TEXT NOT NULL, amount TEXT NOT NULL, PRIMARY KEY (feed, address));
    CREATE TABLE IF NOT EXISTS cursor (feed TEXT PRIMARY KEY, next INTEGER NOT NULL);`);
  const q = {
    getNext: db.prepare("SELECT next FROM cursor WHERE feed = ?"),
    setNext: db.prepare("INSERT INTO cursor (feed, next) VALUES (?, ?) ON CONFLICT (feed) DO UPDATE SET next = excluded.next"),
    put: db.prepare("INSERT INTO transfers (feed, block, tx, idx, from_addr, to_addr, amount, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (feed, tx, idx) DO NOTHING"),   // not OR IGNORE: that also hides NOT NULL errors
    putBlock: db.prepare("INSERT OR REPLACE INTO blocks (feed, number, hash) VALUES (?, ?, ?)"),
    getBlock: db.prepare("SELECT hash FROM blocks WHERE feed = ? AND number = ?"),
    getBalances: db.prepare("SELECT address, amount FROM balances WHERE feed = ?"),
    dropBalances: db.prepare("DELETE FROM balances WHERE feed = ?"),
    putBalance: db.prepare("INSERT INTO balances (feed, address, amount) VALUES (?, ?, ?)"),
    count: db.prepare("SELECT count(*) AS n FROM transfers WHERE feed = ?"),
  };
  return {
    db,
    next(feed) { return q.getNext.get(feed)?.next ?? null; },
    blockHash(feed, n) { return q.getBlock.get(feed, n)?.hash ?? null; },
    count(feed) { return q.count.get(feed).n; },
    /** Balances stored with the last commit (neox-native.mjs), address → bigint. */
    balances(feed) { return new Map(q.getBalances.all(feed).map((r) => [r.address, BigInt(r.amount)])); },
    /** Transfers in blocks ≥ fromBlock (oldest first): primes the outflow watch after a restart. */
    since(feed, fromBlock) {
      return db.prepare(`SELECT block, from_addr AS "from", amount FROM transfers WHERE feed = ? AND block >= ? ORDER BY block`).all(feed, fromBlock);
    },
    /** Store blocks [from, to] in one transaction: transfers, the last block's hash, cursor = to + 1,
     *  and, when given, the feed's balances (replaced as a whole, so an account no longer watched is dropped). */
    commit(feed, from, to, transfers, lastHash, balances = null) {
      db.exec("BEGIN IMMEDIATE");
      try {
        let added = 0;
        for (const t of transfers) added += Number(q.put.run(feed, t.block, t.tx, t.idx, t.from, t.to, String(t.amount), t.time ?? null).changes);
        if (lastHash) q.putBlock.run(feed, to, lastHash);
        if (balances) { q.dropBalances.run(feed); for (const [a, v] of balances) q.putBalance.run(feed, a, String(v)); }
        q.setNext.run(feed, to + 1);
        db.exec("COMMIT");
        return added;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    /** Newest first. Page with `before` = the last row's `cursor` ("block:tx:idx"), never with a bare block number:
     *  a page can end inside a block, and "block < N" would skip the rest of that block. A bare number still
     *  works and means "blocks below N". */
    transfers(feed, { address, limit = 50, before } = {}) {
      const lim = Math.min(Math.max(1, Number(limit) || 50), 500);
      const args = [feed]; let where = "feed = ?";
      if (address) { where += " AND (from_addr = ? OR to_addr = ?)"; args.push(address, address); }
      if (before != null && before !== "") {
        // tx itself may contain ":" (N3 block-level rows: "0x<block hash>:onpersist"), so split from both ends
        const str = String(before), m = /^(\d+):(.+):(\d+)$/.exec(str);
        if (/^\d+$/.test(str)) { where += " AND block < ?"; args.push(Number(str)); }
        else if (m) {
          const [b, tx, i] = [Number(m[1]), m[2], Number(m[3])];
          // same order as ORDER BY: block DESC, tx ASC, idx ASC
          where += " AND (block < ? OR (block = ? AND (tx > ? OR (tx = ? AND idx > ?))))"; args.push(b, b, tx, tx, i);
        } else throw new Error(`bad before=${before}: use a row's cursor "block:tx:idx" (or a block number)`);
      }
      return db.prepare(`SELECT block, tx, idx, from_addr AS "from", to_addr AS "to", amount, time FROM transfers WHERE ${where} ORDER BY block DESC, tx, idx LIMIT ${lim}`)
        .all(...args).map((r) => ({ ...r, cursor: `${r.block}:${r.tx}:${r.idx}` }));
    },
  };
}
