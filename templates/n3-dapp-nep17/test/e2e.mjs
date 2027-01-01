// End-to-end test of web/ against a local chain, without a browser extension.
// A mock NEP-21 provider is injected into headless Chromium. It is shaped like NeoLine 5.9.10 as seen on
// 2026-12-03 (announces on load, getAccounts().hash without 0x (G101), getBalance raw units (G102),
// errors { code, message }) and forwards to this Node process, which signs with neon-dappkit
// (same ASSERT-after-call for abortOnFail as NEP-21 wallets).
// Usage: NEO_WALLET_PASSWORD=… node test/e2e.mjs <rpc> <nep6 wallet> <address> <contract hash> <recipient address>
//   Local chains only: refuses anything but 127.0.0.1/localhost RPCs.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { hashToAddress, addressToHash, reverseHash } from "../web/nep17.js";
import { NeonInvoker } from "@cityofzion/neon-dappkit";
import { wallet, rpc as neonRpc } from "@cityofzion/neon-js";

const [RPC, WALLET, ADDRESS, CONTRACT, RECIPIENT] = process.argv.slice(2);
if (!RECIPIENT) { console.error("usage: node test/e2e.mjs <rpc> <wallet.json> <address> <contract> <recipient>"); process.exit(2); }
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(RPC)) { console.error("local RPC only"); process.exit(2); }
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");

let failed = 0;
const pass = (m) => console.log(`  ✅ ${m}`);
const fail = (m) => { console.log(`  ❌ ${m}`); failed = 1; };
const check = (cond, m, extra = "") => (cond ? pass(m) : fail(`${m}${extra ? " — " + extra : ""}`));

// ---------- chain side ----------
const rpcClient = new neonRpc.RPCClient(RPC);
const version = await rpcClient.getVersion();
const MAGIC = version.protocol.network;
const nep6 = JSON.parse(await fs.readFile(WALLET, "utf8"));
const acc = nep6.accounts.find((a) => a.address === ADDRESS);
if (!acc) throw new Error(`${ADDRESS} not in wallet`);
const account = new wallet.Account(acc.key);
await account.decrypt(process.env.NEO_WALLET_PASSWORD ?? "");   // public test wallet only; key never printed
const invoker = await NeonInvoker.init({ rpcAddress: RPC, account });

const walletState = { mode: "sign", network: MAGIC, sent: [] };
const accountHashNo0x = account.scriptHash;           // neon-js: display order, no 0x (like NeoLine, G101)

async function rawRpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { code: 10008, data: j.error });
  return j.result;
}

const toRpcArg = (a) => (a.type === "Any" ? { type: "Any" } : { type: a.type, value: a.value });

const handlers = {
  async getAccounts() { return [{ hash: accountHashNo0x, address: account.address, label: "privnet test" }]; },
  async getBlockCount() { return rawRpc("getblockcount", []); },
  async call(inv) { return rawRpc("invokefunction", [inv.hash, inv.operation, (inv.args ?? []).map(toRpcArg)]); },
  async getBalance(asset, acct) {
    const r = await rawRpc("invokefunction", [asset, "balanceOf", [{ type: "Hash160", value: "0x" + String(acct).replace(/^0x/, "") }]]);
    return String(r.stack[0].value);                   // raw units as a string (G102)
  },
  async getApplicationLog(txid) {
    try { return await rawRpc("getapplicationlog", [txid]); }
    catch (e) { throw { code: 10003, message: "NOTFOUND" }; }
  },
  // Like a wallet that ignores options.validUntilBlock: NeonInvoker sets its own (the page must not rely on it, G216).
  async invoke(invocations, signers, options) {
    walletState.sent.push({ invocations, signers, options, height: await rawRpc("getblockcount", []) });
    // "stuck": a txid for a transaction that no block will ever have; "noanswer": nothing sent and no txid
    if (walletState.mode === "stuck") return walletState.stuckTx;
    if (walletState.mode === "noanswer") throw { code: 10000, message: "request timed out" };
    if (walletState.mode === "cancel") throw { code: 10006, message: "CANCELED" };
    if (signers?.some((s) => /Global/.test(s.scopes))) throw { code: 10002, message: "test wallet refuses Global" };
    try {
      const txid = await invoker.invokeFunction({
        invocations: invocations.map((i) => ({ scriptHash: i.hash, operation: i.operation, args: i.args, abortOnFail: i.abortOnFail })),
        signers: signers.map((s) => ({ scopes: s.scopes })),
      });
      // "lost": the wallet sends the transaction, then the answer never reaches the page (a relay timeout, a closed popup)
      if (walletState.mode === "lost") { walletState.lostTx = txid; throw { code: 10000, message: "request timed out" }; }
      return txid;
    } catch (e) {
      if (walletState.lostTx && e?.code === 10000) throw e;
      throw { code: 10004, message: e?.message ?? String(e), data: { exception: e?.message } };
    }
  },
};

