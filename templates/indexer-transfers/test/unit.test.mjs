// node --test test/   (Node ≥ 22.13, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTransfer, scriptHashBytesToAddress, normHash } from "../n3.mjs";
import { decodeTransferLog, neoxSource, TRANSFER_TOPIC } from "../neox.mjs";
import { RpcError } from "../rpc.mjs";
import { openDb } from "../db.mjs";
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
  srv.closeAllConnections(); srv.close();
  assert.match(await payoutsBlocked([url]), /unreachable/);
  assert.match(await payoutsBlocked([]), /no watcher/);
});
