// node --test claim.test.mjs   (needs npm install for viem; keys are Anvil's published dev accounts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { recoverPublicKey, hashMessage } from "viem";
import { mnemonicToAccount, publicKeyToAddress } from "viem/accounts";
import { claimText, checkSignature, claimInvocation, claimSigners, fullAmount, evmHex, reason } from "../web/claim.js";
import { createRelayer, parseClaim, signingContext } from "../relayer/relayer.mjs";

const viem = { recoverPublicKey, hashMessage, publicKeyToAddress };
const dev = (i) => mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i });   // Anvil's public dev phrase
const CONTRACT = "0x" + "11".repeat(20), TO = "0xd2a4cff31913016155e38e474a2c06d08be276cf";
const base = { amount: 1000000000n, decimals: 8, symbol: "GAS", site: "claim.example.org", recipient: TO, token: TO, contract: CONTRACT, network: 894710606, evm: dev(0).address, validUntil: 1767200000000 };
const signed = async (i = 0, over = {}) => {
  const c = { ...base, evm: dev(i).address, ...over }, text = await claimText(c);
  return { evm: evmHex(c.evm), recipient: c.recipient, validUntil: c.validUntil, ...(await checkSignature({ text, evm: c.evm, signature: await dev(i).signMessage({ message: text }) }, viem)) };
};

test("amounts keep every decimal", () => {
  assert.equal(fullAmount(1n, 8), "0.00000001");
  assert.equal(fullAmount(1050000000n, 8), "10.50000000");
  assert.equal(fullAmount(7n, 0), "7");
});

test("text", async () => {
  assert.equal(await claimText(base), "Claim 10.00000000 GAS on Neo N3\nOnly sign this on claim.example.org and only if the address after \"To:\" is yours.\n\nTo: NepwUjd9GhqgNkrfXaxj9mmsFhFzGoFuWM\nToken: NepwUjd9GhqgNkrfXaxj9mmsFhFzGoFuWM\n"
    + "Claim contract: NMUD7q5tYaFtw4w4hXk3feupGSGnv9jcrQ\nNeo N3 network: 894710606\nFor: 0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266\nValid until (ms since 1970, UTC): 1767200000000");
});

test("signature: key recovered; another account or a contract wallet's answer is refused", async () => {
  const c = await signed();
  assert.match(c.publicKey, /^0x[0-9a-f]{128}$/);
  const text = await claimText(base);
  await assert.rejects(checkSignature({ text, evm: base.evm, signature: await dev(1).signMessage({ message: text }) }, viem), /Smart contract wallets/);
  await assert.rejects(checkSignature({ text, evm: base.evm, signature: "0x" + "ab".repeat(200) }, viem), /Smart contract wallets/);
});

test("the Ethereum address goes in as bytes in Ethereum's order, never as a Hash160", async () => {
  const inv = claimInvocation(CONTRACT, await signed());
  assert.deepEqual(inv.args.map((a) => a.type), ["ByteArray", "Hash160", "Integer", "ByteArray", "ByteArray"]);
  assert.equal(Buffer.from(inv.args[0].value, "base64").toString("hex"), "f39fd6e51aad88f6f4ce6ab8827279cfffb92266");
  assert.equal("abortOnFail" in inv, false);
  assert.equal(claimSigners(CONTRACT)[0].scopes, "None");
});

test("contract errors in plain words", () => {
  assert.match(reason("ABORTMSG is executed. Reason: already claimed"), /has already claimed/);
  assert.match(reason("odd"), /refused: odd/);
});

// ---------- relayer ----------
const OK = { state: "HALT", gasconsumed: "300000", script: "EUA=" };
function setup(over = {}) {
  const w = { sent: [], time: 1e12, run: OK, contracts: new Set(), ...over };
  const rpc = async (method, params) => {
    if (method === "getcontractstate") { if (w.contracts.has(params[0])) return { id: 1 }; throw Object.assign(new Error("x"), { rpc: true, code: w.stateError ?? -102 }); }
    if (method === "calculatenetworkfee") return { networkfee: "10000" };
    if (method === "getblockcount") return 1000;
    if (method === "getversion") return { protocol: { network: 5 } };
    w.signers = params[3];
    return w.run;
  };
  const sign = async (ctx) => { if (w.fail) throw new Error("boom"); w.sent.push(ctx); };
  w.claim = createRelayer({ contract: CONTRACT, relayer: TO, rpc, sign, now: () => w.time, ...over.opts });
  return w;
}
const refused = (p, re, status) => assert.rejects(p, (e) => re.test(e.message) && (!status || e.status === status));