// ---------- static server for web/ with a generated config ----------
// NNS_HASH: a NameService deployed on the privnet with NNS_NAME's TXT record = RECIPIENT (verify_dapp_nep17.sh §3b).
const NNS = process.env.NNS_HASH, NNS_NAME = process.env.NNS_NAME;
const config = { network: MAGIC, contract: CONTRACT, rpc: RPC, ...(NNS ? { nns: NNS } : {}) };
const GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf";
let PAGE = "";   // set once the server listens
const configs = () => ({
  "/config.json": config,
  "/quick.json": { ...config, waitSeconds: 6 },
  "/gas.json": { ...config, contract: GAS },
  // An RPC that leaves out every transaction-level transfer, like COZ testnet1 on 2026-12-03 (G111).
  "/cozlike.json": { ...config, rpc: PAGE + "rpc-cozlike" },
  "/gas-cozlike.json": { ...config, contract: GAS, rpc: PAGE + "rpc-cozlike" },
  // Two nodes; the first is a proxy that the test takes down mid-session (G181).
  "/failover.json": { ...config, rpc: [PAGE + "rpc-down", RPC] },
});
let rpcDownNow = false;
async function downRpc(req, res) {
  let body = ""; for await (const c of req) body += c;
  if (rpcDownNow) { res.writeHead(503); return res.end(); }
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body })).text();
  res.writeHead(200, { "content-type": "application/json" }); res.end(r);
}
async function cozlikeRpc(req, res) {
  let body = ""; for await (const c of req) body += c;
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body })).json();
  if (JSON.parse(body).method === "getnep17transfers" && r.result) {
    for (const k of ["sent", "received"]) r.result[k] = r.result[k].filter((t) => !t.transferaddress);
  }
  res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(r));
}
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  if (p === "/rpc-cozlike") return cozlikeRpc(req, res);
  if (p === "/rpc-down") return downRpc(req, res);
  const cfg = configs()[p];
  if (cfg) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(cfg)); }
  try {
    const file = path.join(WEB, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    const data = await fs.readFile(file);     // read first: a missing file must still get its 404
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
PAGE = `http://127.0.0.1:${server.address().port}/`;

// ---------- browser ----------
const browser = await chromium.launch();
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));
// WalletConnect isn't set up here: the page's optional fetch of walletconnect.local.json gets a 404, which
// Chromium logs as "Failed to load resource". Count only 404s of other files as errors.
const notFound = [];
page.on("response", (r) => { if (r.status() === 404 || r.status() === 503) notFound.push(`${r.status()} ${new URL(r.url()).pathname}`); });
await page.exposeFunction("__mockWallet", async (method, args) => {
  try { return { ok: await handlers[method](...args) }; } catch (e) { return { err: { code: e.code, message: e.message, data: e.data } }; }
});
await page.exposeFunction("__mockNetwork", () => walletState.network);
await page.addInitScript(() => {
  const listeners = {};
  const fwd = (m) => async (...a) => { const r = await window.__mockWallet(m, a); if (r.err) throw r.err; return r.ok; };
  const provider = {
    name: "MockWallet", version: "0.0.1", website: "", dapiVersion: "1.0", compatibility: ["NEP-17", "NEP-21"],
    supportedNetworks: [], connected: true, network: 0,
    getAccounts: fwd("getAccounts"), getBlockCount: fwd("getBlockCount"), call: fwd("call"), getBalance: fwd("getBalance"),
    getApplicationLog: fwd("getApplicationLog"), invoke: fwd("invoke"),
    on(ev, cb) { (listeners[ev] ??= []).push(cb); },
    async __setNetwork(n) { this.network = n; for (const cb of listeners.networkchanged ?? []) cb({ detail: { network: n } }); },
  };
  window.__mock = provider;
  const announce = async () => {
    provider.network = await window.__mockNetwork();
    window.dispatchEvent(new CustomEvent("Neo.DapiProvider.ready", { detail: { provider } }));
  };
  window.addEventListener("Neo.DapiProvider.request", announce);
  window.addEventListener("DOMContentLoaded", announce);   // NeoLine announces on load, unasked
});

const status = async () => ({ text: await page.textContent("#status"), state: await page.getAttribute("#status", "data-state") });
const waitStatus = async (states, timeout = 90000) => {
  await page.waitForFunction((s) => s.includes(document.getElementById("status").dataset.state), states, { timeout });
  return status();
};
// Clear the status before each Send so waitStatus can't read the previous step's message (the page now asks the
// chain about the recipient before it shows "pending").
const clickSend = async () => {
  await page.evaluate(() => { const el = document.getElementById("status"); el.dataset.state = ""; el.textContent = ""; });
  await page.click("#send");
};
const balanceRaw = async () => BigInt(await page.getAttribute("#balance", "data-raw"));
const ONE = 10n ** 8n;

