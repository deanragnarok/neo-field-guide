// node --test test/   (Node ≥ 22.13, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTransfer, scriptHashBytesToAddress, normHash } from "../n3.mjs";
import { decodeTransferLog, neoxSource, TRANSFER_TOPIC } from "../neox.mjs";
import { RpcError } from "../rpc.mjs";
import { openDb } from "../db.mjs";
import { neoxNativeSource } from "../neox-native.mjs";
import { alertDelivery, outflowWatch, parseWatchList } from "../watch.mjs";
import { payoutsBlocked } from "../payout-guard.mjs";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const b64 = (hex) => Buffer.from(hex, "hex").toString("base64");

test("N3: script hash bytes (LE, as in notifications) → address", () => {
  // NeoGo privnet single-node account Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn
  assert.equal(scriptHashBytesToAddress(Buffer.from("ee9ea22c27e34bd0148fc4108e08f74e8f5048b2", "hex")), "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn");
  assert.equal(normHash("D2A4CFF31913016155E38E474A2C06D08BE276CF"), "0xd2a4cff31913016155e38e474a2c06d08be276cf");
});

test("N3: Transfer decoding: mint (from Any), burn, malformed", () => {
  const to = { type: "ByteString", value: b64("ee9ea22c27e34bd0148fc4108e08f74e8f5048b2") };
  assert.deepEqual(decodeTransfer({ type: "Array", value: [{ type: "Any" }, to, { type: "Integer", value: "5" }] }),
    { from: null, to: "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn", amount: 5n });
  assert.equal(decodeTransfer({ type: "Array", value: [to, { type: "Any" }, { type: "Integer", value: "1" }] }).to, null);
  assert.equal(decodeTransfer({ type: "Array", value: [to, to] }), null);                          // 2 args
  assert.equal(decodeTransfer({ type: "Array", value: [{ type: "ByteString", value: b64("01") }, to, { type: "Integer", value: "1" }] }), null); // 1-byte "address"
});

test("Neo X: Transfer log decoding; ERC-721 Transfer (4 topics) ignored", () => {
  const pad = (a) => "0x" + "0".repeat(24) + a.slice(2);
  const a = "0x8aaaee92a4add4d7ba1acdf4df44260bcde90aed";
  assert.deepEqual(decodeTransferLog({ topics: [TRANSFER_TOPIC, pad("0x" + "0".repeat(40)), pad(a)], data: "0x" + (10n ** 18n).toString(16).padStart(64, "0") }),
    { from: null, to: a, amount: 10n ** 18n });
  assert.equal(decodeTransferLog({ topics: [TRANSFER_TOPIC, pad(a), pad(a), "0x01"], data: "0x" }), null);
});

test("Neo X: range halves when the node refuses, then grows back", async () => {
  const asked = [];
  const call = async (method, [f]) => {
    const n = Number(f.toBlock) - Number(f.fromBlock) + 1; asked.push(n);
    if (n > 100) throw new RpcError(method, { code: -32005, message: "query exceeds max block range 100" });
    return [];
  };
  const src = neoxSource({ call, contract: "0xabc", chunk: 1000 });
  let from = 1; while (from <= 1000) from = (await src.range(from, 1000)).last + 1;
  assert.deepEqual(asked.slice(0, 5), [1000, 500, 250, 125, 62]);
  assert.ok(Math.max(...asked.slice(5).filter((n) => n <= 100)) > 62, "grew back after successes");
  await assert.rejects(neoxSource({ call: async () => { throw new RpcError("eth_getLogs", { code: -32000, message: "internal" }); }, contract: "0x1" }).range(1, 10), /internal/);
});