test("relayer sends a good claim once; asking again returns the same transaction", async () => {
  const w = setup(), c = await signed();
  const [a, b] = await Promise.all([w.claim(c), w.claim(c)]);
  assert.equal(a.txid, b.txid);
  assert.equal(w.sent.length, 1);
  assert.equal(w.signers[0].scopes, "None");
  assert.equal(w.sent[0].hash, a.txid);
  const tx = Buffer.from(w.sent[0].data, "base64");      // the fees that are really charged
  assert.deepEqual([tx.readBigInt64LE(5), tx.readBigInt64LE(13), tx.readUInt32LE(21), tx[46], w.sent[0].network], [300000n, 10000n, 1020, 0, 5]);
  await refused(w.claim(await signed(0, { validUntil: base.validUntil + 1 })), /just sent/);
});

test("relayer never pays for a failing or dear test run, or for a contract as recipient", async () => {
  const c = await signed();
  await refused(setup({ run: { state: "FAULT", exception: "already claimed", gasconsumed: "1" } }).claim(c), /already claimed/, 409);
  await refused(setup({ run: { state: "HALT", gasconsumed: "4990001", script: "EUA=" } }).claim(c), /costs more/, 409);
  const w = setup({ contracts: new Set([TO]) });
  await refused(w.claim(c), /contracts/, 409);
  assert.equal(w.sent.length, 0);
});

test("relayer refuses when a node can't say whether the recipient is a contract", async () => {
  for (const code of [-32603, -32601, 429]) {
    const w = setup({ stateError: code });
    await assert.rejects(w.claim(await signed()));
    assert.equal(w.sent.length, 0, String(code));
  }
});

test("signing context: same bytes and id as neon-js", async () => {
  const { tx, u } = (await import("@cityofzion/neon-js")).default;
  const ctx = signingContext({ script: "EUA=", relayer: TO, network: 5, sysfee: 687605, netfee: 9951, vub: 77, nonce: 123 });
  const t = new tx.Transaction({ nonce: 123, systemFee: u.BigInteger.fromNumber(687605), networkFee: u.BigInteger.fromNumber(9951), validUntilBlock: 77, script: "1140", signers: [{ account: TO.slice(2), scopes: "None" }] });
  assert.equal(Buffer.from(ctx.data, "base64").toString("hex"), t.serialize(false));
  assert.equal(ctx.hash, "0x" + t.hash());
});

test("relayer stops after three tries per address (each may have cost a fee), and per hour in total", async () => {
  const w = setup({ fail: true }), c = await signed();
  for (let i = 0; i < 3; i++) { await refused(w.claim(c), /boom/); w.time += 91_000; }
  await refused(w.claim(c), /Too many tries/, 429);
  w.time += 864e5; w.fail = false;
  assert.ok((await w.claim(c)).txid);
  const h = setup({ opts: { maxPerHour: 2 } });
  await h.claim(await signed(1)); await h.claim(await signed(2));
  await refused(h.claim(await signed(3)), /busy/, 503);
});

test("relayer refuses malformed input before asking a node", async () => {
  const c = await signed();
  for (const bad of [null, {}, { ...c, evm: "0x12" }, { ...c, recipient: "--force" }, { ...c, validUntil: "1; rm" }, { ...c, signature: c.signature + "00" }, { ...c, publicKey: "0x" + "g".repeat(128) }])
    assert.throws(() => parseClaim(bad), /malformed/);
});

test("n3.js is the same file as in templates/n3-dapp-nep17", { skip: !existsSync(new URL("../../n3-dapp-nep17/web/nep17.js", import.meta.url)) }, () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.equal(read("../web/n3.js"), read("../../n3-dapp-nep17/web/nep17.js"));
});