try {
  console.log("== e2e: page", PAGE, "| chain magic", MAGIC, "| contract", CONTRACT);
  await page.goto(PAGE);
  await page.waitForFunction(() => window.__neoProviders?.length > 0, null, { timeout: 5000 });
  pass("provider announced on load and caught by the early <head> listener");
  await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 5000 });
  check(!(await page.$$eval("#providerSel option", (os) => os.map((o) => o.value))).includes("wc"), "no project ID → WalletConnect not offered (NEP-21 only)");

  await page.click("#connect");
  let s = await waitStatus(["ok", "error"]);
  check(s.state === "ok", "connect: account + network guard pass", s.text);
  await page.waitForFunction(() => document.getElementById("symbol").textContent !== "–");
  check(await page.textContent("#symbol") === "DEMO" && await page.textContent("#decimals") === "8", "token info via provider.call (DEMO, 8)");
  const start = await balanceRaw();
  check(start === 1000n * ONE, "balance via balanceOf call = 1000 DEMO", `${start}`);
  check((await page.textContent("#account")).includes(ADDRESS), "account shown as N-address (hash without 0x normalised, G101)");
  const supply = await page.textContent("#supply");
  check(supply === "1000", "total supply formatted = 1000", supply);

  // Network guard
  await page.evaluate(() => window.__mock.__setNetwork(860833102));
  s = await waitStatus(["error"], 5000);
  check(/switch it to/.test(s.text) && await page.isDisabled("#send"), "network guard: wallet on MainNet → refused, Send disabled", s.text);
  await page.evaluate((m) => window.__mock.__setNetwork(m), MAGIC);
  s = await waitStatus(["ok"], 5000);
  check(!(await page.isDisabled("#send")), "network back → Send enabled");

  // Input validation (nothing reaches the wallet)
  const before = walletState.sent.length;
  await page.fill("#to", RECIPIENT.slice(0, -1) + (RECIPIENT.endsWith("P") ? "Q" : "P"));
  await page.fill("#amount", "1");
  await clickSend();
  s = await waitStatus(["error"], 5000);
  check(/checksum|base58|address/.test(s.text), "bad address checksum rejected in the page", s.text);
  await page.fill("#to", RECIPIENT);
  await page.fill("#amount", "0.000000001");
  await clickSend();
  s = await waitStatus(["error"], 5000);
  check(/decimal places/.test(s.text), "9 decimals for an 8-decimal token rejected", s.text);
  check(walletState.sent.length === before, "no wallet request for invalid input");

  // Cancel
  walletState.mode = "cancel";
  await page.fill("#amount", "1");
  await clickSend();
  s = await waitStatus(["idle"], 10000);
  check(s.text === "Cancelled in the wallet.", "user cancel (code 10006) shown quietly, not as an error", s.text);
  walletState.mode = "sign";

  // NNS: an unknown name is refused before the wallet is asked
  if (NNS) {
    const before2 = walletState.sent.length;
    await page.fill("#to", "nosuch-name.neo"); await page.dispatchEvent("#to", "change");
    await page.waitForFunction(() => document.getElementById("toResolved").dataset.state === "error");
    check(/isn't registered/.test(await page.textContent("#toResolved")), "NNS: unknown name → 'isn't registered' under the field", await page.textContent("#toResolved"));
    await page.fill("#amount", "1");
    await clickSend();
    s = await waitStatus(["error"]);
    check(/isn't registered/.test(s.text) && walletState.sent.length === before2, "NNS: send to an unknown name refused, no wallet request", s.text);
  }

  // Paying contracts (SKILL.md rule): the page asks the chain whether the recipient is a contract, and refuses the
  // byte-reversed address of one (2026-12-07: 0.9 TestNet GAS sent to the reversed NeoFS address).
  if (NNS) {
    const before3 = walletState.sent.length;
    await page.fill("#to", await hashToAddress(NNS)); await page.dispatchEvent("#to", "change");
    await page.waitForFunction(() => document.getElementById("toResolved").dataset.kind === "contract");
    check(/^Contract NameService \(0x/.test(await page.textContent("#toResolved")), "recipient = a contract's address → 'Contract NameService' (getcontractstate)", await page.textContent("#toResolved"));
    const wrong = await hashToAddress(reverseHash(NNS));
    await page.fill("#to", wrong); await page.dispatchEvent("#to", "change");
    await page.waitForFunction(() => document.getElementById("toResolved").dataset.kind === "reversed");
    check(/byte-reversed hash is the contract NameService/.test(await page.textContent("#toResolved")), `byte-reversed address ${wrong} flagged under the field`, await page.textContent("#toResolved"));
    await page.fill("#amount", "1");
    await clickSend();
    await page.waitForFunction(() => /byte order/.test(document.getElementById("status").textContent));   // not the previous step's error
    s = await waitStatus(["error"]);
    check(/wrong byte order: not sending/.test(s.text) && walletState.sent.length === before3, "send to the byte-reversed address refused, no wallet request", s.text);
    await page.fill("#to", RECIPIENT); await page.dispatchEvent("#to", "change");
    await page.waitForFunction(() => document.getElementById("toResolved").dataset.kind === "account");
    check(/Plain account/.test(await page.textContent("#toResolved")), "ordinary address → 'Plain account'", await page.textContent("#toResolved"));
  }

  // NNS: the name's record changes between the preview and Send → stop, show both addresses, no wallet request (G145)
  if (NNS) {
    const before4 = walletState.sent.length;
    const other = await hashToAddress("0x" + "11".repeat(20));
    let swap = false;
    const toRpc = (u) => u.href.startsWith(RPC);
    await page.route(toRpc, async (route) => {
      try {
        const req = route.request(), body = req.method() === "POST" ? JSON.parse(req.postData() || "null") : null;
        if (!swap || body?.method !== "invokefunction" || body.params?.[1] !== "resolve") return await route.fallback();
        const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: req.postData() })).json();
        j.result.stack[0] = { type: "ByteString", value: Buffer.from(other).toString("base64") };
        return await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(j) });
      } catch (e) { console.log("    route handler:", e.message); return route.abort(); }
    });
    await page.fill("#to", NNS_NAME); await page.dispatchEvent("#to", "change");
    await page.fill("#amount", "1");                 // leaving the To field fires change again: let that preview finish
    await page.waitForFunction((r) => document.getElementById("toResolved").textContent.includes(r), RECIPIENT);
    swap = true;                                     // the owner points the name elsewhere after the user looked
    await clickSend();
    s = await waitStatus(["error", "ok"]);   // "ok" = the page sent to the new address: the bug this step is for
    check(/changed since it was shown/.test(s.text) && s.text.includes(RECIPIENT) && s.text.includes(other) && walletState.sent.length === before4,
      "NNS: record changed between preview and Send → refused, both addresses shown, no wallet request", s.text);
    swap = false; await page.unroute(toRpc);

    // Security review: Send pressed before any preview of the name (no change event) → the page shows the address and stops;
    // the old page sent to the resolved address without showing it. A second press then goes through the normal path.
    const before5 = walletState.sent.length;
    await page.fill("#to", RECIPIENT); await page.dispatchEvent("#to", "change");   // a plain address: preview clears the shown name
    await page.waitForFunction(() => document.getElementById("toResolved").dataset.kind === "account");
    // now the name, set without input/change events, so no preview of it runs
    await page.evaluate((n) => { document.activeElement?.blur(); document.getElementById("to").value = n; document.getElementById("amount").value = "1"; }, NNS_NAME);
    await clickSend();
    s = await waitStatus(["error", "ok"]);
    check(/is .*NNS address record.*press Send again/.test(s.text) && s.text.includes(RECIPIENT) && walletState.sent.length === before5,
      "NNS: Send before the name was shown → address shown, no wallet request", s.text);
  }

  // Real transfer (to the NNS name when the script set one up: same recipient, so the checks below don't change)
  const TO = NNS ? NNS_NAME.replace(/^./, (c) => c.toUpperCase()).replace(".neo", ".Neo") : RECIPIENT;
  await page.fill("#amount", "");      // no fee preview left over from the steps above
  await page.fill("#to", TO);
  if (NNS) {
    await page.dispatchEvent("#to", "change");
    await page.waitForFunction(() => document.getElementById("toResolved").dataset.state === "ok");
    check((await page.textContent("#toResolved")).includes(`${NNS_NAME} → ${RECIPIENT}`), `NNS: "${TO}" lower-cased and resolved to the recipient from its TXT record`, await page.textContent("#toResolved"));
  }
  await page.fill("#amount", "1.5");
  // Fee preview before the wallet opens (G182): test run with the real signer + network fee via a stand-in signer.
  // Wait and read in one step: leaving the To field starts another preview, which clears #fee before filling it again.
  const readFee = (e) => ({ text: e.textContent, system: e.dataset.system, network: e.dataset.network });
  const feeShown = await page.waitForFunction(() => {
    const e = document.getElementById("fee");
    return e.dataset.network ? { text: e.textContent, system: e.dataset.system, network: e.dataset.network } : null;
  }, null, { timeout: 20000 }).then((h) => h.jsonValue()).catch(() => page.$eval("#fee", readFee));
  check(/^Fee about [\d.]+ GAS \(system [\d.]+ \+ network [\d.]+\)/.test(feeShown.text), "fee preview shown before the wallet opens", feeShown.text);
  await clickSend();
  await waitStatus(["pending"]);   // the previous step's error is still showing until the page starts
  s = await waitStatus(["ok", "error"]);
  check(s.state === "ok" && /Done: sent 1\.5 DEMO/.test(s.text), "transfer 1.5 DEMO: HALT + matching Transfer event", s.text);
  if (NNS) check(s.text.includes(`to ${NNS_NAME} (${RECIPIENT})`), "NNS: done message names the name and the address", s.text);
  const req = walletState.sent.at(-1);
  check(req.invocations[0].abortOnFail === true && req.signers[0].scopes === "CalledByEntry" && req.invocations[0].args[2].value === "150000000",
    "wallet got abortOnFail, CalledByEntry, Integer \"150000000\"", JSON.stringify(req));
  await page.waitForFunction((b) => document.getElementById("balance").dataset.raw !== b, String(start));
  check(await balanceRaw() === start - 150000000n, "balance refreshed: 998.5 DEMO");
  const rows = await page.$$eval("#events tr", (trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent)));
  check(rows.some((r) => r[2] === RECIPIENT && r[3] === "1.5"), "transfer listed with recipient address and 1.5", JSON.stringify(rows.slice(0, 3)));
  const txid = s.text.match(/0x[0-9a-f]{64}/)?.[0];
  console.log(`    tx ${txid}`);
  const sentTx = await rawRpc("getrawtransaction", [txid, true]);
  check(String(sentTx.netfee) === feeShown.network, `fee preview: network fee ${feeShown.network} datoshi = the sent tx's (wallet used calculatenetworkfee with the real key)`, `tx ${sentTx.netfee}`);
  check(String(sentTx.sysfee) === feeShown.system, `fee preview: system fee ${feeShown.system} datoshi = the sent tx's`, `tx ${sentTx.sysfee}`);

  // More than the balance: with abortOnFail the test run FAULTs (ASSERT), so nothing should go through.
  await page.fill("#amount", "100000");
  await page.waitForFunction(() => /test run fails/.test(document.getElementById("fee").textContent), null, { timeout: 20000 }).catch(() => {});
  check(/test run fails/.test(await page.textContent("#fee")), "fee preview: above balance → 'the test run fails' before the wallet opens", await page.textContent("#fee"));
  await clickSend();
  s = await waitStatus(["error"]);
  check(s.state === "error", "transfer above balance → error shown (abortOnFail)", s.text);
  console.log(`    message: ${s.text.slice(0, 200)}`);
  check(await balanceRaw() === start - 150000000n, "balance unchanged after the failed transfer");

  // Self-transfer (the real NeoLine test sent to its own address)
  await page.fill("#to", ADDRESS);
  await page.fill("#amount", "0.5");
  await clickSend();
  s = await waitStatus(["ok", "error"]);
  check(s.state === "ok" && /Done: sent 0\.5 DEMO/.test(s.text), "self-transfer 0.5 DEMO", s.text);
  const selfTx = s.text.match(/0x[0-9a-f]{64}/)?.[0];
  await new Promise((r) => setTimeout(r, 2000));   // the node's transfer log trails --await/app log a little (G111)

  // History from getnep17transfers after a reload
  const history = async (cfgFile) => {
    await page.goto(PAGE + (cfgFile ? `?config=${cfgFile}` : ""));
    await page.click("#connect");
    await waitStatus(["ok"]);
    await page.waitForFunction(() => /History from|unavailable/.test(document.getElementById("historyNote").textContent), null, { timeout: 30000 });
    const rows = await page.$$eval("#events tr", (trs) => trs.map((tr) => ({
      kind: tr.dataset.kind, cells: [...tr.children].map((td) => td.textContent), title: tr.children[4]?.title ?? "" })));
    return { note: await page.textContent("#historyNote"), rows };
  };
  let h = await history();
  check(/History from/.test(h.note), "history loaded from RPC getnep17transfers", h.note);
  check(h.rows.some((r) => r.cells[2] === RECIPIENT && r.cells[3] === "1.5") && h.rows.some((r) => r.kind === "mint" && r.cells[1] === "(mint)" && r.cells[3] === "1000"),
    "history has the 1.5 transfer and the 1000 mint (labelled mint)", JSON.stringify(h.rows.map((r) => r.cells)));
  const selfRows = h.rows.filter((r) => r.kind === "self");
  check(selfRows.length === 1 && selfRows[0].cells[3] === "0.5" && /to yourself/.test(selfRows[0].cells[2]) && selfRows[0].title === selfTx,
    "self-transfer listed once (node returns it in sent and received), labelled, real tx hash", JSON.stringify(selfRows));
  check(h.rows.every((r) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC([+-]\d\d:\d\d)?$/.test(r.cells[0])), "times carry their zone", h.rows[0]?.cells[0]);
  check(!h.rows.some((r) => /app log/.test(r.cells[4])), "nothing recovered when the node's history is complete");

  // A node that leaves out transaction-level transfers (COZ testnet1, G111): recover our own sends from
  // the GAS fee rows → their app logs. localStorage cleared, so only the fee rows can find them.
  await page.evaluate(() => localStorage.clear());
  h = await history("cozlike.json");
  const rec = h.rows.filter((r) => /app log/.test(r.cells[4]));
  check(rec.some((r) => r.cells[2] === RECIPIENT && r.cells[3] === "1.5") && rec.some((r) => r.kind === "self" && r.cells[3] === "0.5"),
    "COZ-like RPC: the 1.5 transfer and the self-transfer recovered from app logs via fee rows", JSON.stringify(h.rows.map((r) => r.cells)));
  check(/read from application logs/.test(h.note), "note says some rows came from app logs", h.note);

  // GAS page, the real-wallet case: 0.00000001 GAS to yourself, then the fee row.
  await page.goto(PAGE + "?config=gas.json");
  await page.click("#connect");
  await waitStatus(["ok"]);
  await page.waitForFunction(() => document.getElementById("symbol").textContent === "GAS");
  await page.fill("#to", ADDRESS);
  await page.fill("#amount", "0.00000001");
  await clickSend();
  s = await waitStatus(["ok", "error"]);
  check(s.state === "ok" && /Done: sent 0\.00000001 GAS/.test(s.text), "GAS page: self-send 0.00000001 GAS", s.text);
  const gasTx = s.text.match(/0x[0-9a-f]{64}/)?.[0];
  await new Promise((r) => setTimeout(r, 2000));
  h = await history("gas.json");
  const fee = h.rows.find((r) => r.kind === "fee" && r.title === gasTx);
  check(fee && fee.cells[2] === "(fees: system + network)" && fee.cells[4] === gasTx.slice(0, 12) + "… (fee)",
    "GAS fee row labelled as fees and pointing at the real tx (node gives the block hash)", JSON.stringify(h.rows.slice(0, 4).map((r) => [r.kind, ...r.cells, r.title])));
  check(h.rows.some((r) => r.kind === "self" && r.title === gasTx && r.cells[3] === "0.00000001"), "GAS self-send listed with its tx");
  check(h.rows.some((r) => r.kind === "reward" && /block \d+/.test(r.cells[4])), "block rewards labelled, block number instead of a fake tx hash");
  await page.evaluate(() => localStorage.clear());
  h = await history("gas-cozlike.json");
  check(h.rows.some((r) => r.kind === "self" && r.title.startsWith(gasTx) && /app log/.test(r.cells[4])) && h.rows.some((r) => r.kind === "fee" && r.title === gasTx),
    "GAS page on a COZ-like RPC: fee row + self-send recovered (what the real-wallet test should have shown)", JSON.stringify(h.rows.slice(0, 4).map((r) => r.cells)));

  // A send whose answer was lost (G181), and its record in localStorage deleted or forged by another site on the same
  // origin (G177). The page must ask the chain before the wallet opens and never invite a second payment.
  await page.goto(PAGE);
  await page.click("#connect");
  await waitStatus(["ok"]);
  const fillLost = async () => { await page.fill("#to", RECIPIENT); await page.fill("#amount", "0.7"); };
  walletState.mode = "lost";
  await fillLost();
  await clickSend();
  s = await waitStatus(["unknown", "error", "ok", "prior"]);
  const lostTx = walletState.lostTx;
  walletState.mode = "sign";
  check(s.state === "unknown" && /Outcome unknown: the wallet gave no transaction id/.test(s.text) && /Don't send again/.test(s.text) && !!lostTx,
    "wallet sent but its answer was lost → 'outcome unknown, don't send again'", s.text);
  const n0 = walletState.sent.length;
  await clickSend();
  s = await waitStatus(["unknown", "prior", "ok", "error"]);
  check(["unknown", "prior"].includes(s.state) && walletState.sent.length === n0 && (s.state === "unknown" || s.text.includes(lostTx)),
    "second press in the same session: the chain is asked, no wallet request", s.text);
  for (let i = 0; i < 30; i++) { try { await rawRpc("getapplicationlog", [lostTx]); break; } catch { await new Promise((r) => setTimeout(r, 1000)); } }
  await new Promise((r) => setTimeout(r, 2000));   // the node's transfer log trails the app log a little (G111)

  const reloadAndSend = async () => {
    await page.goto(PAGE); await page.click("#connect"); await waitStatus(["ok"]);
    await fillLost(); await clickSend();
    return waitStatus(["unknown", "prior", "ok", "error"]);
  };
  await page.evaluate(() => localStorage.clear());
  s = await reloadAndSend();
  check(s.state === "prior" && /^Already sent: 0\.7 DEMO to/.test(s.text) && s.text.includes(lostTx) && walletState.sent.length === n0,
    "record deleted (localStorage cleared) + reload → the chain shows it went through, names the tx, no wallet request", s.text);

  // Forged: a hint for this very recipient and amount that points at another real transaction (the 1.5 transfer, HALT),
  // as if the lost send were that one; another for a different recipient. Nothing is stored for the lost send itself.
  const acctHash = "0x" + accountHashNo0x.toLowerCase(), rcptHash = await addressToHash(RECIPIENT);
  await page.evaluate(([k, list]) => { localStorage.clear(); localStorage.setItem(k, JSON.stringify(list)); },
    [`n3-dapp-nep17:unknown:${MAGIC}:${CONTRACT.toLowerCase()}:${acctHash}`,
     [{ txid: txid, to: "0x" + "11".repeat(20), amount: "1", height: 0, time: 0 }, { txid: txid, to: rcptHash, amount: "70000000", height: 1, time: 0 }]]);
  s = await reloadAndSend();
  check(s.state === "prior" && s.text.includes(lostTx) && !s.text.includes(txid) && walletState.sent.length === n0,
    "record forged (same recipient and amount, points at another tx) + reload → ignored, the chain still shows the lost send, no wallet request", s.text);

  // No node gives a history: the page can't tell, says so and doesn't go ahead on the first press.
  const toRpc2 = (u) => u.href.startsWith(RPC);
  await page.route(toRpc2, async (route) => {
    const body = route.request().method() === "POST" ? JSON.parse(route.request().postData() || "null") : null;
    if (body?.method !== "getnep17transfers") return route.fallback();
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }) });
  });
  await page.evaluate(() => localStorage.clear());
  s = await reloadAndSend();
  check(s.state === "prior" && /Couldn't check your recent transfers/.test(s.text) && walletState.sent.length === n0,
    "no node answers getnep17transfers → 'couldn't check', no wallet request on the first press", s.text);
  await page.unroute(toRpc2);

  // The user has seen it went through and presses Send again on purpose: that one goes ahead.
  s = await reloadAndSend();
  check(s.state === "prior" && s.text.includes(lostTx), "after a reload the lost send is still found on chain", s.text);
  await clickSend();
  s = await waitStatus(["ok", "error", "unknown"]);
  check(s.state === "ok" && /Done: sent 0\.7 DEMO/.test(s.text) && walletState.sent.length === n0 + 1, "second press after 'already sent' → sends (a deliberate repeat)", s.text);

  // A send that never lands (G216): blocked until its own last valid block, which a node shows while it waits, has
  // passed; then the page sends again. The node's answer for the waiting transaction is played by page.route.
  const asked = walletState.sent.at(-1);
  check(asked.options?.validUntilBlock > asked.height + 30 && asked.options.validUntilBlock <= asked.height + 41,
    "NEP-21 wallet is asked for a lifetime of about 40 blocks", JSON.stringify({ options: asked.options, height: asked.height }));
  const stuck = { inPool: true, vub: 0 };
  walletState.stuckTx = "0x" + "5c".repeat(32);
  await page.route(toRpc2, async (route) => {
    const body = route.request().method() === "POST" ? JSON.parse(route.request().postData() || "null") : null;
    if (!stuck.inPool || body?.method !== "getrawtransaction" || body.params[0] !== walletState.stuckTx) return route.fallback();
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { hash: walletState.stuckTx, validuntilblock: stuck.vub, sender: "other" } }) });
  });
  const quickSend = async (amount, reload = true) => {
    if (reload) { await page.goto(PAGE + "?config=quick.json"); await page.click("#connect"); await waitStatus(["ok"]); }
    await page.fill("#to", RECIPIENT); await page.fill("#amount", amount); await clickSend();
    return waitStatus(["unknown", "prior", "ok", "error"]);
  };
  const height = () => rawRpc("getblockcount", []);
  walletState.mode = "stuck";
  stuck.vub = await height() + 25;
  s = await quickSend("0.31");
  walletState.mode = "sign";
  check(s.state === "unknown" && s.text.includes(`until block ${stuck.vub}.`), "a send that doesn't land: 'outcome unknown' with the transaction's own last valid block, not the one asked for", s.text);
  const n1 = walletState.sent.length;
  s = await quickSend("0.31", false);
  check(s.state === "unknown" && /still in the mempool/.test(s.text) && s.text.includes(`until block ${stuck.vub} `) && walletState.sent.length === n1, "pressed again while it waits → no wallet request, says until when", s.text);
  stuck.inPool = false;            // the node drops it: gone from every pool, but still valid
  s = await quickSend("0.31");
  check((await height()) <= stuck.vub, "(the check above ran before the last valid block)", `height ${await height()}, vub ${stuck.vub}`);
  check(s.state === "unknown" && /not in a block yet/.test(s.text) && walletState.sent.length === n1, "no node has it any more, its last valid block isn't there yet, page reloaded → still no wallet request", s.text);
  while ((await height()) <= stuck.vub) await new Promise((r) => setTimeout(r, 500));
  s = await quickSend("0.31");
  check(s.state === "ok" && /Done: sent 0\.31 DEMO/.test(s.text) && walletState.sent.length === n1 + 1, "its last valid block has passed without it → the page sends again", s.text);

  // No node ever showed the transaction: the maximum counts, whatever lifetime the page asked for.
  walletState.mode = "stuck"; walletState.stuckTx = "0x" + "6d".repeat(32);
  const h1 = await height();
  await quickSend("0.32");
  walletState.mode = "sign";
  s = await quickSend("0.32", false);
  const until = Number(s.text.match(/until block (\d+)/)?.[1]);
  check(s.state === "unknown" && until >= h1 + version.protocol.maxvaliduntilblockincrement && walletState.sent.length === n1 + 2, "no node ever showed it → blocked for the network's maximum", s.text);

  // No txid and no trace: first "don't send again", after five minutes a warning, and only a second press goes ahead.
  walletState.mode = "noanswer";
  s = await quickSend("0.33");
  walletState.mode = "sign";
  check(s.state === "unknown" && /gave no transaction id/.test(s.text), "no txid → outcome unknown", s.text);
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.includes(":unknown:")) localStorage.setItem(k, JSON.stringify(JSON.parse(localStorage.getItem(k)).map((h) => ({ ...h, time: h.time - 6 * 60000 })))); });
  s = await quickSend("0.33");
  check(s.state === "prior" && /no node shows a trace of it/.test(s.text) && /in your wallet first/.test(s.text) && walletState.sent.length === n1 + 3, "five minutes later: no trace, look in your wallet first; no wallet request", s.text);
  await clickSend();
  s = await waitStatus(["ok", "error", "unknown"]);
  check(s.state === "ok" && walletState.sent.length === n1 + 4, "second press → sends", s.text);

  // The same payment was made before (0.31 above) and a new one never lands: the old one must not hide it.
  walletState.mode = "stuck"; walletState.stuckTx = "0x" + "7e".repeat(32);
  for (let i = 0; i < 20 && s.state !== "prior"; i++) { await new Promise((r) => setTimeout(r, 1000)); s = await quickSend("0.31", false); }
  check(s.state === "prior" && /^Already sent: 0\.31/.test(s.text), "same payment again: 'already sent' first", s.text);
  await clickSend();
  s = await waitStatus(["unknown", "ok", "error"]);
  walletState.mode = "sign";
  const n2 = walletState.sent.length;
  s = await quickSend("0.31");
  check(s.state === "unknown" && s.text.includes(walletState.stuckTx) && walletState.sent.length === n2, "the repeat never lands → blocked, although an identical older payment is on chain", s.text);

  // Full blocks and no record: the page says that it couldn't look at every waiting transaction.
  await page.route(toRpc2, async (route) => {
    const body = route.request().method() === "POST" ? JSON.parse(route.request().postData() || "null") : null;
    if (body?.method !== "getrawmempool") return route.fallback();
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: Array.from({ length: 60 }, (_, i) => "0x" + String(i).padStart(64, "0")) }) });
  });
  s = await quickSend("0.34");
  check(s.state === "prior" && /Couldn't look at every transaction/.test(s.text) && walletState.sent.length === n2, "60 transactions waiting, no record → a warning, no wallet request on the first press", s.text);
  await page.unroute(toRpc2);

  // RPC failover (G181): config.rpc lists two nodes; the first answers, then goes down mid-session.
  rpcDownNow = false;
  h = await history("failover.json");
  check(h.note.includes(`History from ${new URL(PAGE).host}`), "rpc list: the first node serves while it's up", h.note);
  rpcDownNow = true;
  await page.fill("#to", RECIPIENT);
  await page.dispatchEvent("#to", "change");
  await page.waitForFunction(() => /Plain account|answered|failed/i.test(document.getElementById("toResolved").textContent), null, { timeout: 30000 });
  check(/Plain account/.test(await page.textContent("#toResolved")), "first node down mid-session (503) → the read goes to the next node", await page.textContent("#toResolved"));
  h = await history("failover.json");
  check(h.note.includes(`History from ${new URL(RPC).host}`), "after a reload with the first node down: history from the second", h.note);

  const realErrors = consoleErrors.filter((e) => !/Failed to load resource: .*(404|503)/.test(e));
  const other404 = notFound.filter((p) => p !== "404 /walletconnect.local.json" && p !== "503 /rpc-down");
  check(realErrors.length === 0 && other404.length === 0, "no console errors (only the optional walletconnect.local.json 404s)", [...realErrors, ...other404].join(" | "));
  console.log(`RESULT_TX=${txid}`);
} catch (e) {
  fail(`e2e crashed: ${e?.stack ?? e}`);
  await page.screenshot({ path: path.join(process.env.E2E_OUT ?? ".", "e2e-failure.png") }).catch(() => {});
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? "E2E: FAILED" : "E2E: ALL PASSED");
process.exit(failed);
