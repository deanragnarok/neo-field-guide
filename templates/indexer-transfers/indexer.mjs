#!/usr/bin/env node
// Token transfer indexer for Neo N3 (NEP-17) and Neo X (ERC-20): SQLite + a small JSON API.
//   node indexer.mjs --chain n3   --rpc <url> [--ws <url>] --contract 0x… --from <block> [--db transfers.db] [--port 8080]
//   node indexer.mjs --chain neox --rpc <url> [--ws <url>] --contract 0x… --from <block> [...]
//   node indexer.mjs --chain neox --rpc <url> --contract native --watch 0x…,0x… --alert-window … --from <block>
//     native GAS of the watched accounts only (neox-native.mjs); the other forms index every transfer of one token
// Options: --to <block> (stop there; backfill only), --poll <seconds> (default 5; also the fallback when the
// WebSocket drops), --feed <name> (default <chain>:<contract>), --read auto|blocknotifications|applog (N3),
// --chunk <blocks> (Neo X start range, default 2000), --concurrency <n> (N3 blocks fetched in parallel, default 8).
// Outflow alert (accounts you hold keys for): --watch N…,N… and/or --watch-file <file>, --alert-window <blocks>,
// --alert-max-out <token integer units> and/or --alert-max-senders <n>, --alert-file <path> (written on alert,
// and again while more goes out; required with --watch: payouts stay stopped until a person deletes it), --alert-url <webhook, POST JSON, retried>. Payout code asks
// payout-guard.mjs before each send. --host <address> (default 127.0.0.1; the API has no login: private network only).
// --watch-file is read again when it changes (add new accounts to it before you pay from them).
// API: GET /watched?address=…, GET /status, GET /alerts, GET /transfers?address=…&limit=…&before=<cursor of the last row of the previous page>. CORS *.
// Restarts resume from the cursor in the database; --from only applies to a new feed.
import http from "node:http";
import { parseArgs } from "node:util";
import { openDb } from "./db.mjs";
import { rpcClient } from "./rpc.mjs";
import { n3Source, n3HeadSignal, normHash } from "./n3.mjs";
import { neoxSource, neoxHeadSignal } from "./neox.mjs";
import { neoxNativeSource } from "./neox-native.mjs";
import { alertDelivery, outflowWatch, parseWatchList } from "./watch.mjs";
import { readFileSync, statSync } from "node:fs";

const { values: o } = parseArgs({ options: {
  chain: { type: "string" }, rpc: { type: "string" }, ws: { type: "string" }, contract: { type: "string" },
  from: { type: "string" }, to: { type: "string" }, db: { type: "string", default: "transfers.db" },
  port: { type: "string" }, poll: { type: "string", default: "5" }, feed: { type: "string" },
  read: { type: "string", default: "auto" }, chunk: { type: "string", default: "2000" }, quiet: { type: "boolean" },
  concurrency: { type: "string", default: "8" },
  watch: { type: "string" }, "watch-file": { type: "string" }, "alert-window": { type: "string" },
  "alert-max-out": { type: "string" }, "alert-max-senders": { type: "string" },
  "alert-file": { type: "string" }, "alert-url": { type: "string" }, host: { type: "string", default: "127.0.0.1" },
} });
if (!["n3", "neox"].includes(o.chain) || !o.rpc || !o.contract || o.from == null) {
  console.error("usage: node indexer.mjs --chain n3|neox --rpc <url> --contract <hash> --from <block> [--ws <url>] [--to <block>] [--db file] [--port n]");
  process.exit(2);
}
const log = (m) => { if (!o.quiet) console.log(`${new Date().toISOString()} ${m}`); };
const call = rpcClient(o.rpc);
const contract = o.chain === "n3" ? normHash(o.contract) : o.contract.toLowerCase();
const feed = o.feed ?? `${o.chain}:${contract}`;
const native = o.chain === "neox" && contract === "native";
if (native && !(o.watch || o["watch-file"])) { console.error("--contract native needs --watch or --watch-file: it follows the watched accounts' native GAS"); process.exit(2); }
const store = openDb(o.db);
let src = null;      // set below, once the watch list is read
if (store.next(feed) == null) store.commit(feed, Number(o.from) - 1, Number(o.from) - 1, [], null);
const stopAt = o.to != null ? Number(o.to) : Infinity;

// ---------- outflow alert ----------
let watch = null, delivery = null, listError = null, listStamp = null; const alerts = [];
const stampOf = () => { const s = statSync(o["watch-file"]); return `${s.mtimeMs}:${s.size}:${s.ino}`; };
const readWatchList = () => parseWatchList([o.watch ?? "", o["watch-file"] ? readFileSync(o["watch-file"], "utf8") : ""].join("\n"), o.chain);
if (o.watch || o["watch-file"]) {
  if (!o["alert-window"]) { console.error("--watch needs --alert-window <blocks> and --alert-max-out and/or --alert-max-senders"); process.exit(2); }
  if (!o["alert-file"]) { console.error("--watch needs --alert-file <path>: payouts stay stopped until a person deletes it (without it they would resume by themselves)"); process.exit(2); }
  try {
    if (o["watch-file"]) listStamp = stampOf();
    watch = outflowWatch({ watched: readWatchList(), window: Number(o["alert-window"]),
      maxOut: o["alert-max-out"] != null ? BigInt(o["alert-max-out"]) : null,
      maxSenders: o["alert-max-senders"] != null ? Number(o["alert-max-senders"]) : null });
    delivery = alertDelivery({ file: o["alert-file"], url: o["alert-url"], onError: (m) => {
      console.error(`${new Date().toISOString()} ALERT not delivered, will retry: ${m}`); S.errors++; S.lastError = m; } });
  } catch (e) { console.error(`--watch: ${e.message}`); process.exit(2); }
  if (o.chain === "neox" && !native) console.error("note: this feed sees one ERC-20 only. Native GAS leaving an account has no Transfer log: run a second feed with --contract native.");
}
src = o.chain === "n3" ? n3Source({ call, contract, mode: o.read })
  : native ? neoxNativeSource({ call, watched: watch.watched, loadBalances: () => store.balances(feed), concurrency: Number(o.concurrency), log })
  : neoxSource({ call, contract, chunk: Number(o.chunk), log });
