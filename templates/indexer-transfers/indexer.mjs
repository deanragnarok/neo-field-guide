#!/usr/bin/env node
// Token transfer indexer for Neo N3 (NEP-17) and Neo X (ERC-20): SQLite + a small JSON API.
//   node indexer.mjs --chain n3   --rpc <url> [--ws <url>] --contract 0x… --from <block> [--db transfers.db] [--port 8080]
//   node indexer.mjs --chain neox --rpc <url> [--ws <url>] --contract 0x… --from <block> [...]
// Options: --to <block> (stop there; backfill only), --poll <seconds> (default 5; also the fallback when the
// WebSocket drops), --feed <name> (default <chain>:<contract>), --read auto|blocknotifications|applog (N3),
// --chunk <blocks> (Neo X start range, default 2000), --concurrency <n> (N3 blocks fetched in parallel, default 8).
// API: GET /status, GET /transfers?address=…&limit=…&before=<cursor of the last row of the previous page>. CORS *.
// Restarts resume from the cursor in the database; --from only applies to a new feed.
import http from "node:http";
import { parseArgs } from "node:util";
import { openDb } from "./db.mjs";
import { rpcClient } from "./rpc.mjs";
import { n3Source, n3HeadSignal, normHash } from "./n3.mjs";
import { neoxSource, neoxHeadSignal } from "./neox.mjs";

const { values: o } = parseArgs({ options: {
  chain: { type: "string" }, rpc: { type: "string" }, ws: { type: "string" }, contract: { type: "string" },
  from: { type: "string" }, to: { type: "string" }, db: { type: "string", default: "transfers.db" },
  port: { type: "string" }, poll: { type: "string", default: "5" }, feed: { type: "string" },
  read: { type: "string", default: "auto" }, chunk: { type: "string", default: "2000" }, quiet: { type: "boolean" },
  concurrency: { type: "string", default: "8" },
} });
if (!["n3", "neox"].includes(o.chain) || !o.rpc || !o.contract || o.from == null) {
  console.error("usage: node indexer.mjs --chain n3|neox --rpc <url> --contract <hash> --from <block> [--ws <url>] [--to <block>] [--db file] [--port n]");
  process.exit(2);
}
const log = (m) => { if (!o.quiet) console.log(`${new Date().toISOString()} ${m}`); };
const call = rpcClient(o.rpc);
const contract = o.chain === "n3" ? normHash(o.contract) : o.contract.toLowerCase();
const feed = o.feed ?? `${o.chain}:${contract}`;
const src = o.chain === "n3" ? n3Source({ call, contract, mode: o.read }) : neoxSource({ call, contract, chunk: Number(o.chunk), log });
const store = openDb(o.db);
if (store.next(feed) == null) store.commit(feed, Number(o.from) - 1, Number(o.from) - 1, [], null);
const stopAt = o.to != null ? Number(o.to) : Infinity;
const S = { head: null, lastCommit: null, started: new Date().toISOString(), errors: 0, lastError: null };

/** Before continuing, check the chain still has the block we stored last (a different hash = a fork or the wrong
 *  network: stop rather than mix data). With dBFT this should never fire. */
async function checkContinuity() {
  const next = store.next(feed), prev = next - 1, saved = store.blockHash(feed, prev);
  if (!saved) return;
  const now = (await src.blockHash(prev)).toLowerCase();
  if (now !== saved.toLowerCase()) throw new Error(`block ${prev} hash changed (${saved} → ${now}): wrong network or a fork; not continuing`);
}

let running = false, wake = null;
async function catchUp() {
  if (running) return; running = true;
  try {
    S.head = await src.head();
    const target = Math.min(S.head, stopAt);
    while (store.next(feed) <= target) {
      const from = store.next(feed);
      if (o.chain === "n3") {
        // Fetch a window of blocks in parallel (RPC latency dominates), commit them one by one in order.
        const n = Math.min(Number(o.concurrency), target - from + 1);
        const blocks = await Promise.all(Array.from({ length: n }, (_, i) => src.block(from + i)));
        for (const [i, b] of blocks.entries()) {
          const num = from + i, prevSaved = store.blockHash(feed, num - 1);
          if (prevSaved && prevSaved !== b.parent) throw new Error(`block ${num} parent ${b.parent} ≠ stored ${prevSaved}`);
          const added = store.commit(feed, num, num, b.transfers, b.hash);
          if (added) log(`n3 block ${num}: +${added} transfer(s) [${src.readPath}]`);
        }
      } else {
        await checkContinuity();             // one eth_getBlockByNumber per range: did the stored tip change?
        const r = await src.range(from, target);
        const added = store.commit(feed, from, r.last, r.transfers, await src.blockHash(r.last));
        if (added || r.last - from > 100) log(`neox blocks ${from}–${r.last}: +${added} transfer(s) [chunk ${src.chunk}]`);
      }
      S.lastCommit = new Date().toISOString();
    }
    if (store.next(feed) > stopAt) { log(`reached --to ${stopAt}, ${store.count(feed)} transfer(s) stored`); shutdown(0); }
  } catch (e) {
    S.errors++; S.lastError = `${new Date().toISOString()} ${e.message}`; log(`error: ${e.message}`);
    if (/hash changed|parent/.test(e.message)) shutdown(3);
  } finally { running = false; }
}

// ---------- HTTP API ----------
const server = o.port ? http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const send = (code, body) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" }); res.end(JSON.stringify(body)); };
  try {
    if (u.pathname === "/status") return send(200, { feed, chain: o.chain, contract, next: store.next(feed), head: S.head,
      lag: S.head == null ? null : Math.max(0, S.head - store.next(feed) + 1), transfers: store.count(feed), ...S });
    if (u.pathname === "/transfers") {
      let address = u.searchParams.get("address") ?? undefined;
      if (address && o.chain === "neox") address = address.toLowerCase();
      try { return send(200, store.transfers(feed, { address, limit: u.searchParams.get("limit"), before: u.searchParams.get("before") ?? undefined })); }
      catch (e) { if (/^bad before/.test(e.message)) return send(400, { error: e.message }); throw e; }
    }
    send(404, { error: "GET /status or /transfers?address=&limit=&before=<cursor>" });
  } catch (e) { send(500, { error: e.message }); }
}) : null;
server?.listen(Number(o.port), "127.0.0.1", () => log(`api on http://127.0.0.1:${o.port} (/status, /transfers)`));

// ---------- run ----------
let stopSignal = null, timer = null;
function shutdown(code) { stopSignal?.(); clearInterval(timer); server?.close(); store.db.close(); process.exit(code); }
process.on("SIGINT", () => shutdown(0)); process.on("SIGTERM", () => shutdown(0));

log(`feed ${feed}: resuming at block ${store.next(feed)} (${store.count(feed)} transfer(s) stored)`);
await checkContinuity().catch((e) => { log(`error: ${e.message}`); shutdown(3); });
await catchUp();
if (o.ws) stopSignal = (o.chain === "n3" ? n3HeadSignal : neoxHeadSignal)(o.ws, () => catchUp(), log);
timer = setInterval(catchUp, Number(o.poll) * 1000);   // polling: the only signal without --ws, a safety net with it