test("DB: block + cursor in one transaction; re-inserting is a no-op", () => {
  const s = openDb(":memory:");
  const t = { block: 7, tx: "0xaa", idx: 0, from: null, to: "Nx", amount: 3n, time: 1 };
  assert.equal(s.commit("f", 7, 7, [t], "0xh7"), 1);
  assert.equal(s.commit("f", 7, 7, [t], "0xh7"), 0);
  assert.equal(s.next("f"), 8); assert.equal(s.blockHash("f", 7), "0xh7");
  assert.throws(() => s.commit("f", 8, 8, [{ ...t, tx: null }], "0xh8"));   // NOT NULL → rolled back
  assert.equal(s.next("f"), 8);
  assert.deepEqual(s.transfers("f", { address: "Nx" }).map((r) => r.amount), ["3"]);
});

test("DB: paging never loses rows when a page ends inside a block", () => {
  // 5 transfers in block 9 (two txs), 2 in block 8; page size 3 ends inside block 9 twice.
  const s = openDb(":memory:");
  const rows = [[9, "0xb", 0], [9, "0xb", 1], [9, "0xa", 0], [9, "0xa", 1], [9, "0xh9:postpersist", 0], [8, "0xc", 0], [8, "0xh8:onpersist", 0]]
    .map(([block, tx, idx]) => ({ block, tx, idx, from: "Na", to: "Nb", amount: 1n, time: block }));
  s.commit("f", 8, 9, rows, "0xh9");
  const seen = []; let before;
  for (let page = 0; page < 10; page++) {
    const got = s.transfers("f", { address: "Na", limit: 3, before });
    if (!got.length) break;
    seen.push(...got.map((r) => `${r.block}:${r.tx}:${r.idx}`));
    before = got.at(-1).cursor;                         // the last row's cursor is the next page's `before`
  }
  assert.equal(seen.length, 7, `got ${seen.join(" ")}`);
  assert.equal(new Set(seen).size, 7, "no duplicates");
  assert.deepEqual(seen.slice(0, 5).map((k) => +k.split(":")[0]), [9, 9, 9, 9, 9]);
  // a plain block number still works and means "blocks below it"
  assert.deepEqual(s.transfers("f", { before: 9 }).map((r) => r.block), [8, 8]);
  assert.equal(s.transfers("f", { before: "9:0xh9:postpersist:0" }).length, 2);   // tx containing ":"
  assert.throws(() => s.transfers("f", { before: "9:0xa" }), /before/);
  assert.throws(() => s.transfers("f", { before: "x:0xa:1" }), /before/);
});

test("N3: read path falls back to app logs when the node changes (failover NeoGo → C#)", async () => {
  const { n3Source } = await import("../n3.mjs");
  let neogo = true; const asked = [];
  const call = async (method, params) => {
    asked.push(method);
    if (method === "getblock") return { hash: "0x" + "11".repeat(32), previousblockhash: "0x" + "00".repeat(32), time: 1000, tx: [] };
    if (method === "getblocknotifications") {
      if (!neogo) throw new RpcError(method, { code: -32601, message: "Method not found" });
      return { onpersist: [], application: [], postpersist: [] };
    }
    if (method === "getapplicationlog") return { executions: [] };
    throw new Error(method);
  };
  const src = n3Source({ call, contract: "0xd2a4cff31913016155e38e474a2c06d08be276cf" });
  await src.block(1); assert.equal(src.readPath, "getblocknotifications");
  neogo = false;                                   // the RPC URL now reaches a C# node
  await src.block(2); assert.equal(src.readPath, "getapplicationlog");
  assert.ok(asked.includes("getapplicationlog"));
  const forced = n3Source({ call, contract: "0xd2a4cff31913016155e38e474a2c06d08be276cf", mode: "blocknotifications" });
  await assert.rejects(forced.block(3), /Method not found/);   // forced: report, don't switch
});

