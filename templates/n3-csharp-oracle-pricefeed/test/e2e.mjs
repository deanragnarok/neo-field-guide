// End-to-end test of web/ on a NeoGo privnet with its oracle service on, without a browser extension.
// The PriceFeed under test was compiled with Url = https://127.0.0.1:<PRICE_PORT>/price (NeoGo's oracle only
// fetches https:// and neofs:, http:// gets ProtocolNotSupported); this process serves
// that URL and decides what the oracle gets (a price, junk, 404, a hang). A mock NEP-21 provider shaped like
// NeoLine 5.9.10 forwards to Node, which signs with neon-dappkit (NeoGo's public privnet test wallet).
// The page reads through two RPC proxies served here (config.rpc = [rpc-a, rpc-b]) so the test can take a node down
// mid-session (G181), hide app logs from both (outcome unknown) or turn a test run into a FAULT (G182).
// The node trusts the throwaway cert through SSL_CERT_FILE. Usage:
//   NEO_WALLET_PASSWORD=… PRICE_PORT=… PRICE_TLS_DIR=<dir with key.pem cert.pem> node e2e.mjs <rpc> <nep6 wallet> <owner address> <contract> <other address>
//   Local chains only.
import http from "node:http";
import https from "node:https";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { NeonInvoker } from "@cityofzion/neon-dappkit";
import { wallet, rpc as neonRpc } from "@cityofzion/neon-js";

const [RPC, WALLET, OWNER, CONTRACT, OTHER] = process.argv.slice(2);
const PRICE_PORT = Number(process.env.PRICE_PORT);
if (!OTHER || !PRICE_PORT) { console.error("usage: PRICE_PORT=… node e2e.mjs <rpc> <wallet.json> <owner> <contract> <other>"); process.exit(2); }
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(RPC)) { console.error("local RPC only"); process.exit(2); }
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, "..", "web");
const OUT = process.env.E2E_OUT ?? HERE;

let failed = 0;
const pass = (m) => console.log(`  ✅ ${m}`);
const fail = (m) => { console.log(`  ❌ ${m}`); failed = 1; };
const check = (cond, m, extra = "") => (cond ? pass(m) : fail(`${m}${extra ? " — " + extra : ""}`));

// ---------- chain + signer ----------
const rpcClient = new neonRpc.RPCClient(RPC);
const MAGIC = (await rpcClient.getVersion()).protocol.network;
const nep6 = JSON.parse(await fs.readFile(WALLET, "utf8"));
const account = new wallet.Account(nep6.accounts.find((a) => a.address === OWNER).key);
await account.decrypt(process.env.NEO_WALLET_PASSWORD ?? "");   // public test wallet; never printed
const invoker = await NeonInvoker.init({ rpcAddress: RPC, account });
const hashNo0x = (addr) => wallet.getScriptHashFromAddress(addr);

// ---------- the price server the oracle fetches ----------
const P = { mode: "ok", body: { symbol: "NEOUSDT", price: "12.34500000" }, hits: 0 };
const TLS = process.env.PRICE_TLS_DIR;
const priceServer = https.createServer({ key: await fs.readFile(path.join(TLS, "key.pem")), cert: await fs.readFile(path.join(TLS, "cert.pem")) }, (req, res) => {
  P.hits++;
  if (P.mode === "404") { res.writeHead(404, { "content-type": "application/json" }); return res.end("{}"); }
  if (P.mode === "hang") return;          // never answers: the oracle node gives up (RequestTimeout 5 s)
  res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(P.body));
});
await new Promise((r) => priceServer.listen(PRICE_PORT, "127.0.0.1", r));

// ---------- mock NEP-21 wallet ----------
const W = { mode: "sign", network: MAGIC, address: OTHER, sent: [] };
const handlers = {
  async getAccounts() { return [{ hash: hashNo0x(W.address), address: W.address, label: "privnet test" }]; },
  async invoke(invocations, signers, options) {
    // the fee the page showed when it opened the wallet (G182)
    const fee = await page.$eval("#fee", (e) => ({ text: e.textContent, system: e.dataset.system, network: e.dataset.network }));
    W.sent.push({ invocations, signers, fee, options, height: await rpcClient.getBlockCount() });
    if (W.mode === "cancel") throw { code: 10006, message: "CANCELED" };
    let txid;
    try {
      txid = await invoker.invokeFunction({
        invocations: invocations.map((i) => ({ scriptHash: i.hash, operation: i.operation, args: i.args, abortOnFail: i.abortOnFail })),
        signers: signers.map((s) => ({ scopes: s.scopes })),
      });
    } catch (e) { throw { code: 10004, message: e?.message ?? String(e) }; }
    // "lost": the wallet sends the transaction, then its answer never reaches the page
    if (W.mode === "lost") { W.lostTx = txid; throw { code: 10000, message: "request timed out" }; }
    return txid;
  },
};

