// node --test test/   (Node ≥ 20, no dependencies)
// Address/hash vectors come from `neo-go util convert` (v0.124.0); NeoGo's "LE" label is the display order (G71).
import { test } from "node:test";
import assert from "node:assert/strict";
import { guardForks,
  normHash, hashToAddress, addressToHash, toHash, base64ToHash, parseAmount, formatAmount,
  stackValue, transferInvocation, transferSigners, isCancel, errorText, transferEvents, checkTransfer,
  wcChainFor, WC_METHODS, parseWcAccount, wcInvocationMulti, isWcCancel,
  FEE_PROBE_VERIFICATION, FEE_PROBE_ACCOUNT, walletScript, feeProbeTx, feeSummary,
} from "../web/nep17.js";
import { createHash } from "node:crypto";

const V = [
  { addr: "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn", hash: "0xb248508f4ef7088e10c48f14d04be3272ca29eee", b64: "7p6iLCfjS9AUj8QQjgj3To9QSLI=" },
  { addr: "NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP", hash: "0x56c989e76f9a2ca05bb5caa6c96f524d905accd8", b64: "2MxakE1Sb8mmyrVboCyab+eJyVY=" },
];
const TOKEN = "0x1111111111111111111111111111111111111111";

test("normHash accepts NeoLine's unprefixed hash (G101) and rejects junk", () => {
  assert.equal(normHash("B248508F4EF7088E10C48F14D04BE3272CA29EEE"), V[0].hash);
  assert.equal(normHash(V[0].hash), V[0].hash);
  assert.throws(() => normHash("0x1234"));
  assert.throws(() => normHash(undefined));
});

test("address <-> hash matches neo-go util convert", async () => {
  for (const v of V) {
    assert.equal(await addressToHash(v.addr), v.hash);
    assert.equal(await hashToAddress(v.hash), v.addr);
    assert.equal(await toHash(v.addr), v.hash);
    assert.equal(await toHash(v.hash.slice(2)), v.hash);
  }
});

test("addressToHash rejects a bad checksum", async () => {
  const bad = V[0].addr.slice(0, -1) + (V[0].addr.endsWith("n") ? "m" : "n");
  await assert.rejects(addressToHash(bad), /checksum|base58|address/);
});

test("event bytes (stored order) decode to the display hash", () => {
  for (const v of V) assert.equal(base64ToHash(v.b64), v.hash);
  // G101 example from the NeoLine run: getAccounts hash vs event bytes
  assert.equal(base64ToHash("yOBUNDRWGem8kyDFrapFlyNFDuw="), "0xec0e45239745aaadc52093bce91956343454e0c8");
});

test("amounts: parse and format without floating point (G102)", () => {
  assert.equal(parseAmount("1.5", 8), "150000000");
  assert.equal(parseAmount("0", 8), "0");
  assert.equal(parseAmount("12345678901234567890.12345678", 8), "1234567890123456789012345678");
  assert.equal(parseAmount("7", 0), "7");
  assert.throws(() => parseAmount("0.123456789", 8), /decimal places/);
  assert.throws(() => parseAmount("-1", 8));
  assert.throws(() => parseAmount("1e5", 8));
  assert.equal(formatAmount("10000000000", 8), "100");
  assert.equal(formatAmount("150000000", 8), "1.5");
  assert.equal(formatAmount(1n, 8), "0.00000001");
  assert.equal(formatAmount("1234567890123456789012345678", 8), "12345678901234567890.12345678");
  assert.equal(formatAmount("5", 0), "5");
});

test("stack items", () => {
  assert.equal(stackValue({ type: "Integer", value: "8" }), 8n);
  assert.equal(stackValue({ type: "ByteString", value: "REVNTw==" }), "DEMO");
  assert.equal(stackValue({ type: "ByteString", value: "" }, "int"), 0n);          // empty ByteString = 0
  assert.equal(stackValue({ type: "ByteString", value: "AOH1BQ==" }, "int"), 100000000n);
  assert.equal(stackValue({ type: "ByteString", value: V[0].b64 }, "hash"), V[0].hash);
  assert.equal(stackValue({ type: "Boolean", value: true }), true);
});

test("transfer invocation: abortOnFail, Hash160 args, Integer as string, CalledByEntry", () => {
  const inv = transferInvocation(TOKEN, V[0].hash.slice(2), V[1].hash, "150000000");
  assert.equal(inv.abortOnFail, true);
  assert.equal(inv.operation, "transfer");
  assert.deepEqual(inv.args, [
    { type: "Hash160", value: V[0].hash },
    { type: "Hash160", value: V[1].hash },
    { type: "Integer", value: "150000000" },
    { type: "Any", value: null },
  ]);
  assert.deepEqual(transferSigners(V[0].hash.slice(2)), [{ account: V[0].hash, scopes: "CalledByEntry" }]);
});

