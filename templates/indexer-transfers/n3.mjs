// N3 source: NEP-17 Transfer events of one token, block by block.
// Two ways to read a block, same result (checked against each other on TestNet):
//   - NeoGo nodes: getblocknotifications(blockHash, {contract, name}) — one call per block, HALT executions only.
//   - Any node (C# neo-cli has no getblocknotifications): getapplicationlog(blockHash) for OnPersist/PostPersist
//     plus getapplicationlog(tx) for each tx; keep HALT executions only (a FAULTed tx's log still lists the
//     notifications it raised before failing, and none of them happened).
// N3 has one-block finality (dBFT): a block is final once it exists, so the indexer goes up to height − 1.
import { createHash } from "node:crypto";
import { RpcError } from "./rpc.mjs";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const sha = (b) => createHash("sha256").update(b).digest();
/** 20 script-hash bytes as stored in notifications (little-endian) → N… address. */
export function scriptHashBytesToAddress(bytes) {
  const payload = Buffer.concat([Buffer.from([0x35]), Buffer.from(bytes)]);
  const full = Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]);
  let n = BigInt("0x" + full.toString("hex")), s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of full) { if (b === 0) s = "1" + s; else break; }
  return s;
}
/** Contract hash "0x…" (big-endian, as shown) → "0x…" lower-case; accepts no 0x. */
export const normHash = (h) => "0x" + String(h).toLowerCase().replace(/^0x/, "");

/** NEP-17 Transfer state [from, to, amount] → { from, to, amount } (null = mint/burn). Returns null if malformed. */
export function decodeTransfer(state) {
  const v = state?.value;
  if (state?.type !== "Array" || !Array.isArray(v) || v.length !== 3) return null;
  const addr = (x) => {
    if (x.type === "Any" || x.value == null) return null;
    if (x.type !== "ByteString" && x.type !== "Buffer") return undefined;
    const b = Buffer.from(x.value, "base64");
    return b.length === 20 ? scriptHashBytesToAddress(b) : undefined;
  };
  const from = addr(v[0]), to = addr(v[1]);
  if (from === undefined || to === undefined || v[2].type !== "Integer") return null;
  return { from, to, amount: BigInt(v[2].value) };
}

/**
 * Transfers from a list of notifications that share one container (a tx, or a block trigger).
 * idx = position among this token's Transfer notifications in that container, so both read paths
 * give the same (tx, idx) keys.
 */
function collect(out, notifications, contract, block, tx, time) {
  let idx = 0;
  for (const n of notifications) {
    if (normHash(n.contract) !== contract || n.eventname !== "Transfer") continue;
    const t = decodeTransfer(n.state);
    if (t) out.push({ block, tx, idx, time, ...t });
    idx++;
  }
}

/** Hardfork heights per network (neo-cli v3.11.3 configs). Add the next fork here when it gets a height. */
const FORKS = { 860833102: ["Huyao", 15990000], 894710606: ["Huyao", 21560000] };

/** Blocks the state validators' signature may trail the node's own state (normally 1 or 2) before the feed stops. */
const MAX_UNCONFIRMED = 20;