// ---------- RPC proxies (the page's config.rpc) ----------
const R = { down: { a: false, b: false }, hits: { a: 0, b: 0 }, noLog: false, faultTest: false };
async function proxy(name, req, res) {
  let body = ""; for await (const c of req) body += c;
  const method = JSON.parse(body).method;
  if (R.down[name] || (R.noLog && method === "getapplicationlog")) { res.writeHead(503); return res.end(); }
  R.hits[name]++;
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body })).json();
  if (R.faultTest && method === "invokescript" && r.result) Object.assign(r.result, { state: "FAULT", exception: "e2e: forced FAULT" });
  res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(r));
}

// ---------- static server ----------
const config = { network: MAGIC, contract: CONTRACT, rpc: null, symbol: "NEO/USDT (e2e)", waitSeconds: 9 };
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  if (p === "/rpc-a" || p === "/rpc-b") return proxy(p.slice(-1), req, res);
  if (p === "/config.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(config)); }
  try {
    const file = path.join(WEB, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    const data = await fs.readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PAGE = `http://127.0.0.1:${server.address().port}/`;
config.rpc = [PAGE + "rpc-a", PAGE + "rpc-b"];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 1000 } });
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));
await page.exposeFunction("__mockWallet", async (method, args) => {
  try { return { ok: await handlers[method](...args) }; } catch (e) { return { err: e }; }
});
await page.exposeFunction("__mockNetwork", () => W.network);
await page.addInitScript(() => {
  const listeners = {};
  const fwd = (m) => async (...a) => { const r = await window.__mockWallet(m, a); if (r.err) throw r.err; return r.ok; };
  const provider = {
    name: "MockWallet", version: "0.0.1", dapiVersion: "1.0", compatibility: ["NEP-17", "NEP-21"], network: 0,
    getAccounts: fwd("getAccounts"), invoke: fwd("invoke"),
    on(ev, cb) { (listeners[ev] ??= []).push(cb); },
    async __emit(ev) { this.network = await window.__mockNetwork(); for (const cb of listeners[ev] ?? []) await cb({ detail: {} }); },
  };
  window.__mock = provider;
  const announce = async () => { provider.network = await window.__mockNetwork(); window.dispatchEvent(new CustomEvent("Neo.DapiProvider.ready", { detail: { provider } })); };
  window.addEventListener("Neo.DapiProvider.request", announce);
  window.addEventListener("DOMContentLoaded", announce);
});

const status = async () => ({ text: await page.textContent("#status"), state: await page.getAttribute("#status", "data-state") });
const waitStatus = async (states, timeout = 150000, re = null) => {
  await page.waitForFunction(([s, r]) => s.includes(document.getElementById("status").dataset.state)
    && (!r || new RegExp(r).test(document.getElementById("status").textContent)), [states, re?.source ?? null], { timeout });
  return status();
};
const text = (id) => page.textContent(`#${id}`);
const shot = (name) => page.screenshot({ path: path.join(OUT, `e2e-${name}.png`), fullPage: true });