test("errors: both cancel shapes (G39)", () => {
  assert.equal(isCancel({ code: 10006 }), true);
  assert.equal(isCancel({ type: "CANCELED" }), true);
  assert.equal(isCancel({ code: 10004 }), false);
  assert.equal(errorText({ code: 10006 }), "Cancelled in the wallet.");
  assert.match(errorText({ code: 10004, message: "failed", data: { exception: "ASSERT is executed with false result." } }), /ASSERT/);
});

const log = (vmstate, events) => ({
  txid: "0xabc",
  executions: [{ trigger: "Application", vmstate, gasconsumed: "1", stack: [], notifications: events.map(([from, to, amt, contract = TOKEN]) => ({
    contract, eventname: "Transfer",
    state: { type: "Array", value: [
      from ? { type: "ByteString", value: from } : { type: "Any" },
      to ? { type: "ByteString", value: to } : { type: "Any" },
      { type: "Integer", value: String(amt) }] },
  })) }],
});

test("transfer events and confirmation (G30)", () => {
  const ok = log("HALT", [[V[0].b64, V[1].b64, 5], [null, V[0].b64, 9], [V[0].b64, V[1].b64, 5, "0x2222222222222222222222222222222222222222"]]);
  assert.deepEqual(transferEvents(ok, TOKEN), [
    { from: V[0].hash, to: V[1].hash, amount: 5n },
    { from: null, to: V[0].hash, amount: 9n },
  ]);
  assert.deepEqual(checkTransfer(ok, TOKEN, V[0].hash, V[1].hash, "5"), { ok: true });
  assert.equal(checkTransfer(ok, TOKEN, V[0].hash, V[1].hash, "6").ok, false);
  assert.equal(checkTransfer(log("HALT", []), TOKEN, V[0].hash, V[1].hash, "5").reason, "HALT but no matching Transfer event");
  assert.match(checkTransfer(log("FAULT", []), TOKEN, V[0].hash, V[1].hash, "5").reason, /FAULT/);
});

// ---------- history (G111): shapes captured from TestNet T5 on 2026-12-03 for NeE74mYMVjMmF7pCo78ohvT9G8j8qTiVxU ----------
import {
  GAS_HASH, historyEntries, dedupeTransfers, transferKind, feeTransaction, formatTime,
} from "../web/nep17.js";

const ME_ADDR = "NeE74mYMVjMmF7pCo78ohvT9G8j8qTiVxU";
const ME = "0xec0e45239745aaadc52093bce91956343454e0c8";
const SEND_TX = "0x1504b2247c40077db4decebe8699bb65708ad863cac170c37b2db69665309c0c";
const BLOCK_HASH = "0xd5abf1e7ca91affa6209ab583e268d92e1c4421be6fdbf7dd4f7924c1976b36c";
const row = (o) => ({ timestamp: 1796284426169, assethash: GAS_HASH, blockindex: 21548824, transfernotifyindex: 0, ...o });

test("history: C# TokensTracker lists a self-transfer in sent and received → one entry", async () => {
  const csharp = { sent: [row({ transferaddress: ME_ADDR, amount: "1", txhash: SEND_TX })],
    received: [row({ transferaddress: ME_ADDR, amount: "1", txhash: SEND_TX })] };
  const e = await historyEntries(csharp, ME, toHash);
  assert.equal(e.length, 1);
  assert.equal(e[0].from, ME); assert.equal(e[0].to, ME); assert.equal(e[0].amount, 1n);
  assert.equal(transferKind(e[0], ME), "self");
});

test("history: NeoGo lists a 0-amount self-transfer twice in sent → one entry", async () => {
  const neogo = { sent: [row({ transferaddress: ME_ADDR, amount: "0", txhash: SEND_TX }), row({ transferaddress: ME_ADDR, amount: "0", txhash: SEND_TX })], received: [] };
  assert.equal((await historyEntries(neogo, ME, toHash)).length, 1);
});

test("history: NeoGo fee row = block hash, no counterparty; matched to its tx by sender + fees", async () => {
  const neogo = { sent: [row({ amount: "255769", txhash: BLOCK_HASH })], received: [] };
  const [e] = await historyEntries(neogo, ME, toHash);
  assert.equal(e.to, null);
  assert.equal(transferKind(e, ME), "burn");            // until we know it's block-level
  e.blockLevel = true;
  assert.equal(transferKind(e, ME), "fee");
  const block = { hash: BLOCK_HASH, tx: [
    { hash: "0xaaaa", sender: "NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP", sysfee: "218085", netfee: "37684" },
    { hash: SEND_TX, sender: ME_ADDR, sysfee: "218085", netfee: "37684" },
  ] };
  const taken = new Set();
  assert.equal(feeTransaction(block, ME_ADDR, e.amount, taken), SEND_TX);
  assert.equal(feeTransaction(block, ME_ADDR, e.amount, taken), null);   // each tx matched once
  assert.equal(feeTransaction(block, ME_ADDR, 1n), null);
});

