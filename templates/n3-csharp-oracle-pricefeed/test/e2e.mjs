// End-to-end test of web/ on a NeoGo privnet with its oracle service on, without a browser extension.
// The PriceFeed under test was compiled with Url = https://127.0.0.1:<PRICE_PORT>/price (NeoGo's oracle only
// fetches https:// and neofs:, http:// gets ProtocolNotSupported); this process serves
// that URL and decides what the oracle gets (a price, junk, 404, a hang). A mock NEP-21 provider shaped like
// NeoLine 5.9.10 forwards to Node, which signs with neon-dappkit (NeoGo's public privnet test wallet).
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
  async invoke(invocations, signers) {
    W.sent.push({ invocations, signers });
    if (W.mode === "cancel") throw { code: 10006, message: "CANCELED" };
    try {
      return await invoker.invokeFunction({
        invocations: invocations.map((i) => ({ scriptHash: i.hash, operation: i.operation, args: i.args, abortOnFail: i.abortOnFail })),
        signers: signers.map((s) => ({ scopes: s.scopes })),
      });
    } catch (e) { throw { code: 10004, message: e?.message ?? String(e) }; }
  },
};

// ---------- static server ----------
const config = { network: MAGIC, contract: CONTRACT, rpc: RPC, symbol: "NEO/USDT (e2e)" };
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  if (p === "/config.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(config)); }
  try {
    const file = path.join(WEB, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    const data = await fs.readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PAGE = `http://127.0.0.1:${server.address().port}/`;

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
  const req = W.sent.at(-1);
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
    console.log(`    request tx ${found.hash}: sysfee ${Number(found.sysfee) / 1e8} + netfee ${Number(found.netfee) / 1e8} GAS (0.5 oracle fee + 1 GAS gasForResponse in sysfee)`);
  } else fail("request tx not found on chain");

  // 2. Junk from the server → the contract's 256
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