export function n3Source({ call, contract, mode = "auto" }) {
  contract = normHash(contract);
  let useBlockNotifications = mode === "blocknotifications" ? true : mode === "applog" ? false : null;
  return {
    chain: "n3",
    /** Highest final block; on MainNet/TestNet past the fork, the highest one with a confirmed state. */
    async head() {
      const h = (await call("getblockcount")) - 1, v = await call("getversion"), [name, at] = FORKS[v.protocol.network] ?? [];
      // A node not upgraded for a fork keeps following with the right hashes and wrong results (G207): stand still.
      if (name && h >= at && !(v.protocol.hardforks ?? []).some((x) => x.name.replace(/^HF_/, "") === name))
        throw new Error(`this node (${v.useragent}) isn't upgraded for ${name} (block ${at}): its results can't be trusted`);
      if (!name || h < at) return h;
      // Past the fork builds can still compute differently from one block to the next (G209), so read only blocks whose
      // state the state validators confirmed on this node: it stores their signed root only when it equals its own.
      let r;
      try { r = await call("getstateheight"); }
      catch (e) { throw new Error(`this node (${v.useragent}) can't show that its state is confirmed (getstateheight: ${e.message}): use one with StateService`); }
      const ok = r?.validatedrootindex, own = r?.localrootindex;
      if (!Number.isInteger(ok) || !Number.isInteger(own) || ok < at || own - ok > MAX_UNCONFIRMED)
        throw new Error(`this node's (${v.useragent}) state isn't confirmed by the state validators past block ${ok ?? "?"} (own state at ${own ?? "?"}): its results can't be trusted`);
      return Math.min(h, ok);
    },
    async blockHash(n) { return normHash(await call("getblockhash", [n])); },
    /** Transfers in block n, plus the block's hash and its parent's (for the continuity check). */
    async block(n) {
      const b = await call("getblock", [n, true]);
      const time = Math.floor(b.time / 1000), out = [];
      if (useBlockNotifications !== false) {
        try {
          const r = await call("getblocknotifications", [b.hash, { contract: contract.slice(2), name: "Transfer" }]);
          useBlockNotifications = true;
          // NeoGo groups by trigger; OnPersist and PostPersist both have the block hash as container.
          for (const [group, list] of [["onpersist", r.onpersist], ["application", r.application], ["postpersist", r.postpersist]]) {
            const byContainer = new Map();
            for (const x of list ?? []) {
              const key = group === "application" ? normHash(x.container) : `${normHash(x.container)}:${group}`;
              if (!byContainer.has(key)) byContainer.set(key, []);
              byContainer.get(key).push({ contract: x.contract, eventname: x.eventname ?? x.name, state: x.state });
            }
            for (const [key, ns] of byContainer) collect(out, ns, contract, n, key, time);
          }
          return { hash: normHash(b.hash), parent: normHash(b.previousblockhash ?? "0x"), transfers: sortByTx(out, b) };
        } catch (e) {
          // Method not found: a C# node (or, behind a load balancer / after failover, a different node than before).
          // Fall back to app logs, which every node serves, unless --read blocknotifications was forced.
          if (mode === "blocknotifications" || !(e instanceof RpcError) || e.code !== -32601) throw e;
          useBlockNotifications = false;
        }
      }
      const blog = await call("getapplicationlog", [b.hash]);
      for (const ex of blog.executions ?? []) {
        if (ex.vmstate !== "HALT") continue;
        collect(out, ex.notifications ?? [], contract, n, `${normHash(b.hash)}:${ex.trigger.toLowerCase()}`, time);
      }
      for (const tx of b.tx ?? []) {
        const log = await call("getapplicationlog", [tx.hash]);
        for (const ex of log.executions ?? []) if (ex.vmstate === "HALT") collect(out, ex.notifications ?? [], contract, n, normHash(tx.hash), time);
      }
      return { hash: normHash(b.hash), parent: normHash(b.previousblockhash ?? "0x"), transfers: sortByTx(out, b) };
    },
    get readPath() { return useBlockNotifications === null ? "auto" : useBlockNotifications ? "getblocknotifications" : "getapplicationlog"; },
  };
}

// OnPersist, then txs in block order, then PostPersist (the order they ran in).
function sortByTx(list, b) {
  const order = new Map((b.tx ?? []).map((t, i) => [normHash(t.hash), i + 1]));
  const rank = (k) => (k.endsWith(":onpersist") ? 0 : k.endsWith(":postpersist") ? 1e9 : order.get(k) ?? 5e8);
  return list.sort((a, c) => rank(a.tx) - rank(c.tx) || a.idx - c.idx);
}

/**
 * New-block signal from a NeoGo node's WebSocket (/ws, `block_added`). Only a signal: the indexer still
 * reads blocks by index, so a missed message (or `event_missed`) costs nothing but latency.
 * Public COZ endpoints refuse the WebSocket upgrade (2026-12-07), C# nodes have no /ws: use your own NeoGo node.
 */
export function n3HeadSignal(wsUrl, onBlock, log = () => {}) {
  let ws, closed = false, retry = 1000;
  const open = () => {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => { retry = 1000; ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "subscribe", params: ["block_added"] })); log(`ws: subscribed block_added on ${wsUrl}`); };
    ws.onmessage = (m) => {
      const j = JSON.parse(m.data);
      if (j.method === "block_added") onBlock(j.params[0].index);
      else if (j.method === "event_missed") { log("ws: event_missed, catching up by polling"); onBlock(null); }
    };
    ws.onclose = () => { if (!closed) { log(`ws: closed, reconnecting in ${retry} ms`); setTimeout(open, retry); retry = Math.min(retry * 2, 30000); onBlock(null); } };
    ws.onerror = () => {};
  };
  open();
  return () => { closed = true; ws?.close(); };
}
