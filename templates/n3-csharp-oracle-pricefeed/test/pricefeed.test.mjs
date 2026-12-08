// node --test pricefeed.test.mjs   (Node ≥ 20, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeState, feedStatus, codeText, intOf, requestInvocation, requestSigners, feedEvents, RETRY_AFTER_BLOCKS } from "../web/pricefeed.js";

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
