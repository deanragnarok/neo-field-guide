// Outflow alert for accounts you hold keys for (a custodial bot's user accounts, a game server's or payout
// agent's hot wallet). Counts transfers OUT of the watched accounts over the last `window` blocks and fires
// when the total or the number of distinct watched senders crosses a limit. A drain that empties many accounts
// at once trips the senders limit even when each amount is small.
// Pure logic; indexer.mjs feeds it committed (final, HALT-only) transfers and does the side effects.

/** @param {{ watched: Iterable<string>, window: number, maxOut?: bigint|null, maxSenders?: number|null }} cfg */
export function outflowWatch({ watched, window, maxOut = null, maxSenders = null }) {
  if (!(window >= 1)) throw new Error("window must be ≥ 1 block");
  if (maxOut == null && maxSenders == null) throw new Error("set a limit: maxOut and/or maxSenders");
  const set = new Set([...watched]);
  if (set.size === 0) throw new Error("no watched accounts");
  let events = [];             // { block, from, amount } for outflows still inside the window
  let firing = false;
  const state = (head) => {
    const total = events.reduce((s, e) => s + e.amount, 0n);
    const senders = new Set(events.map((e) => e.from)).size;
    const over = (maxOut != null && total > maxOut) || (maxSenders != null && senders > maxSenders);
    return { head, fromBlock: Math.max(0, head - window + 1), total, senders, transfers: events.length, over };
  };
  return {
    watched: set,
    /** Add transfers committed up to block `head` (any order within the call). Returns
     *  { fire: state } when the limit is first crossed, { clear: state } when it drops back, else null. */
    add(transfers, head) {
      for (const t of transfers) if (t.from != null && set.has(t.from)) events.push({ block: t.block, from: t.from, amount: BigInt(t.amount) });
      events = events.filter((e) => e.block > head - window);
      const s = state(head);
      if (s.over && !firing) { firing = true; return { fire: s }; }
      if (!s.over && firing) { firing = false; return { clear: s }; }
      return null;
    },
    state: (head) => state(head),
    get firing() { return firing; },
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