test("Outflow watch: total, senders, repeat while over, clear, every block of a range judged", () => {
  const out = (block, from, amount) => ({ block, from, to: "Nz", amount });
  const kinds = (r) => r.map((e) => e.kind);
  const w = outflowWatch({ watched: ["Na", "Nb", "Nc"], window: 10, maxOut: 100n, maxSenders: 2 });
  assert.deepEqual(w.add([out(1, "Na", 60n), out(1, "Nx", 1000n), out(1, null, 1000n)], 1), []);   // not watched / mint
  const [f] = w.add([out(5, "Na", 41n)], 5);                       // 101 > 100
  assert.equal(f.kind, "fire"); assert.equal(f.state.total, 101n); assert.equal(f.state.senders, 1);
  assert.deepEqual(w.add([], 6), [], "quiet when nothing new goes out");
  assert.deepEqual(kinds(w.add([out(7, "Na", 1n)], 7)), ["repeat"], "more out while over: says so again");
  const [c] = w.add([], 11);
  assert.equal(c.kind, "clear"); assert.equal(c.state.total, 42n, "block 1 left the window");
  const g = outflowWatch({ watched: ["Na", "Nb", "Nc"], window: 10, maxSenders: 2 });
  assert.deepEqual(g.add([out(3, "Na", 1n), out(3, "Nb", 1n), out(3, "Nc", 0n)], 3), [], "amount 0 doesn't count as a sender");
  assert.equal(g.add([out(4, "Nc", 1n)], 4)[0].state.senders, 3, "three small drains = alert");
  // a long catch-up range with the drain at its start
  const r = outflowWatch({ watched: ["Na"], window: 10, maxOut: 100n });
  assert.deepEqual(kinds(r.add([out(100, "Na", 60n), out(101, "Na", 60n)], 2000)), ["fire", "clear"]);
  const l = outflowWatch({ watched: ["Na"], window: 10, maxOut: 5n });
  assert.deepEqual(l.add([out(1, "Nnew", 9n)], 1), []); assert.deepEqual(l.setWatched(["Na", "Nnew"]), ["Nnew"]);
  assert.deepEqual(kinds(l.add([out(2, "Nnew", 9n)], 2)), ["fire"], "an account added while running"); assert.throws(() => l.setWatched([]), /no watched/);
  assert.throws(() => outflowWatch({ watched: ["Na"], window: 10 }), /limit/);
  assert.throws(() => outflowWatch({ watched: ["Na"], window: NaN, maxOut: 1n }), /window/);
  // restart: prime from stored rows
  const s = openDb(":memory:");
  s.commit("f", 1, 4, [{ ...out(3, "Na", 1n), tx: "0x1", idx: 0 }, { ...out(4, "Nb", 1n), tx: "0x2", idx: 0 }, { ...out(4, "Nc", 1n), tx: "0x3", idx: 0 }], "0xh4");
  const h = outflowWatch({ watched: ["Na", "Nb", "Nc"], window: 10, maxSenders: 2 });
  assert.equal(h.add(s.since("f", 4 - 10 + 1), 4)[0].state.senders, 3);
  assert.deepEqual(parseWatchList("# hot wallets\n0xAbCdEf0000000000000000000000000000000001  # payouts\n", "neox"), ["0xabcdef0000000000000000000000000000000001"]);
  assert.throws(() => parseWatchList("Nabc", "n3"), /not an N3 address/);
});

const listen = (handler) => new Promise((res) => { const s = http.createServer(handler).listen(0, "127.0.0.1", () => res([s, `http://127.0.0.1:${s.address().port}`])); });

test("Alert delivery: file and webhook are independent and retried; the file comes back after a repeat", async () => {
  const dir = mkdtempSync(join(tmpdir(), "alert-")), sub = join(dir, "sub"), file = join(sub, "STOP");
  assert.throws(() => alertDelivery({ file }), /ENOENT/, "unwritable path fails at start-up");
  mkdirSync(sub);
  const got = []; let fail = true;
  const [srv, url] = await listen(async (q, s) => { let b = ""; for await (const c of q) b += c; if (fail) s.writeHead(500); else got.push(JSON.parse(b).kind); s.end(); });
  const errors = [], d = alertDelivery({ file, url, onError: (m) => errors.push(m) });
  rmSync(sub, { recursive: true });                       // the folder disappears: the file can't be written
  fail = false; await d.send({ kind: "fire" });
  assert.deepEqual(got, ["fire"], "webhook sent although the file write failed");
  assert.equal(d.stopped, true, "stopped although the file isn't there yet"); assert.equal(d.undelivered, 1);
  mkdirSync(sub); await d.tick();
  assert.equal(existsSync(file), true); assert.equal(d.undelivered, 0);
  fail = true; rmSync(file); await d.send({ kind: "repeat" });
  assert.equal(existsSync(file), true, "deleted during the drain, written again"); assert.equal(d.undelivered, 1);
  fail = false; await d.tick(); assert.deepEqual(got, ["fire", "repeat"]);
  rmSync(file); await d.send({ kind: "clear" });
  assert.equal(d.stopped, false, "a clear never writes the file"); assert.equal(errors.length, 2);
  srv.close(); rmSync(dir, { recursive: true });
});