test("history: kinds for rewards, mints, burns, other block-level, plain transfers", () => {
  const other = V[1].hash;
  assert.equal(transferKind({ asset: GAS_HASH, from: null, to: ME, blockLevel: true }, ME), "reward");
  assert.equal(transferKind({ asset: TOKEN, from: null, to: ME, blockLevel: true }, ME), "block");
  assert.equal(transferKind({ asset: TOKEN, from: null, to: ME, blockLevel: false }, ME), "mint");
  assert.equal(transferKind({ asset: TOKEN, from: ME, to: null, blockLevel: false }, ME), "burn");
  assert.equal(transferKind({ asset: TOKEN, from: ME, to: other, blockLevel: false }, ME), "transfer");
});

test("history: session entry and the same transfer from the RPC dedupe", () => {
  const a = { txid: SEND_TX, from: ME, to: ME, amount: 1n, notify: null };
  const b = { txid: SEND_TX, from: ME, to: ME, amount: 1n, notify: 0 };
  assert.equal(dedupeTransfers([a, b]).length, 1);
  assert.equal(dedupeTransfers([a, { ...b, amount: 2n }]).length, 2);
});

test("times are labelled with the zone (a page once showed UTC without saying so)", () => {
  const t = new Date(1796284426169);                    // block 21548824
  assert.equal(formatTime(t, 0), "2026-12-03 07:53:46 UTC");
  assert.equal(formatTime(t, 660), "2026-12-03 18:53:46 UTC+11:00");
  assert.equal(formatTime(t, -330), "2026-12-03 02:23:46 UTC-05:30");
});

// ---------- WalletConnect helpers ----------
test("wcChainFor: MainNet, TestNet T5, anything else private", () => {
  assert.equal(wcChainFor(860833102), "neo3:mainnet");
  assert.equal(wcChainFor("894710606"), "neo3:testnet");
  assert.equal(wcChainFor(56753), "neo3:private");
  assert.deepEqual(WC_METHODS, ["invokeFunction", "getNetworkVersion"]);
});

test("parseWcAccount splits a session account and rejects other namespaces", () => {
  assert.deepEqual(parseWcAccount(`neo3:testnet:${V[0].addr}`), { chain: "neo3:testnet", address: V[0].addr });
  assert.throws(() => parseWcAccount("eip155:1:0x8aaaee92a4add4d7ba1acdf4df44260bcde90aed"));
  assert.throws(() => parseWcAccount(undefined));
});

test("wcInvocationMulti maps NEP-21 arguments to the WalletConnect SDK shape (G40, G38)", () => {
  const inv = transferInvocation(TOKEN, V[0].hash, V[1].hash, "150000000");
  const r = wcInvocationMulti([inv], [{ account: V[0].hash, scopes: "CalledByEntry" }]);
  assert.equal(r.invocations[0].scriptHash, TOKEN);
  assert.equal(r.invocations[0].abortOnFail, true);
  assert.equal(r.invocations[0].args[2].value, "150000000");
  assert.equal("hash" in r.invocations[0], false);
  assert.deepEqual(r.signers, [{ account: V[0].hash.slice(2), scopes: "CalledByEntry" }]);   // script hash, no 0x
  const rules = wcInvocationMulti([inv], [{ account: V[0].hash.slice(2).toUpperCase(), scopes: "WitnessRules", rules: [{ action: "Allow" }] }]);
  assert.equal(rules.signers[0].scopes, "Rules");
  assert.equal(rules.signers[0].account, V[0].hash.slice(2));
  assert.deepEqual(rules.signers[0].rules, [{ action: "Allow" }]);
  assert.equal(wcInvocationMulti([inv], [], { extraNetworkFee: "100000" }).extraNetworkFee, 100000);   // 0.001 GAS in datoshi
  assert.throws(() => wcInvocationMulti([inv], [], { extraSystemFee: "0.01" }), /datoshi/);
  assert.equal("extraSystemFee" in wcInvocationMulti([inv], []), false);
});

test("WalletConnect rejections count as cancels", () => {
  assert.ok(isWcCancel({ code: 1, message: "rejected by the user" }));      // CoZ wallet SDK, seen 2026-12-07
  assert.ok(isWcCancel({ code: 5000, message: "User rejected." }));        // WalletConnect USER_REJECTED
  assert.ok(isCancel({ code: 1, message: "Rejected by the user" }));
  assert.equal(errorText({ code: 1, message: "rejected by the user" }), "Cancelled in the wallet.");
  assert.ok(!isWcCancel({ code: -32000, message: "Execution state is FAULT." }));
});

// ---------- NNS (results shaped like TestNet's, 2026-12-07, neodevkb.neo) ----------
import { NNS_HASH, nnsFor, nnsName, nnsResolveInvocation, nnsAddressFrom } from "../web/nep17.js";
const b64s = (s) => btoa(s);

