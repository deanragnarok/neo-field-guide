// Outflow alert for accounts you hold keys for (a custodial bot's user accounts, a game server's or payout
// agent's hot wallet). Counts transfers OUT of the watched accounts over the last `window` blocks and fires
// when the total or the number of distinct watched senders crosses a limit. A drain that empties many accounts
// at once trips the senders limit even when each amount is small.
// outflowWatch is pure logic; alertDelivery writes the stop file and calls the webhook; indexer.mjs wires them.
import { accessSync, constants, existsSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

/** @param {{ watched: Iterable<string>, window: number, maxOut?: bigint|null, maxSenders?: number|null }} cfg */
export function outflowWatch({ watched, window, maxOut = null, maxSenders = null }) {
  if (!Number.isInteger(window) || window < 1) throw new Error("window must be a whole number of blocks ≥ 1");
  if (maxOut == null && maxSenders == null) throw new Error("set a limit: maxOut and/or maxSenders");
  if (maxSenders != null && !(Number.isInteger(maxSenders) && maxSenders >= 0)) throw new Error("maxSenders must be a whole number");
  const set = new Set([...watched]);
  if (set.size === 0) throw new Error("no watched accounts");
  let events = [];             // { block, from, amount } for outflows still inside the window, oldest first
  let firing = false;
  const state = (head) => {
    const total = events.reduce((s, e) => s + e.amount, 0n);
    const senders = new Set(events.map((e) => e.from)).size;
    const over = (maxOut != null && total > maxOut) || (maxSenders != null && senders > maxSenders);
    return { head, fromBlock: Math.max(0, head - window + 1), total, senders, transfers: events.length, over };
  };
  return {
    watched: set,
    /** Add transfers committed up to block `head`. The window is judged at every block with an outflow, not only at
     *  `head`, so a drain early in a long catch-up range is seen. Returns a list of { kind, state }: "fire" (limit
     *  crossed), "repeat" (still over, and more went out: one per call, the latest), "clear" (back under). */
    add(transfers, head) {
      const byBlock = new Map();
      // Amount 0 is ignored: on many ERC-20s anyone can emit a zero Transfer "from" your account.
      for (const t of transfers) if (t.from != null && set.has(t.from) && BigInt(t.amount) > 0n) {
        if (!byBlock.has(t.block)) byBlock.set(t.block, []);
        byBlock.get(t.block).push({ block: t.block, from: t.from, amount: BigInt(t.amount) });
      }
      const out = []; let repeat = null;
      const judge = (at, fresh) => {
        events = events.filter((e) => e.block > at - window);
        const s = state(at);
        if (s.over && !firing) { firing = true; out.push({ kind: "fire", state: s }); }
        else if (s.over && fresh) repeat = { kind: "repeat", state: s };
        else if (!s.over && firing) { firing = false; out.push({ kind: "clear", state: s }); }
      };
      for (const b of [...byBlock.keys()].sort((x, y) => x - y)) { events.push(...byBlock.get(b)); judge(b, true); }
      judge(head, false);
      if (repeat) out.push(repeat);
      return out;
    },
    /** Replace the watched accounts (the list changed while running). Returns the addresses that are new. */
    setWatched(list) {
      const next = new Set(list); if (next.size === 0) throw new Error("no watched accounts");
      const added = [...next].filter((a) => !set.has(a));
      set.clear(); for (const a of next) set.add(a);
      return added;
    },
    state,
    get firing() { return firing; },
  };
}

/** Delivers alerts to a stop file and a webhook. The two are independent, and each is retried (call `tick()`
 *  regularly) until it succeeds. Throws at start-up if the file can't be written. */
export function alertDelivery({ file = null, url = null, onError = () => {}, timeoutMs = 10_000 }) {
  const write = (text) => { writeFileSync(`${file}.tmp`, text); renameSync(`${file}.tmp`, file); };
  if (file) {
    writeFileSync(`${file}.tmp`, ""); unlinkSync(`${file}.tmp`);     // folder missing or read-only: fail now
    if (existsSync(file)) accessSync(file, constants.W_OK);
  }
  let filePending = null, sending = false; const queue = [];
  function flushFile() {
    if (!filePending) return;
    try { write(JSON.stringify(filePending) + "\n"); filePending = null; } catch (e) { onError(`alert file: ${e.message}`); }
  }
  async function flushUrl() {
    if (sending) return; sending = true;
    try {
      while (queue.length) {
        const rec = queue[0];
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(rec), signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        queue.splice(queue.indexOf(rec), 1);
      }
    } catch (e) { onError(`alert webhook: ${e.message}`); } finally { sending = false; }
  }
  return {
    send(rec) {
      if (file && rec.kind !== "clear") { filePending = rec; flushFile(); }   // only a person removes the file
      if (url) {
        // waiting repeats collapse into the newest; index 0 may be in flight, so it stays
        const i = queue.findIndex((q, n) => n > 0 && q.kind === "repeat");
        if (rec.kind === "repeat" && i > 0) queue.splice(i, 1);
        queue.push(rec); return flushUrl();
      }
    },
    tick() { flushFile(); return flushUrl(); },
    /** True while the stop file exists or still has to be written. */
    get stopped() { return filePending != null || (file != null && existsSync(file)); },
    get undelivered() { return queue.length + (filePending ? 1 : 0); },
  };
}

/** Addresses from "--watch N…,N…" and/or the text of a --watch-file (one per line, '#' comments).
 *  Neo X addresses are lower-cased (the indexer stores them that way). */
export function parseWatchList(text, chain) {
  const list = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, "")).join(",")
    .split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  for (const a of list) {
    if (chain === "n3" && !/^N[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) throw new Error(`not an N3 address: ${a}`);
    if (chain === "neox" && !/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`not a Neo X address: ${a}`);
  }
  return chain === "neox" ? list.map((a) => a.toLowerCase()) : list;
}
