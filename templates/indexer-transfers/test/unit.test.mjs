// node --test test/   (Node ≥ 22.13, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTransfer, scriptHashBytesToAddress, normHash } from "../n3.mjs";
import { decodeTransferLog, neoxSource, TRANSFER_TOPIC } from "../neox.mjs";
import { RpcError } from "../rpc.mjs";
import { openDb } from "../db.mjs";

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