test("nnsName: lower-cases, strips the root dot, rejects bad names, null for addresses", () => {
  assert.equal(nnsName("NeoDevKB.Neo."), "neodevkb.neo");
  assert.equal(nnsName(" www.neodevkb.neo "), "www.neodevkb.neo");
  assert.equal(nnsName("NM6GGZvjUwpLZF3bf2meGx9NEyysY2NXou"), null);
  assert.equal(nnsName("0xd2a4cff31913016155e38e474a2c06d08be276cf"), null);
  for (const bad of ["-a.neo", "a-.neo", "a_b.neo", ".neo", "a..neo", "a.1neo"]) assert.throws(() => nnsName(bad), /valid NNS name/, bad);
});

test("nnsFor: public NNS on MainNet/TestNet, config.nns elsewhere", () => {
  assert.equal(nnsFor({ network: 894710606 }), NNS_HASH);
  assert.equal(nnsFor({ network: 860833102 }), NNS_HASH);
  assert.equal(nnsFor({ network: 56753 }), null);
  assert.equal(nnsFor({ network: 56753, nns: "ABCDEF0000000000000000000000000000000001" }), "0xabcdef0000000000000000000000000000000001");
  assert.deepEqual(nnsResolveInvocation(NNS_HASH, "neodevkb.neo").args, [{ type: "String", value: "neodevkb.neo" }, { type: "Integer", value: "16" }]);
});

test("nnsAddressFrom: address, no record, not registered, expired, junk TXT", async () => {
  const ok = await nnsAddressFrom({ state: "HALT", stack: [{ type: "ByteString", value: b64s("NM6GGZvjUwpLZF3bf2meGx9NEyysY2NXou") }] }, "neodevkb.neo");
  assert.deepEqual(ok, { hash: "0x06d41103d2754e03b02cbe1cc78e413fa98bea0c", address: "NM6GGZvjUwpLZF3bf2meGx9NEyysY2NXou" });
  await assert.rejects(nnsAddressFrom({ state: "HALT", stack: [{ type: "Any" }] }, "neo.neo"), /no address \(TXT\) record/);
  await assert.rejects(nnsAddressFrom({ state: "FAULT", stack: [{ type: "Any" }], exception: "at instruction 71 (SYSCALL): invalid conversion: Null/ByteString" }, "nosuch.neo"), /isn't registered/);
  await assert.rejects(nnsAddressFrom({ state: "FAULT", exception: 'unhandled exception: "The name has expired."' }, "old.neo"), /has expired/);
  await assert.rejects(nnsAddressFrom({ state: "HALT", stack: [{ type: "ByteString", value: b64s("hello world") }] }, "txt.neo"), /isn't an N3 address/);
});

// ---------- paying contracts: 2026-12-07's real NeoFS deposits on TestNet (test/fixtures, a copy of scripts/tests/fixtures) ----------
import { nameSendCheck } from "../web/nep17.js";

// Security review: a name must never be sent to an address the user wasn't shown. The page's old check only
// compared when a preview existed (shown?.name === name), so with no preview (Send pressed before it finished)
// it sent to whatever the name resolved to. This helper is what send() now calls.
test("nameSendCheck: no preview yet → stop and show the address (old page sent unseen)", () => {
  const rcpt = { name: "alice.neo", address: "NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV" };
  const oldPageWouldStop = (shown, r) => Boolean(r.name && shown?.name === r.name && shown.address !== r.address);
  assert.equal(oldPageWouldStop(null, rcpt), false);                       // the flaw: no stop without a preview
  assert.match(nameSendCheck(null, rcpt), /alice\.neo is NZAUkY.*press Send again/);
  assert.match(nameSendCheck({ name: "bob.neo", address: "Nx" }, rcpt), /alice\.neo is NZAUkY/);   // preview of another name
});
test("nameSendCheck: changed record → stop with both addresses; same record or plain address → go", () => {
  const rcpt = { name: "alice.neo", address: "NNEW" };
  assert.match(nameSendCheck({ name: "alice.neo", address: "NOLD" }, rcpt), /changed since it was shown: it was NOLD, now NNEW/);
  assert.equal(nameSendCheck({ name: "alice.neo", address: "NNEW" }, rcpt), null);
  assert.equal(nameSendCheck(null, { hash: "0x12" }), null);
});

import { reverseHash, recipientKind, contractEvents } from "../web/nep17.js";
import { readFileSync } from "node:fs";
const FX = JSON.parse(readFileSync(new URL("./fixtures/n3_testnet_neofs_deposit.json", import.meta.url)));
const NEOFS = "0x3c3f4b84773ef0141576e48c3ff60e5078235891";

test("recipientKind: the reversed NeoFS address (0.9 GAS lost) is flagged, the real one is a contract", () => {
  const rev = reverseHash(NEOFS);
  assert.equal(rev, "0x91582378500ef63f8ce4761514f03e77844b3f3c"); // review-ok: N3-REVERSED-HASH the wrong order is the test input
  const neofs = FX[`getcontractstate ${NEOFS}`].result;
  assert.equal(FX[`getcontractstate ${rev}`].error.message, "Unknown contract");
  // what the page sees for the address the session paid (its hash = rev): not a contract, reversed one is
  assert.deepEqual(recipientKind(rev, null, neofs), { kind: "reversed", name: "NeoFS", hash: NEOFS });
  assert.deepEqual(recipientKind(NEOFS, neofs, null), { kind: "contract", name: "NeoFS", hash: NEOFS });
  assert.deepEqual(recipientKind("0x06d41103d2754e03b02cbe1cc78e413fa98bea0c", null, null), { kind: "account", hash: "0x06d41103d2754e03b02cbe1cc78e413fa98bea0c" });
});

test("contractEvents: the lost deposit has no NeoFS event, the real one has Deposit", () => {
  const lost = FX["getapplicationlog 0xb11e8cf3a039354ea7c403df09c133a1b05332b1f2546090af7ccb3ec2acbd68"].result;
  const good = FX["getapplicationlog 0xd15b61d164d4745623a42ee74598fb710208d0d71b1fb11d967c2fecc1886dbf"].result;
  assert.deepEqual(contractEvents(lost, NEOFS), []);
  assert.deepEqual(contractEvents(good, NEOFS), ["Deposit"]);
  assert.deepEqual(contractEvents(good, GAS_HASH), ["Transfer"]);
});

// ---------- fee preview (G182) ----------
test("fee probe signer: its script hash is the hash of its verification script (CheckSig of the P-256 generator)", () => {
  const v = Buffer.from(FEE_PROBE_VERIFICATION, "base64");
  assert.equal(v.toString("hex"), "0c21036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964156e7b327");
  const h = createHash("ripemd160").update(createHash("sha256").update(v).digest()).digest();
  assert.equal("0x" + Buffer.from(h).reverse().toString("hex"), FEE_PROBE_ACCOUNT);
});

test("feeProbeTx: byte-identical to the transaction the nodes priced (Python serializer, 2026-12-09)", () => {
  // 300-byte script (3-byte length prefix). Python's copy of this tx gave calculatenetworkfee = 20 × (size + 66) + 2331
  // on TestNet (NeoGo and C#) and + 32784 on MainNet (pre-Huyao).
  const script = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 10));
  const tx = Buffer.from(feeProbeTx(script.toString("base64")), "base64");
  assert.equal(tx.length, 394);
  assert.equal(createHash("sha256").update(tx).digest("hex"), "c593033f4563e657dc544163b3e928cd3d5462e86dcba5672e050bedc9ef3bba");
  const small = Buffer.from(feeProbeTx("aGVsbG8="), "base64");   // 5-byte script: the signed tx is 158 bytes + the script
  assert.equal(small.length + 66, 158 + 5);
});