const show = (s) => ({ ...s, total: String(s.total) });
function onWatch(transfers, head) {
  for (const { kind, state } of watch?.add(transfers, head) ?? []) {
    const s = show(state), rec = { kind, feed, at: new Date().toISOString(), ...s };
    alerts.push(rec); if (alerts.length > 100) alerts.shift();
    // stderr even with --quiet: an alert must never be silenced by a logging flag
    console.error(`${rec.at} ALERT ${kind}: ${s.transfers} outflow(s) from ${s.senders} watched account(s), total ${s.total}, blocks ${s.fromBlock}–${s.head}`);
    delivery.send(rec);          // not awaited: a slow webhook must not hold up the indexer
  }
}

/** Read --watch-file again when it changed. An unreadable, empty or wrong file keeps the old list and stops payouts. */
function reloadWatchList() {
  if (!o["watch-file"]) return;
  try {
    const stamp = stampOf();
    if (stamp === listStamp && !listError) return;
    const added = watch.setWatched(readWatchList()), top = store.next(feed) - 1;
    listStamp = stamp; listError = null;
    console.error(`${new Date().toISOString()} watch list read again: ${watch.watched.size} account(s), ${added.length} new`);
    const fresh = new Set(added);             // what the new ones already sent in this window (token feeds store every transfer)
    onWatch(store.since(feed, top - Number(o["alert-window"]) + 1).filter((t) => fresh.has(t.from)), top);
  } catch (e) {
    if (listError !== e.message) console.error(`${new Date().toISOString()} ALERT watch list: ${e.message}; payouts stopped until it's fixed`);
    listError = e.message;
  }
}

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
    if (watch) reloadWatchList();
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
          onWatch(b.transfers, num);
        }
      } else {
        await checkContinuity();             // one eth_getBlockByNumber per range: did the stored tip change?
        // With --watch, commit at most one window per step, so a restart can re-check all of the last step.
        const r = await src.range(from, watch ? Math.min(target, from + Number(o["alert-window"]) - 1) : target);
        const added = store.commit(feed, from, r.last, r.transfers, await src.blockHash(r.last), r.balances);
        if (added || r.last - from > 100) log(`neox blocks ${from}–${r.last}: +${added} transfer(s) [chunk ${src.chunk}]`);
        onWatch(r.transfers, r.last);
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
      lag: S.head == null ? null : Math.max(0, S.head - store.next(feed) + 1), transfers: store.count(feed), ...S,
      watch: watch && { accounts: watch.watched.size, firing: watch.firing, stop: watch.firing || delivery.stopped || listError != null, listError,
        undelivered: delivery.undelivered, ...(native && { balancesCheckedAt: src.balancesCheckedAt }), ...show(watch.state(store.next(feed) - 1)) } });
    if (u.pathname === "/watched") {
      const a = u.searchParams.get("address") ?? "";
      return send(200, { watched: !!watch?.watched.has(o.chain === "neox" ? a.toLowerCase() : a) });
    }
    if (u.pathname === "/alerts") return send(200, alerts);
    if (u.pathname === "/transfers") {
      let address = u.searchParams.get("address") ?? undefined;
      if (address && o.chain === "neox") address = address.toLowerCase();
      try { return send(200, store.transfers(feed, { address, limit: u.searchParams.get("limit"), before: u.searchParams.get("before") ?? undefined })); }
      catch (e) { if (/^bad before/.test(e.message)) return send(400, { error: e.message }); throw e; }
    }
    send(404, { error: "GET /status, /watched?address=, /alerts or /transfers?address=&limit=&before=<cursor>" });
  } catch (e) { send(500, { error: e.message }); }
}) : null;
server?.listen(Number(o.port), o.host, () => log(`api on http://${o.host}:${o.port} (/status, /transfers)`));

// ---------- run ----------
let stopSignal = null, timer = null;
function shutdown(code) { stopSignal?.(); clearInterval(timer); server?.close(); store.db.close(); process.exit(code); }
process.on("SIGINT", () => shutdown(0)); process.on("SIGTERM", () => shutdown(0));

log(`feed ${feed}: resuming at block ${store.next(feed)} (${store.count(feed)} transfer(s) stored)`);
await checkContinuity().catch((e) => { log(`error: ${e.message}`); shutdown(3); });
if (watch) {   // after a restart, rebuild the window from what is already stored
  const top = store.next(feed) - 1;
  log(`watching ${watch.watched.size} account(s) for outflows over ${o["alert-window"]} block(s)`);
  // Two windows back: a crash between storing a step (up to one window) and alerting on it is caught here.
  onWatch(store.since(feed, top - 2 * Number(o["alert-window"]) + 1), top);
  setInterval(() => delivery.tick(), 5000);   // retry what couldn't be delivered
}
await catchUp();
if (o.ws) stopSignal = (o.chain === "n3" ? n3HeadSignal : neoxHeadSignal)(o.ws, () => catchUp(), log);
timer = setInterval(catchUp, Number(o.poll) * 1000);   // polling: the only signal without --ws, a safety net with it
