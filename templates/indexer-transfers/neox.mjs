// Neo X source: ERC-20 Transfer logs of one token, read in block ranges with eth_getLogs.
// - Range: starts at `chunk` blocks, halves when the node refuses (range/result limits differ per provider;
//   the public Neo X RPCs had no cap on 2026-12-03, others cap at 1k–10k), grows back slowly after successes.
// - Finality: dBFT, one-block finality; the nodes report `finalized` = `safe` = latest − 1 (T4, 2026-12-07).
//   The indexer reads up to `finalized`, so it never sees a block that could still change.
// - Log order in a block is logIndex; (tx, logIndex) is unique.
import { RpcError } from "./rpc.mjs";

export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ZERO = "0x0000000000000000000000000000000000000000";
const hex = (n) => "0x" + n.toString(16);

/** A Transfer log → { from, to, amount } (null for mint/burn side). null if it isn't an ERC-20 Transfer (ERC-721 has 4 topics). */
export function decodeTransferLog(log) {
  if (log.topics?.length !== 3 || log.topics[0].toLowerCase() !== TRANSFER_TOPIC) return null;
  const addr = (t) => { const a = "0x" + t.slice(-40).toLowerCase(); return a === ZERO ? null : a; };
  return { from: addr(log.topics[1]), to: addr(log.topics[2]), amount: BigInt(log.data === "0x" ? 0 : log.data) };
}

/** Errors that mean "ask for less" (range or result-size limits), as opposed to a dead node. */
export const isTooMuch = (e) => e instanceof RpcError && /range|limit|too many|exceed|10000|block range|query returned more|response size/i.test(e.message);

export function neoxSource({ call, contract, chunk = 2000, maxChunk = 50000, log = () => {} }) {
  contract = contract.toLowerCase();
  let size = chunk;
  return {
    chain: "neox",
    async head() {
      try { return Number((await call("eth_getBlockByNumber", ["finalized", false])).number); }
      catch { return Number(await call("eth_blockNumber")) - 1; }   // node without the tag: one-block finality anyway
    },
    async blockHash(n) { return (await call("eth_getBlockByNumber", [hex(n), false])).hash; },
    /** Transfers in [from, to] — may cover fewer blocks than asked: returns the last block actually read. */
    async range(from, to) {
      const end = Math.min(to, from + size - 1);
      try {
        const logs = await call("eth_getLogs", [{ address: contract, topics: [TRANSFER_TOPIC], fromBlock: hex(from), toBlock: hex(end) }]);
        if (size < maxChunk) size = Math.min(maxChunk, Math.ceil(size * 1.25));
        const times = new Map(), out = [];
        for (const l of logs) {
          if (l.removed) continue;
          const t = decodeTransferLog(l);
          if (!t) continue;
          const block = Number(l.blockNumber);
          if (l.blockTimestamp) times.set(block, Number(l.blockTimestamp));
          out.push({ block, tx: l.transactionHash, idx: Number(l.logIndex), time: times.get(block) ?? null, ...t });
        }
        return { last: end, transfers: out };
      } catch (e) {
        if (!isTooMuch(e) || size === 1) throw e;
        size = Math.max(1, Math.floor(size / 2));
        log(`neox: node refused ${end - from + 1} blocks (${e.message.slice(0, 80)}), chunk → ${size}`);
        return this.range(from, to);
      }
    },
    get chunk() { return size; },
  };
}

/** New-head signal from an Ethereum-style WebSocket (eth_subscribe newHeads). Only a signal, as on N3. */
export function neoxHeadSignal(wsUrl, onBlock, log = () => {}) {
  let ws, closed = false, retry = 1000;
  const open = () => {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => { retry = 1000; ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["newHeads"] })); log(`ws: subscribed newHeads on ${wsUrl}`); };
    ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.method === "eth_subscription") onBlock(Number(j.params.result.number)); };
    ws.onclose = () => { if (!closed) { log(`ws: closed, reconnecting in ${retry} ms`); setTimeout(open, retry); retry = Math.min(retry * 2, 30000); onBlock(null); } };
    ws.onerror = () => {};
  };
  open();
  return () => { closed = true; ws?.close(); };
}