test("walletScript: calls in order, ASSERT after abortOnFail ones", () => {
  assert.equal(Buffer.from(walletScript(["AQI=", "Aw=="], [{ abortOnFail: true }, {}]), "base64").toString("hex"), "0102" + "39" + "03");
  assert.equal(Buffer.from(walletScript(["AQI="], [{}]), "base64").toString("hex"), "0102");
});

test("feeSummary: total and text; a FAULTing test run is refused", () => {
  const ok = feeSummary({ state: "HALT", gasconsumed: "997812" }, "7291");
  assert.equal(ok.total, 1005103n); assert.equal(ok.ok, true);
  assert.match(ok.text, /^Fee about 0\.01005103 GAS \(system 0\.00997812 \+ network 0\.00007291\)/);
  const bad = feeSummary({ state: "FAULT", gasconsumed: "1000", exception: "ASSERT is executed with false result." }, "7291");
  assert.equal(bad.ok, false); assert.match(bad.text, /test run fails \(ASSERT/);
});

// ---------- an earlier send whose outcome isn't known (G181, G177) ----------
import { rpcAll, txStatus, pendingFrom, recentSends, hintLive, hintLimit, goneForGood, priorSendVerdict, NO_TXID_GRACE_MS } from "../web/nep17.js";

const TX_A = "0x" + "aa".repeat(32), TX_B = "0x" + "bb".repeat(32), TX_M = "0x" + "cc".repeat(32);
const b64 = (hash) => Buffer.from(hash.slice(2), "hex").reverse().toString("base64");
const transferLog = (from, to, amount, vmstate = "HALT") => ({ executions: [{ vmstate, notifications: [{ eventname: "Transfer", contract: TOKEN,
  state: { type: "Array", value: [{ type: "ByteString", value: b64(from) }, { type: "ByteString", value: b64(to) }, { type: "Integer", value: String(amount) }] } }] }] });
// Fake nodes: per url a table of method → result (function of params) or undefined (= JSON-RPC "unknown" error), "down" = no answer.
const fakeRpc = (nodes) => async (url, method, params) => {
  const n = nodes[url];
  if (n === "down") throw new Error("connect ECONNREFUSED");
  const r = n[method]?.(...params);
  if (r === undefined) throw Object.assign(new Error(`${method}: unknown`), { rpc: true });
  return r;
};

test("txStatus: log on any node wins; mempool; every node unknown = absent; none answering = noanswer", async () => {
  const log = transferLog(V[0].hash, V[1].hash, 5);
  const rpc = fakeRpc({ a: {}, b: { getapplicationlog: (t) => (t === TX_A ? log : undefined), getrawtransaction: (t) => (t === TX_M ? { validuntilblock: 9 } : undefined) }, c: "down" });
  assert.equal((await txStatus(["a", "b", "c"], TX_A, rpc)).state, "halt");
  assert.deepEqual(await txStatus(["a", "b", "c"], TX_M, rpc), { state: "pending", validuntilblock: 9 });
  assert.equal((await txStatus(["a", "b", "c"], TX_B, rpc)).state, "absent");
  assert.equal((await txStatus(["c"], TX_B, rpc)).state, "noanswer");
  assert.equal((await rpcAll(["a", "c"], "getversion", [], rpc)).filter((r) => r.answered).length, 1);
});

test("pendingFrom: only this sender's transactions not yet in a block, from any node's mempool", async () => {
  const txs = { [TX_A]: { sender: V[0].addr }, [TX_B]: { sender: V[1].addr }, [TX_M]: { sender: V[0].addr, blockhash: "0x01" } };
  const rpc = fakeRpc({ a: { getrawmempool: () => [TX_A], getrawtransaction: (t) => txs[t] }, b: { getrawmempool: () => [TX_B, TX_M], getrawtransaction: (t) => txs[t] } });
  assert.deepEqual(await pendingFrom(["a", "b"], V[0].addr, rpc), { txids: [TX_A], complete: true });
  assert.deepEqual(await pendingFrom(["b", "a"], V[0].addr, rpc, 2), { txids: [], complete: false }, "a full pool: says that it didn't look at everything");
  assert.equal((await pendingFrom(["x"], V[0].addr, fakeRpc({ x: "down" }))).complete, false, "no pool read");
});

test("goneForGood: only nodes past the last valid block that don't know the transaction prove it", async () => {
  const unknown = () => { throw Object.assign(new Error("Unknown transaction"), { rpc: true, code: -103 }); };
  const node = (count, tx = unknown) => ({ getblockcount: () => count, getrawtransaction: tx });
  const nodes = { past: node(101), past2: node(105), at: node(100), behind: node(90), mined: node(101, () => ({ blockhash: "0x01" })), pool: node(90, () => ({ validuntilblock: 100 })),
    odd: node(101, () => { throw Object.assign(new Error("rate limited"), { rpc: true, code: -32000 }); }), down: "down" };
  const gone = (urls, vub = 100) => goneForGood(urls, TX_A, vub, fakeRpc(nodes));
  assert.equal(await gone(["past", "past2"]), true);
  assert.equal(await gone(["past"]), true, "the page has only one node");
  assert.equal(await gone(["at"]), false, "count 100: block 100 isn't there yet, the transaction can still be in it");
  assert.equal(await gone(["past", "down"]), false, "one of two nodes isn't enough (G195)");
  assert.equal(await gone(["past", "behind"]), false, "a node behind proves nothing");
  assert.equal(await gone(["past", "odd"]), false, "another error isn't 'unknown transaction'");
  assert.equal(await gone(["past", "past2", "behind", "down"]), true);
  for (const u of ["mined", "pool"]) assert.equal(await gone(["past", "past2", u]), false, u);
  assert.equal(await gone(["past", "past2"], null), false, "last valid block not known");
  let count = 100;      // the block with the transaction arrives between the two calls: height must be read first
  const race = async (u, m) => (m === "getblockcount" ? count++ : unknown());
  assert.equal(await goneForGood(["r"], TX_A, 100, race), false);
});

test("hintLimit: the transaction's own last valid block, else the maximum, never the lifetime asked for", () => {
  assert.equal(hintLimit({ height: 100, vub: 140 }, 120, 5760), 140);
  assert.equal(hintLimit({ height: 100 }, 120, 5760), 5860);                       // wallet may have ignored the option
  assert.equal(hintLimit({ height: 100, vub: 10 ** 9 }, 120, 5760), 5860);         // not possible on this network
  assert.equal(hintLimit({ height: null }, 120, 5760), null);
  assert.equal(hintLimit({ height: 100, vub: 140 }, null, null), null);
});

test("recentSends: merged over nodes (one leaves the transfer out, G111), token + recipient + amount + time must match", async () => {
  const row = (txhash, amount, to = V[1].addr, asset = TOKEN, timestamp = 2000) => ({ txhash, amount: String(amount), transferaddress: to, assethash: asset, timestamp, blockindex: 7 });
  const rpc = fakeRpc({
    coz: { getnep17transfers: () => ({ sent: [], received: [] }) },
    full: { getnep17transfers: () => ({ sent: [row(TX_A, 5), row(TX_B, 6), row(TX_M, 5, V[0].addr), row(TX_M, 5, V[1].addr, GAS_HASH_T), row("0x01", 5, V[1].addr, TOKEN, 500)], received: [] }) },
    dead: "down",
  });
  const r = await recentSends(["coz", "full", "dead"], V[0].addr, TOKEN, V[1].addr, 5n, 1000, rpc, 3000);
  assert.equal(r.answered, 2);
  assert.deepEqual(r.sends.map((s) => s.txid), [TX_A]);
  assert.equal((await recentSends(["dead"], V[0].addr, TOKEN, V[1].addr, 5n, 1000, rpc)).answered, 0);
});
const GAS_HASH_T = "0xd2a4cff31913016155e38e474a2c06d08be276cf";

test("hintLive: same recipient and amount, within one ValidUntilBlock window; a forged future height can't extend it", () => {
  const h = { txid: TX_A, to: V[1].hash, amount: "5", height: 100 };
  assert.equal(hintLive(h, V[1].hash, 5n, 150, 5760), true);
  assert.equal(hintLive(h, V[1].hash, 6n, 150, 5760), false);
  assert.equal(hintLive(h, V[0].hash, 5n, 150, 5760), false);
  assert.equal(hintLive(h, V[1].hash, 5n, 100 + 5761, 5760), false);
  assert.equal(hintLive({ ...h, vub: 140 }, V[1].hash, 5n, 140, 5760), true);
  assert.equal(hintLive({ ...h, vub: 140 }, V[1].hash, 5n, 141, 5760), false);
  assert.equal(hintLive({ ...h, height: 10 ** 9 }, V[1].hash, 5n, 200, 5760), true);          // clamped to now: one window
  assert.equal(hintLive({ ...h, height: null, time: 0 }, V[1].hash, 5n, null, null, 25 * 3600e3), false);   // no node: by time
  assert.equal(hintLive(null, V[1].hash, 5n, 1, 1), false);
});

test("priorSendVerdict: deleted or forged hints can't clear the way; the chain decides", () => {
  const base = { contract: TOKEN, from: V[0].hash, to: V[1].hash, rawAmount: 5n, nowMs: 10 ** 7 };
  const sendOnChain = [{ txid: TX_A, time: new Date(5) }];
  // record deleted: no hints, but the history has the send
  assert.deepEqual(priorSendVerdict({ ...base, sends: sendOnChain, answered: 1 }).kind, "sent");
  // record forged: points at another tx (HALT, different transfer) → ignored; the history still shows the real one
  const forged = { txid: TX_B, to: V[1].hash, amount: "5", st: { state: "halt", log: transferLog(V[0].hash, V[0].hash, 1) } };
  assert.equal(priorSendVerdict({ ...base, hints: [forged], sends: sendOnChain, answered: 1 }).txid, TX_A);
  // a forged hint alone only blocks (never "clear")
  assert.equal(priorSendVerdict({ ...base, hints: [{ txid: TX_B, to: V[1].hash, amount: "5", st: { state: "absent" } }], answered: 1 }).kind, "unknown");
  // the hinted tx is on chain and matches → sent; FAULTed → not this send
  const ok = { txid: TX_A, st: { state: "halt", log: transferLog(V[0].hash, V[1].hash, 5) } };
  assert.equal(priorSendVerdict({ ...base, hints: [ok], answered: 1 }).kind, "sent");
  assert.equal(priorSendVerdict({ ...base, hints: [{ txid: TX_A, st: { state: "fault", log: transferLog(V[0].hash, V[1].hash, 5, "FAULT") } }], answered: 1, poolsRead: true }).kind, "clear");
  // anything of the account's still in a mempool blocks, whatever the hints say
  assert.equal(priorSendVerdict({ ...base, pending: [TX_M], sends: sendOnChain, answered: 1 }).kind, "pending");
  // no txid from the wallet: blocks for the grace period, then "no trace, look in your wallet", never a plain "clear"
  const noTx = { txid: null, time: base.nowMs - 1000 };
  assert.equal(priorSendVerdict({ ...base, hints: [noTx], answered: 1 }).kind, "unknown");
  assert.equal(priorSendVerdict({ ...base, hints: [{ ...noTx, time: base.nowMs - NO_TXID_GRACE_MS - 1 }], answered: 1, poolsRead: true }).kind, "traceless");
  // blocks are full and the page couldn't look at the whole pool: it may be in there
  assert.equal(priorSendVerdict({ ...base, hints: [{ ...noTx, time: 0 }], answered: 1, poolsRead: false }).kind, "unknown");
  assert.equal(priorSendVerdict({ ...base, hints: [{ ...noTx, time: 0 }], answered: 0 }).kind, "unknown");
  // an older identical payment doesn't settle a newer one whose outcome is open
  const old = { sends: sendOnChain, answered: 1, poolsRead: true };
  for (const state of ["absent", "pending", "inblock", "noanswer"])
    assert.equal(priorSendVerdict({ ...base, ...old, hints: [{ txid: TX_B, known: [TX_A], st: { state } }] }).kind, "unknown", state);
  assert.equal(priorSendVerdict({ ...base, ...old, hints: [{ ...noTx, known: [TX_A] }] }).kind, "unknown");
  assert.equal(priorSendVerdict({ ...base, ...old, hints: [{ ...noTx, time: 0, known: [TX_A] }] }).kind, "traceless");
  assert.equal(priorSendVerdict({ ...base, ...old, hints: [noTx] }).kind, "unknown", "no list kept: by time");
  const both = [{ txid: TX_B, time: new Date(base.nowMs) }, ...sendOnChain];
  assert.equal(priorSendVerdict({ ...base, ...old, sends: both, hints: [{ ...noTx, known: [TX_A] }] }).txid, TX_B);
  // the list of known transfers came from a node with gaps: an old transfer missing from it is still not the new send
  assert.equal(priorSendVerdict({ ...base, ...old, hints: [{ ...noTx, known: [] }] }).kind, "unknown");
  assert.equal(priorSendVerdict({ ...base, ...old, hints: [{ ...noTx, time: base.nowMs - NO_TXID_GRACE_MS - 1, known: [] }] }).kind, "traceless");
  // sent before, but a newer one may be waiting: the page is told
  assert.equal(priorSendVerdict({ ...base, sends: sendOnChain, answered: 1, poolsRead: false }).poolsRead, false);
  // no record, and the waiting transactions weren't all looked at
  assert.equal(priorSendVerdict({ ...base, answered: 1, poolsRead: false }).kind, "busy");
  // no node gave a history: can't tell
  assert.equal(priorSendVerdict({ ...base, answered: 0 }).kind, "unchecked");
  assert.equal(priorSendVerdict({ ...base, answered: 2, poolsRead: true }).kind, "clear");
});

test("guardForks: a node not upgraded for a past hardfork counts as not answering", async () => {
  const node = (forks, count, network = 860833102) => ({ getversion: () => ({ useragent: "/Neo:x/", protocol: { network, hardforks: forks.map((name) => ({ name, blockheight: 1 })) } }), getblockcount: () => count, getstateheight: () => ({ localrootindex: count - 1, validatedrootindex: count - 2 }), x: () => "answer" });
  let asked = 0, t = 0, down = false;
  const nodes = { old: node(["Gorgon"], 15990001), early: node(["Gorgon"], 15990000), ok: node(["Gorgon", "Huyao"], 15990001), priv: node([], 5, 56753), stub: { x: () => "answer" } };
  const raw = async (url, method) => {
    if (method === "getversion") asked++;
    if (down) throw new Error("connect refused");
    if (!nodes[url][method]) throw Object.assign(new Error("unknown method"), { rpc: true });
    return nodes[url][method]();
  };
  const g = guardForks(raw, { now: () => t });
  await assert.rejects(g("old", "x", []), (e) => /not upgraded for Huyao/.test(e.message) && !e.rpc);
  for (const u of ["early", "ok", "priv", "stub"]) assert.equal(await g(u, "x", []), "answer", u);
  asked = 0; await Promise.all([g("ok", "x", []), g("ok", "x", [])]); assert.equal(asked, 0, "asked once a minute, not per call");
  nodes.early = node(["Gorgon"], 15990001); t = 60000;
  await assert.rejects(g("early", "x", []), /not upgraded/, "the chain passed the fork while the page was open");
  t = 120000; down = true; await assert.rejects(g("ok", "x", []), /refused/);
  down = false; assert.equal(await g("ok", "x", []), "answer", "back up: asked again at once");
});

test("guardForks: past a hardfork a node's state must be confirmed by the state validators (G207, G209)", async () => {
  const rpcErr = () => { throw Object.assign(new Error("Method not found"), { rpc: true }); };
  const node = (state, count = 15990500) => ({ getversion: () => ({ useragent: "/Neo:x/", protocol: { network: 860833102, hardforks: [{ name: "Huyao", blockheight: 15990000 }] } }), getblockcount: () => count, getstateheight: state, x: () => "answer" });
  const at = (own, ok) => () => ({ localrootindex: own, validatedrootindex: ok });
  const nodes = { good: node(at(15990499, 15990498)), lag20: node(at(15990499, 15990479)), stuck: node(at(15990499, 15990478)), never: node(at(15990499, null)),
    none: node(rpcErr), justPast: node(at(15990000, 15989998), 15990001), before: node(rpcErr, 15990000), flaky: node(() => { throw new Error("timeout"); }) };
  let t = 0;
  const g = guardForks(async (url, method) => nodes[url][method](), { now: () => t });
  for (const u of ["good", "lag20", "justPast", "before"]) assert.equal(await g(u, "x", []), "answer", u);
  for (const u of ["stuck", "never"]) await assert.rejects(g(u, "x", []), (e) => /not confirmed by the state validators/.test(e.message) && !e.rpc, u);
  await assert.rejects(g("none", "x", []), (e) => /no getstateheight/.test(e.message) && !e.rpc);
  await assert.rejects(g("flaky", "x", []), /timeout/);
  nodes.good.getstateheight = at(15990530, 15990498); t = 60000;
  await assert.rejects(g("good", "x", []), /after block 15990498/, "goes wrong while the page is open");
});