test("Payout guard fails closed: alert, dead, stale, behind, not watching", async () => {
  const ok = () => ({ lag: 0, lastCommit: new Date().toISOString(), watch: { stop: false } });
  let body = ok();
  const [srv, url] = await listen((q, s) => s.end(JSON.stringify(body)));
  assert.equal(await payoutsBlocked([url]), null);
  for (const [bad, re] of [[{ watch: { stop: true } }, /alert open/], [{ watch: {} }, /alert open/], [{ watch: null }, /not watching/], [{ lag: null }, /behind/], [{ lag: 500 }, /behind/],
    [{ lastCommit: null }, /no new block/], [{ lastCommit: new Date(Date.now() - 120_000).toISOString() }, /no new block/]]) {
    body = { ...ok(), ...bad }; assert.match(await payoutsBlocked([url]), re);
  }
  body = { ...ok(), watch: { stop: true, listError: "ENOENT" } }; assert.match(await payoutsBlocked([url]), /watch list broken/);
  srv.closeAllConnections(); srv.close();
  const [srv2, url2] = await listen((q, s) => s.end(JSON.stringify(q.url.startsWith("/watched") ? { watched: q.url.endsWith("=Na") } : ok())));
  assert.equal(await payoutsBlocked([`${url2}/status`], { from: "Na" }), null);
  assert.match(await payoutsBlocked([`${url2}/status`], { from: "Nnew" }), /not on the watch list/);
  srv2.closeAllConnections(); srv2.close();
  assert.match(await payoutsBlocked([url]), /unreachable/);
  assert.match(await payoutsBlocked([]), /no watcher/);
});

