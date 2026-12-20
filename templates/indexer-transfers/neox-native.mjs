// Neo X source for NATIVE GAS of the watched accounts (indexer.mjs --chain neox --contract native --watch …).
// A native transfer has no Transfer log, so this reads two things and cross-checks them:
// 1. Every block with its transactions. A watched account's own tx = value out (if it succeeded) + fee (always);
//    a successful plain tx to a watched account = value in.
// 2. eth_getBalance of every watched account at the end of each range read, against the balance step 1 predicts.
//    Lower than predicted = GAS left another way (a watched contract paying out, an EIP-7702 delegated account
//    called by someone else): stored as a row with tx "<block hash>:balance:<address>", to = null.
// GAS that reaches an account inside another call (a contract paying it) isn't a row; the prediction catches up
// at the next check. Within one range it can hide the same amount of step-2 outflow, never a step-1 one.
import { RpcError } from "./rpc.mjs";
const hex = (n) => "0x" + n.toString(16);
const low = (a) => a?.toLowerCase() ?? null;

/** The node has dropped the state of that block (a full node keeps about 128). "header not found" is NOT this. */
export const isStateGone = (e) => e instanceof RpcError && /missing trie node|historical state|state.*(not available|unavailable|pruned)|archive/i.test(e.message);

async function pool(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

/** @param {{ call: Function, watched: Iterable<string>, loadBalances: () => Map<string, bigint>, concurrency?: number, step?: number }} cfg */
export function neoxNativeSource({ call, watched, loadBalances, concurrency = 8, step = 32, log = () => {} }) {
  const set = watched instanceof Set ? watched : new Set(watched);      // the caller may change it between ranges
  let head = null, checkedAt = null;
  return {
    chain: "neox",
    async head() {
      try { head = Number((await call("eth_getBlockByNumber", ["finalized", false])).number); }
      catch { head = Number(await call("eth_blockNumber")) - 1; }
      return head;
    },
    async blockHash(n) { return (await call("eth_getBlockByNumber", [hex(n), false])).hash; },
    /** Rows in [from, to] (may stop earlier: returns the last block read) and the balances to store with them. */
    async range(from, to) {
      const end = Math.min(to, from + step - 1), rows = [], accounts = [...set];
      const blocks = await pool(Array.from({ length: end - from + 1 }, (_, i) => from + i), concurrency, (n) => call("eth_getBlockByNumber", [hex(n), true]));
      const mine = [];
      for (const [i, b] of blocks.entries()) {
        if (!b || Number(b.number) !== from + i) throw new Error(`block ${from + i} not served yet`);
        if (i && b.parentHash !== blocks[i - 1].hash) throw new Error(`block ${from + i} parent ${b.parentHash} ≠ ${blocks[i - 1].hash}`);
        for (const t of b.transactions) if (set.has(low(t.from)) || set.has(low(t.to))) mine.push({ t, block: from + i, time: Number(b.timestamp) });
      }
      const receipts = await pool(mine, concurrency, ({ t }) => call("eth_getTransactionReceipt", [t.hash]));
      const expected = loadBalances();                 // what each account should hold; none for a new account
      for (const a of [...expected.keys()]) if (!set.has(a)) expected.delete(a);   // no longer watched
      const move = (a, d) => { if (expected.has(a)) expected.set(a, expected.get(a) + d); };
      for (const [i, { t, block, time }] of mine.entries()) {
        const r = receipts[i]; if (!r) throw new Error(`no receipt for ${t.hash}`);
        const src = low(t.from), dst = low(t.to ?? r.contractAddress), value = BigInt(t.value);
        if (Number(r.status) === 1 && value > 0n) {
          rows.push({ block, tx: t.hash, idx: 0, time, from: src, to: dst, amount: value });
          move(src, -value); move(dst, value);
        }
        if (set.has(src)) {                            // the fee is charged on a failed tx too
          const fee = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice);
          rows.push({ block, tx: t.hash, idx: 1, time, from: src, to: null, amount: fee }); move(src, -fee);
        }
      }
      const last = blocks.at(-1);
      try {
        const now = await pool(accounts, concurrency, async (a) => BigInt(await call("eth_getBalance", [a, hex(end)])));
        for (const [i, a] of accounts.entries()) {
          const gone = expected.has(a) ? expected.get(a) - now[i] : 0n;
          if (gone > 0n) rows.push({ block: end, tx: `${last.hash}:balance:${a}`, idx: 0, time: Number(last.timestamp), from: a, to: null, amount: gone });
          expected.set(a, now[i]);
        }
        checkedAt = end;
      } catch (e) {
        // Old blocks while catching up: carry the prediction on and compare at a block the node still has.
        // Near the head the state must be there: fail, so the indexer stands still and the payout guard stops payouts.
        if (!isStateGone(e) || head == null || head - end < 100) throw e;
        log(`neox native: no balances at block ${end} (${e.message.slice(0, 60)}), comparing later`);
      }
      return { last: end, transfers: rows, balances: expected };
    },
    get chunk() { return step; },
    /** Last block whose balances were compared (null: none since this start). */
    get balancesCheckedAt() { return checkedAt; },
  };
}
