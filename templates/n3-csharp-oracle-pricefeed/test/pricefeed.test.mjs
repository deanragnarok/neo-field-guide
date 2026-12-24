// node --test pricefeed.test.mjs   (Node ≥ 20, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeState, feedStatus, codeText, intOf, requestInvocation, requestSigners, feedEvents, RETRY_AFTER_BLOCKS } from "../web/pricefeed.js";
import { guardForks, FEE_PROBE_VERIFICATION, FEE_PROBE_ACCOUNT, walletScript, feeProbeTx, feeSummary } from "../web/n3.js";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";

const I = (v) => ({ type: "Integer", value: String(v) });
const st = (price, updated, lastCode, nonce, at) => decodeState({ type: "Array", value: [I(price), I(updated), I(8), I(lastCode), I(nonce), I(at)] });
const C = "0x1111111111111111111111111111111111111111";

test("intOf handles Integer, Any (missing storage), ByteString little-endian", () => {
  assert.equal(intOf(I("123456789012345678901")), 123456789012345678901n);
  assert.equal(intOf({ type: "Any" }), 0n);
  assert.equal(intOf({ type: "ByteString", value: btoa(String.fromCharCode(0x00, 0x01)) }), 256n);
  assert.equal(intOf({ type: "ByteString", value: btoa(String.fromCharCode(0xff)) }), -1n);
});

test("decodeState + feedStatus: nothing yet, ok, failed, pending, retry", () => {
  assert.equal(feedStatus(st(0, 0, 0, 0, 0), 10).kind, "none");
  const ok = feedStatus(st(1234500000, 42, 0, 0, 0), 50);
  assert.equal(ok.kind, "ok"); assert.equal(ok.price, "12.345"); assert.ok(ok.canRequest);
  const failed = feedStatus(st(1234500000, 42, 256, 0, 0), 50);
  assert.equal(failed.kind, "failed"); assert.match(failed.text, /unusable result.*\(256\)/); assert.equal(failed.price, "12.345");
  // pending since block 100 (CurrentIndex when the request ran): retry must land in block ≥ 106
  const p = feedStatus(st(0, 0, 0, 3, 100), 105);
  assert.equal(p.kind, "pending"); assert.equal(p.canRequest, false); assert.equal(p.retryAt, 100 + RETRY_AFTER_BLOCKS + 1);
  assert.equal(feedStatus(st(0, 0, 0, 3, 100), 106).canRequest, true);
});

test("oracle codes are named, the contract's 256 too", () => {
  assert.equal(codeText(0x14), "NotFound (20)");
  assert.equal(codeText(0xff), "Error (255)");
  assert.equal(codeText(7), "unknown code (7)");
});

test("requestPrice invocation has no abortOnFail (void method, G129) and a CalledByEntry signer", () => {
  const inv = requestInvocation(C.slice(2));
  assert.deepEqual(inv, { hash: C, operation: "requestPrice", args: [] });
  assert.equal("abortOnFail" in inv, false);
  assert.deepEqual(requestSigners(C), [{ account: C, scopes: "CalledByEntry" }]);
});

test("feedEvents picks this contract's events", () => {
  const log = { executions: [{ notifications: [
    { contract: C, eventname: "Requested", state: { type: "Array", value: [I(4), I(77)] } },
    { contract: "0xfe924b7cfe89ddd271abaf7210a80a7e11178758", eventname: "OracleRequest", state: { type: "Array", value: [] } },
  ] }] };
  assert.deepEqual(feedEvents(log, C), [{ name: "Requested", values: [4n, 77n] }]);
});

// ---------- fee preview (G182): same helpers and tests as templates/n3-dapp-nep17 ----------
test("fee probe signer: its script hash is the hash of its verification script (CheckSig of the P-256 generator)", () => {
  const v = Buffer.from(FEE_PROBE_VERIFICATION, "base64");
  assert.equal(v.toString("hex"), "0c21036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964156e7b327");
  const h = createHash("ripemd160").update(createHash("sha256").update(v).digest()).digest();
  assert.equal("0x" + Buffer.from(h).reverse().toString("hex"), FEE_PROBE_ACCOUNT);
});

test("feeProbeTx: byte-identical to the transaction the nodes priced", () => {
  const script = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 10));
  const tx = Buffer.from(feeProbeTx(script.toString("base64")), "base64");
  assert.equal(tx.length, 394);
  assert.equal(createHash("sha256").update(tx).digest("hex"), "c593033f4563e657dc544163b3e928cd3d5462e86dcba5672e050bedc9ef3bba");
  const small = Buffer.from(feeProbeTx("aGVsbG8="), "base64");   // 5-byte script: the signed tx is 158 bytes + the script
  assert.equal(small.length + 66, 158 + 5);
});

test("walletScript: requestPrice has no abortOnFail, so no ASSERT is appended", () => {
  assert.equal(Buffer.from(walletScript(["AQI="], [requestInvocation(C)]), "base64").toString("hex"), "0102");
  assert.equal(Buffer.from(walletScript(["AQI=", "Aw=="], [{ abortOnFail: true }, {}]), "base64").toString("hex"), "0102" + "39" + "03");
});

test("feeSummary: the oracle GAS in the system fee is shown; a FAULTing test run is refused", () => {
  const ok = feeSummary({ state: "HALT", gasconsumed: "158600000" }, "270000");
  assert.equal(ok.ok, true); assert.equal(ok.total, 158870000n);
  assert.match(ok.text, /^Fee about 1\.5887 GAS \(system 1\.586 \+ network 0\.0027\)/);
  const bad = feeSummary({ state: "FAULT", gasconsumed: "1000", exception: "request pending" }, "270000");
  assert.equal(bad.ok, false); assert.match(bad.text, /test run fails \(request pending\).*Not sending/);
});

test("n3.js fee-preview section is identical to templates/n3-dapp-nep17/web/nep17.js (when both are present)", (t) => {
  const here = new URL("../web/n3.js", import.meta.url), there = new URL("../../n3-dapp-nep17/web/nep17.js", import.meta.url);
  if (!existsSync(there)) return t.skip("n3-dapp-nep17 not next to this template");
  const section = (u) => readFileSync(u, "utf8").split("// ---------- fee preview before the wallet opens (G182)")[1];
  assert.ok(section(here)); assert.equal(section(here), section(there));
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