test("Neo X native GAS: own txs, failed tx fee, outflow with no tx, hidden by a deposit, pruned state, crash", async () => {
  const A = "0x" + "a1".repeat(20), C = "0x" + "c2".repeat(20), X = "0x" + "99".repeat(20), hx = (n) => "0x" + BigInt(n).toString(16);
  const bal = { 0: { [A]: 1000n, [C]: 500n } }, blocks = { 0: [] }; let top = 0, prunedBelow = 0, boom = null;
  const mine = (txs, after) => { top++; blocks[top] = txs.map((t, i) => ({ hash: `0xt${top}_${i}`, ok: true, value: 0n, ...t })); bal[top] = { ...bal[top - 1], ...after }; };
  const call = async (m, [p, q]) => {
    if (m === "eth_getBlockByNumber") { const n = p === "finalized" ? top : Number(p);
      return { number: hx(n), hash: `0xh${n}`, parentHash: `0xh${n - 1}`, timestamp: hx(n), transactions: blocks[n].map((t) => ({ ...t, value: hx(t.value) })) }; }
    if (m === "eth_getTransactionReceipt") { const t = Object.values(blocks).flat().find((x) => x.hash === p); return { status: t.ok ? "0x1" : "0x0", gasUsed: "0x5", effectiveGasPrice: "0x2" }; }
    if (m === "eth_getBalance") { if (boom) throw boom; if (Number(q) < prunedBelow) throw new RpcError(m, { message: "missing trie node abc" }); return hx(bal[Number(q)][p]); }
  };
  const db = openDb(":memory:"), src = neoxNativeSource({ call, watched: [A, C], loadBalances: () => db.balances("f"), step: 200 });
  const step = async () => { const from = db.next("f") ?? 0, r = await src.range(from, await src.head()); db.commit("f", from, r.last, r.transfers, `0xh${r.last}`, r.balances); return r.transfers.map((t) => [t.block, t.from, t.to, t.amount]); };
  assert.deepEqual(await step(), [], "first read only sets the balances");
  mine([{ from: A.toUpperCase().replace("0X", "0x"), to: X, value: 100n }], { [A]: 890n });
  assert.deepEqual(await step(), [[1, A, X, 100n], [1, A, null, 10n]], "value + fee; checksummed address matched");
  mine([{ from: A, to: X, value: 700n, ok: false }], { [A]: 880n });
  assert.deepEqual(await step(), [[2, A, null, 10n]], "failed tx: fee only");
  mine([{ from: X, to: C }], { [C]: 200n });
  assert.deepEqual(await step(), [[3, C, null, 300n]], "a contract paid out: seen by the balance");
  mine([{ from: X, to: C, value: 50n }, { from: X, to: C }], { [C]: 200n });
  assert.deepEqual(await step(), [[4, X, C, 50n], [4, C, null, 50n]], "a deposit in the same block doesn't hide it");
  mine([], { [A]: 1880n }); assert.deepEqual(await step(), [], "GAS received inside a call: no row, no alert");
  // catching up on a node that dropped the old state: the missing outflow is found at the first block it still has
  mine([{ from: X, to: C }], { [C]: 120n }); for (let i = 0; i < 400; i++) mine([], {});
  prunedBelow = top - 127;
  assert.deepEqual(await step(), [], "state gone at the end of the first range");
  assert.deepEqual(await step(), [[top - 1, C, null, 80n]]); assert.deepEqual(await step(), []);
  // near the head a missing balance is an error, never a skipped check; nothing is stored, so a retry sees it all
  mine([{ from: X, to: C }], { [C]: 20n }); prunedBelow = top + 1;
  await assert.rejects(step(), /missing trie node/); prunedBelow = 0;
  boom = new RpcError("eth_getBalance", { message: "header not found" }); await assert.rejects(step(), /header not found/); boom = null;
  assert.deepEqual(await step(), [[top, C, null, 100n]]);
});

test("N3: refuses a node not upgraded for a past hardfork", async () => {
  const { n3Source } = await import("../n3.mjs");
  const src = (count, forks, state = { localrootindex: count - 1, validatedrootindex: count - 1 }) => n3Source({ contract: "0xd2a4cff31913016155e38e474a2c06d08be276cf", call: async (m) =>
    m === "getblockcount" ? count : m === "getstateheight" ? (state ?? (() => { throw new RpcError(m, { code: -32601, message: "Method not found" }); })()) : { useragent: "/Neo:3.10.2/", protocol: { network: 860833102, hardforks: forks.map((name) => ({ name })) } } });
  await assert.rejects(src(15990001, ["Gorgon"]).head(), /isn't upgraded for Huyao/);
  assert.equal(await src(15990000, ["Gorgon"]).head(), 15989999); assert.equal(await src(15990001, ["Gorgon", "Huyao"]).head(), 15990000);
  // past the fork only blocks the state validators confirmed on this node are read (G209)
  const at = (validatedrootindex, localrootindex = 15990100) => src(15990101, ["Huyao"], { localrootindex, validatedrootindex }).head();
  assert.equal(await at(15990098), 15990098); assert.equal(await at(15990080), 15990080);
  await assert.rejects(at(15990079), /isn't confirmed/); await assert.rejects(at(15989999, 15990005), /isn't confirmed/);
  await assert.rejects(at(undefined), /isn't confirmed/); await assert.rejects(src(15990101, ["Huyao"], null).head(), /can't show that its state is confirmed/);
  assert.equal(await src(15989000, ["Huyao"], null).head(), 15988999);   // before the fork nothing is asked
});