async function requestAndWait(label) {
  const before = W.sent.length;
  await page.click("#request");
  if (R.down.a || R.down.b) {   // only one of two nodes shows its waiting transactions: a warning first (G216)
    const w = await waitStatus(["prior"], 20000);
    check(/Couldn't look at every transaction/.test(w.text) && W.sent.length === before, `${label}: a node is down → a warning, no wallet request on the first press`, w.text);
    await page.click("#request");
  }
  await waitStatus(["pending"], 20000);     // the previous request's final message is still showing until then
  const s = await waitStatus(["ok", "error"], 150000, /Done|answered with an error|failed|No answer|Couldn't/);
  check(W.sent.length === before + 1, `${label}: one wallet request`);
  return s;
}

try {
  console.log("== e2e: page", PAGE, "| magic", MAGIC, "| contract", CONTRACT, "| price URL port", PRICE_PORT);
  await page.goto(PAGE);
  await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 15000 });
  check(await text("price") === "–" && /No price yet/.test(await text("feedState")), "no wallet: page reads state() through the RPC: 'No price yet'", await text("feedState"));
  check(await text("owner") === OWNER, "owner() shown as the deployer's address", await text("owner"));
  check(await page.isHidden("#ownerBox"), "owner box hidden without a wallet");
  check(R.hits.a > 0 && R.hits.b === 0, "rpc list: the first node serves while it's up", JSON.stringify(R.hits));

  // Non-owner connects
  await page.click("#connect");
  let s = await waitStatus(["ok", "error"], 10000);
  check(/Only the owner/.test(s.text) && await page.isHidden("#ownerBox"), "non-owner connected: told only the owner can request, no button", s.text);

  // Owner (accountchanged)
  W.address = OWNER;
  await page.evaluate(() => window.__mock.__emit("accountchanged"));
  s = await waitStatus(["ok"], 10000, /owner/);
  check(await page.isVisible("#ownerBox") && !(await page.isDisabled("#request")), "accountchanged to the owner → Request button enabled", s.text);

  // Network guard
  W.network = 860833102;
  await page.evaluate(() => window.__mock.__emit("networkchanged"));
  s = await waitStatus(["error"], 10000);
  check(/switch it to/.test(s.text) && await page.isDisabled("#request"), "wallet on MainNet → refused, Request disabled", s.text);
  W.network = MAGIC;
  await page.evaluate(() => window.__mock.__emit("networkchanged"));
  await waitStatus(["ok"], 10000);
  check(!(await page.isDisabled("#request")), "network back → Request enabled");

  // Fee preview before the wallet opens (G182): test run with the owner as signer + network fee via a stand-in signer.
  await page.waitForFunction(() => document.getElementById("fee").dataset.network, null, { timeout: 20000 }).catch(() => {});
  const feeShown = await page.$eval("#fee", (e) => ({ text: e.textContent, system: e.dataset.system }));
  check(/^Fee about [\d.]+ GAS \(system [\d.]+ \+ network [\d.]+\)/.test(feeShown.text) && BigInt(feeShown.system ?? 0) > 150000000n,
    "fee preview shown before the wallet opens, system fee includes the oracle GAS (> 1.5 GAS)", feeShown.text);

  // A test run that FAULTs → refused, the wallet isn't asked
  R.faultTest = true;
  let sentBefore = W.sent.length;
  await page.click("#request");
  s = await waitStatus(["error"], 20000, /test run fails/);
  check(/test run fails \(e2e: forced FAULT\).*Not sending/.test(s.text) && W.sent.length === sentBefore, "test run FAULTs → 'not sending', wallet not asked", s.text);
  R.faultTest = false;

  // Cancel
  W.mode = "cancel";
  await page.click("#request");
  s = await waitStatus(["idle", "error"], 20000, /Cancel|rror/);
  check(s.state === "idle" && s.text === "Cancelled in the wallet.", "cancel in the wallet (10006) → quiet message", s.text);
  W.mode = "sign";

  // 1. A real price
  const hits0 = P.hits;
  s = await requestAndWait("price 12.345");
  check(s.state === "ok" && /Done: request #1 answered, price 12\.345/.test(s.text), "request → Requested event → oracle fetched → price 12.345 shown", s.text);
  check(P.hits > hits0, `the oracle node fetched the price URL (${P.hits - hits0} hit(s))`);
  check(await text("price") === "12.345" && /Success \(0\)/.test(await text("lastCode")) && /^block \d+ · /.test(await text("updated")), "price, Success, update block + time shown", `${await text("updated")} | ${await text("lastCode")}`);
  const req = W.sent.at(-1), price1Fee = req.fee;
  check(req.invocations[0].operation === "requestPrice" && !req.invocations[0].abortOnFail && req.signers[0].scopes === "CalledByEntry",
    "wallet got requestPrice, no abortOnFail (void, G129), CalledByEntry", JSON.stringify(req));
  await shot("price");

  // On chain: the request tx
  // find the last tx sent by the owner that calls requestPrice
  let found = null;
  for (let i = Number(await rpcClient.getBlockCount()) - 1; i >= 0 && !found; i--) {
    const b = await rpcClient.getBlock(i, true);
    for (const t of b.tx) if (Buffer.from(t.script, "base64").includes(Buffer.from("requestPrice"))) { found = t; break; }
  }
  if (found) {
    const script = Buffer.from(found.script, "base64");
    const log = await rpcClient.getApplicationLog(found.hash);
    check(found.signers[0].scopes === "CalledByEntry" && script.at(-1) !== 0x39 && log.executions[0].vmstate === "HALT",
      "on chain: request tx HALT, CalledByEntry, no trailing ASSERT", `${found.signers[0].scopes} last op 0x${script.at(-1).toString(16)}`);
    check(String(found.sysfee) === price1Fee.system && String(found.netfee) === price1Fee.network,
      `fee preview equals the sent tx: system ${price1Fee.system} + network ${price1Fee.network} datoshi`, `tx ${found.sysfee} + ${found.netfee}`);
    console.log(`    request tx ${found.hash}: sysfee ${Number(found.sysfee) / 1e8} + netfee ${Number(found.netfee) / 1e8} GAS (0.5 oracle fee + 1 GAS gasForResponse in sysfee)`);
  } else fail("request tx not found on chain");

  // RPC failover mid-session (G181): the first node answers 503 from now on
  R.down.a = true;
  const hitsB = R.hits.b;
  await page.click("#refresh");
  await new Promise((r) => setTimeout(r, 2000));
  s = await status();
  check(R.hits.b > hitsB && !/Couldn't read/.test(s.text) && await text("price") === "12.345", "first node down mid-session (503) → reads go to the second node", `${JSON.stringify(R.hits)} ${s.text}`);

  // 2. Junk from the server → the contract's 256 (whole flow on the second node)
  P.body = { symbol: "NEOUSDT", price: "-1" };
  s = await requestAndWait("bad value");
  check(s.state === "error" && /answered with an error: unusable result.*\(256\)/.test(s.text), "server sends -1 → 'unusable result (256)', old price kept", s.text);
  check(await text("price") === "12.345" && await page.getAttribute("#feedState", "data-kind") === "failed", "price 12.345 still shown, state 'failed'");
  await shot("failed");

  // 3. 404 → NotFound
  P.mode = "404";
  s = await requestAndWait("404");
  check(/answered with an error: NotFound \(20\)/.test(s.text), "server 404 → NotFound (20)", s.text);

  // 4. Server hangs → pending state visible, then the oracle gives up
  P.mode = "hang";
  await page.click("#request");
  await waitStatus(["prior"], 20000);      // node a is still down: a warning first
  await page.click("#request");
  await waitStatus(["pending"], 20000);
  await page.waitForFunction(() => document.getElementById("feedState").dataset.kind === "pending", null, { timeout: 30000 });
  check(/Waiting for the oracle/.test(await text("feedState")) && /^#\d+ since block \d+$/.test(await text("pending")) && await page.isDisabled("#request"),
    "while the oracle waits: 'Waiting for the oracle', pending #n, Request disabled", `${await text("feedState")} | ${await text("pending")}`);
  await shot("pending");
  s = await waitStatus(["ok", "error"], 150000, /answered|No answer|Done/);
  check(/answered with an error: (Error \(255\)|Timeout \(22\))/.test(s.text), "server never answers → oracle node answers with an error code (NeoGo: Error, G132)", s.text);

  // 5. A number, not a string
  P.mode = "ok"; P.body = { symbol: "NEOUSDT", price: 12.5 };
  s = await requestAndWait("12.5 number");
  check(s.state === "ok" && await text("price") === "12.5" && /Success/.test(await text("lastCode")), "JSON number 12.5 → price 12.5 (text parser, G77)", s.text);

  // 6. No node shows the app log after sending → outcome unknown, Request disabled; the contract's state then shows
  // the request went through (G181). config.waitSeconds = 9 here (default 60).
  R.down.a = false; R.noLog = true;
  sentBefore = W.sent.length;
  await page.click("#request");
  s = await waitStatus(["unknown"], 120000);
  check(W.sent.length === sentBefore + 1 && /^Outcome unknown: don't send again until the tx's ValidUntilBlock \(\d+\) has passed; tx 0x[0-9a-f]{64}$/.test(s.text),
    "no app log within the wait → 'Outcome unknown' with ValidUntilBlock and tx, not 'failed'", s.text);
  check(await page.isDisabled("#request"), "outcome unknown → Request disabled");
  await shot("unknown");
  await page.reload();
  s = await waitStatus(["ok", "unknown"], 20000, /went through|Outcome unknown/);   // on load, before any wallet
  check(/^Your earlier request went through: the contract's state changed/.test(s.text),
    "after a reload, logs still hidden: the contract's state shows the request went through (hint kept across the reload)", s.text);
  await page.click("#connect");
  R.noLog = false;
  const realTimer = async () => { await page.click("#refresh"); await page.waitForTimeout(500); };

  // 7. The wallet sends but its answer is lost; then another site on the same origin deletes or forges the record (G177).
  const lostRequest = async () => {
    for (let i = 0; i < 60; i++) { await realTimer(); if (!(await page.isDisabled("#request"))) break; await page.waitForTimeout(1000); }   // answered, retry allowed
    W.mode = "lost"; const before = W.sent.length;
    await page.click("#request");
    const st = await waitStatus(["unknown", "error", "ok"], 30000, /Outcome unknown|failed|went through|Couldn't/);
    W.mode = "sign";
    check(W.sent.length === before + 1 && /^Outcome unknown: the wallet gave no transaction id/.test(st.text) && await page.isDisabled("#request"),
      "wallet sent but its answer was lost → 'outcome unknown', Request disabled", st.text);
    for (let i = 0; i < 30; i++) { try { const l = await rpcClient.getApplicationLog(W.lostTx); return { log: l, nonce: BigInt(l.executions[0].notifications.find((n) => n.eventname === "Requested").state.value[0].value) }; } catch { await page.waitForTimeout(1000); } }
    throw new Error("lost request never landed");
  };
  const chainShows = async (nonce) => {   // the page shows the lost request: pending with its nonce, or answered (no pending, Request then allowed by the contract)
    const pend = await text("pending");
    return pend.startsWith(`#${nonce} `) ? (await page.isDisabled("#request")) : pend === "none";
  };
  const reloadConnect = async () => {
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 15000 });
    await page.click("#connect");
    await page.waitForTimeout(1500);
    return status();
  };
  let lost = await lostRequest();
  await page.evaluate(() => localStorage.clear());
  s = await reloadConnect();
  check(s.state !== "error" && !/You can request again/.test(s.text) && await chainShows(lost.nonce),
    `record deleted + reload → the page shows the chain's state (request #${lost.nonce}), no invitation to request again`, `${s.text} | pending ${await text("pending")}`);

  lost = await lostRequest();
  const fake = "0x" + "ab".repeat(32);
  await page.evaluate(([k, v]) => { localStorage.clear(); localStorage.setItem(k, JSON.stringify(v)); },
    [`n3-oracle-pricefeed:${MAGIC}:${CONTRACT.toLowerCase()}:unknown`, { txid: fake, vub: 1, height: 0, time: 0, snap: null }]);
  s = await reloadConnect();
  check(await chainShows(lost.nonce), `record forged (a fake tx long expired) + reload → Request follows the chain's state (request #${lost.nonce})`, `${s.text} | pending ${await text("pending")}`);

  // 8. A request that never lands (G216): only nodes that are past its last valid block and don't know it unlock the page.
  const ask = W.sent.at(-1);
  check(ask.options?.validUntilBlock > ask.height + 30 && ask.options.validUntilBlock <= ask.height + 41, "the wallet is asked for a lifetime of about 40 blocks", JSON.stringify(ask.options));
  const ghost = { txid: "0x" + "cd".repeat(32), vub: await rpcClient.getBlockCount() - 1, height: 1, time: Date.now(), snap: null };
  const plant = (h) => page.evaluate(([k, v]) => { localStorage.clear(); localStorage.setItem(k, JSON.stringify(v)); }, [`n3-oracle-pricefeed:${MAGIC}:${CONTRACT.toLowerCase()}:unknown`, h]);
  await plant(ghost); R.down.b = true;
  s = await reloadConnect();
  check(s.state === "unknown" && /Outcome unknown/.test(s.text), "last valid block passed, but one of the two nodes doesn't answer → still blocked", s.text);
  R.down.b = false;
  await page.click("#refresh");
  s = await waitStatus(["idle"], 20000, /never will be/);
  check(s.text.includes(`(${ghost.vub})`), "both nodes are past it and don't know it → 'never will be', can request again", s.text);
  await plant({ ...ghost, vub: null });
  s = await reloadConnect();
  check(s.state === "unknown", "its last valid block was never seen → the network's maximum counts, still blocked", s.text);

  const real = consoleErrors.filter((e) => !/Failed to load resource/.test(e));
  check(real.length === 0, "no console errors", real.join(" | "));
} catch (e) {
  fail(`e2e crashed: ${e?.stack ?? e}`);
  await shot("failure").catch(() => {});
} finally {
  await browser.close(); server.close(); priceServer.close(); priceServer.closeAllConnections?.();
}
console.log(failed ? "E2E: FAILED" : "E2E: ALL PASSED");
process.exit(failed);
