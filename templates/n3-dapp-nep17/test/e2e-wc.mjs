// End-to-end test of the page's WalletConnect path, against a local chain, over the real WalletConnect relay.
// The "phone" is a scripted wallet in this Node process built on CityOfZion's wallet SDK
// (@cityofzion/wallet-connect-sdk-wallet-core 4.4.2, the SDK Neon Wallet uses), signing with neon-dappkit.
// It pairs from the URI the page shows (and checks the QR code decodes to that URI), approves or rejects
// sessions and requests, and disconnects. Only the real phone wallet is left for a person (Neon Wallet).
// Usage: NEO_WALLET_PASSWORD=… node test/e2e-wc.mjs <rpc> <nep6 wallet> <address> <contract hash> <recipient address>
//   Project ID from $WALLETCONNECT_PROJECT_ID or ~/.config/neo-dev-kb/walletconnect-project-id.
//   Local chains only: refuses anything but 127.0.0.1/localhost RPCs. Needs web/vendor/walletconnect.js (npm run vendor).
import http from "node:http";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { wallet, rpc as neonRpc } from "@cityofzion/neon-js";
import WalletCore from "@cityofzion/wallet-connect-sdk-wallet-core";
import jsQR from "jsqr";
import { PNG } from "pngjs";

const [RPC, WALLET, ADDRESS, CONTRACT, RECIPIENT] = process.argv.slice(2);
if (!RECIPIENT) { console.error("usage: node test/e2e-wc.mjs <rpc> <wallet.json> <address> <contract> <recipient>"); process.exit(2); }
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(RPC)) { console.error("local RPC only"); process.exit(2); }
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const idFile = path.join(os.homedir(), ".config", "neo-dev-kb", "walletconnect-project-id");
const PROJECT_ID = (process.env.WALLETCONNECT_PROJECT_ID ?? (existsSync(idFile) ? readFileSync(idFile, "utf8") : "")).trim();
if (!PROJECT_ID) { console.log("  ⏭  no WalletConnect project ID: skipped"); console.log("E2E-WC: SKIPPED"); process.exit(0); }
if (!existsSync(path.join(WEB, "vendor", "walletconnect.js"))) { console.error("web/vendor/walletconnect.js missing: npm run vendor"); process.exit(2); }

let failed = 0;
const pass = (m) => console.log(`  ✅ ${m}`);
const fail = (m) => { console.log(`  ❌ ${m}`); failed = 1; };
const check = (cond, m, extra = "") => (cond ? pass(m) : fail(`${m}${extra ? " — " + extra : ""}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000, what = "condition") {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await sleep(100); }
}

// ---------- chain + test account (NeoGo's public privnet wallet; the key is never printed) ----------
const rpcClient = new neonRpc.RPCClient(RPC);
const MAGIC = (await rpcClient.getVersion()).protocol.network;
const nep6 = JSON.parse(await fs.readFile(WALLET, "utf8"));
const acc = nep6.accounts.find((a) => a.address === ADDRESS);
if (!acc) throw new Error(`${ADDRESS} not in wallet`);
const account = new wallet.Account(acc.key);
await account.decrypt(process.env.NEO_WALLET_PASSWORD ?? "");

// ---------- the scripted WalletConnect wallet ----------
const { WcWalletSDK, AbstractWalletConnectNeonAdapter } = WalletCore;
class TestAdapter extends AbstractWalletConnectNeonAdapter {
  async getWalletInfo() { return { isLedger: false }; }
  async getAccountString() { return account.WIF; }
  async getRPCUrl() { return RPC; }
  async getNetworkVersion(args) {            // auto-accepted, so it never shows up as a request: count it here
    W.netVersionCalls++;
    const v = await super.getNetworkVersion(args);
    return W.fakeMagic ? { ...v, protocol: { ...v.protocol, network: W.fakeMagic } } : v;
  }
}
const W = { mode: "sign", requests: [], proposals: [], approveChain: "private", netVersionCalls: 0, fakeMagic: null };
const wcWallet = new WcWalletSDK({
  clientOptions: {
    core: { projectId: PROJECT_ID, relayUrl: "wss://relay.walletconnect.org" },
    metadata: { name: "e2e test wallet", description: "scripted wallet (wallet-connect-sdk-wallet-core)", url: "http://localhost", icons: [] },
    signConfig: { disableRequestQueue: true },
  },
  blockchains: {
    neo3: {
      methods: ["invokeFunction", "testInvoke", "signMessage", "verifyMessage", "getNetworkVersion", "getWalletInfo", "calculateFee"],
      autoAcceptMethods: ["testInvoke", "getNetworkVersion", "getWalletInfo", "calculateFee"],   // like Neon: no prompt for these
      adapter: new TestAdapter(),
    },
  },
});
await wcWallet.init();
wcWallet.emitter.on("proposals", async (ps) => {
  for (const p of ps) {
    W.proposals.push(p);
    if (W.mode === "reject-session") await wcWallet.rejectProposal(p);
    else await wcWallet.approveProposal(p, { blockchain: "neo3", chain: W.approveChain, address: ADDRESS });
  }
});
wcWallet.emitter.on("requests", async (rs) => {
  for (const r of rs) {
    W.requests.push(r.params.request);
    if (W.mode === "cancel") await wcWallet.rejectRequest(r);
    else await wcWallet.approveRequest(r).catch(() => {});   // errors are sent back to the page as JSON-RPC errors
  }
});

// ---------- static server for web/ with a generated config + project ID ----------
const config = { network: MAGIC, contract: CONTRACT, rpc: RPC };
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  const gen = { "/config.json": config, "/walletconnect.local.json": { projectId: PROJECT_ID } }[p];
  if (gen) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(gen)); }
  try {
    const file = path.join(WEB, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    const data = await fs.readFile(file);     // read first: a missing file must still get its 404
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PAGE = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const context = await browser.newContext();     // one context: a reload keeps sign-client's storage
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));

const status = async () => ({ text: await page.textContent("#status"), state: await page.getAttribute("#status", "data-state") });
const waitStatus = async (states, timeout = 90000, re = null) => {
  await page.waitForFunction(([s, r]) => s.includes(document.getElementById("status").dataset.state)
    && (!r || new RegExp(r).test(document.getElementById("status").textContent)), [states, re?.source ?? null], { timeout });
  return status();
};
const balanceRaw = async () => BigInt(await page.getAttribute("#balance", "data-raw"));
const ONE = 10n ** 8n;

async function pairFromPage() {
  await page.click("#connect");
  await page.waitForSelector("#wcBox:not([hidden]) #wcQr svg", { timeout: 20000 });
  const uri = await page.inputValue("#wcUri");
  await wcWallet.connect(uri);
  return uri;
}

try {
  console.log("== e2e-wc: page", PAGE, "| chain magic", MAGIC, "| relay wss://relay.walletconnect.org");
  await page.goto(PAGE);
  await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 10000 });
  const opts = await page.$$eval("#providerSel option", (os) => os.map((o) => o.value));
  check(opts.includes("wc"), "WalletConnect offered in the wallet list (project ID found)", JSON.stringify(opts));

  // 1. Pairing: no NEP-21 wallet in this browser, so Connect falls back to WalletConnect.
  await page.click("#connect");
  await page.waitForSelector("#wcBox:not([hidden]) #wcQr svg", { timeout: 20000 });
  const uri = await page.inputValue("#wcUri");
  check(/^wc:[0-9a-f]{64}@2\?/.test(uri) && /relay-protocol=irn/.test(uri) && /symKey=[0-9a-f]{64}/.test(uri) && /wccv=3/.test(uri),
    "pairing URI shown: wc:…@2, irn relay, symKey, CoZ wccv=3", uri.replace(/symKey=[0-9a-f]+/, "symKey=…"));
  const shot = PNG.sync.read(await page.locator("#wcQr svg").screenshot());
  const decoded = jsQR(new Uint8ClampedArray(shot.data), shot.width, shot.height);
  check(decoded?.data === uri, "QR code on screen decodes to exactly that URI", decoded?.data?.slice(0, 40));
  await wcWallet.connect(uri);
  let s = await waitStatus(["ok", "error"]);
  check(s.state === "ok", "wallet approved → connected, network guard passed", s.text);
  const prop = W.proposals.at(-1).params;
  const ns = prop.optionalNamespaces?.neo3 ?? prop.requiredNamespaces?.neo3;
  check(ns?.chains?.join() === "neo3:private" && ns.methods.join() === "invokeFunction,getNetworkVersion",
    "proposal asks for neo3:private and only invokeFunction + getNetworkVersion", JSON.stringify(prop.optionalNamespaces ?? prop.requiredNamespaces));
  check(W.netVersionCalls > 0, "page asked the wallet's network magic (getNetworkVersion, auto-accepted)", String(W.netVersionCalls));
  await page.waitForFunction(() => document.getElementById("symbol").textContent !== "–");
  const acct = await page.textContent("#account");
  check(acct.includes(ADDRESS) && /via WalletConnect/.test(acct) && await page.isVisible("#disconnect"), "account from the session (neo3:private:N…), Disconnect shown", acct);
  check(await page.textContent("#symbol") === "DEMO", "token info read through config.rpc");
  const start = await balanceRaw();
  check(start > 0n, `balance ${start / ONE} DEMO`);

  // 2. Cancel in the wallet
  W.mode = "cancel";
  await page.fill("#to", RECIPIENT); await page.fill("#amount", "1");
  await page.click("#send");
  s = await waitStatus(["idle", "error"], 30000);
  check(s.state === "idle" && s.text === "Cancelled in the wallet.", "wallet rejects the request (CoZ code 1) → quiet 'Cancelled'", s.text);
  W.mode = "sign";

  // 3. Real transfer signed by the scripted wallet. The NEP-21 run (e2e.mjs) already sent 1.5 DEMO to the same
  // recipient on this chain, so the page first says so from the chain (G181) and sends on the second press.
  await page.fill("#amount", "1.5");
  const n3 = W.requests.length;
  await page.click("#send");
  s = await waitStatus(["ok", "error", "prior", "unknown"]);
  if (s.state === "prior") {
    check(/^Already sent: 1\.5 DEMO to/.test(s.text) && W.requests.length === n3, "same transfer already on chain (NEP-21 run) → 'Already sent', no wallet request", s.text);
    await page.click("#send");
    s = await waitStatus(["ok", "error", "unknown"]);
  }
  check(s.state === "ok" && /Done: sent 1\.5 DEMO/.test(s.text), "transfer 1.5 DEMO via WalletConnect: HALT + matching Transfer event", s.text);
  const inv = W.requests.filter((r) => r.method === "invokeFunction").at(-1).params;
  const myHashNo0x = account.scriptHash;
  check(inv.invocations[0].scriptHash === CONTRACT && inv.invocations[0].abortOnFail === true && inv.invocations[0].args[2].value === "150000000"
    && inv.signers.length === 1 && inv.signers[0].account === myHashNo0x && inv.signers[0].scopes === "CalledByEntry"
    && !("extraSystemFee" in inv) && !("networkFeeOverride" in inv),
    "wallet got scriptHash, abortOnFail, signer = script hash (no 0x, G40) + CalledByEntry, no fee fields", JSON.stringify(inv));
  const txid = s.text.match(/0x[0-9a-f]{64}/)?.[0];
  const tx = await rpcClient.getRawTransaction(txid, true);
  const script = Buffer.from(tx.script, "base64");
  check(tx.signers[0].scopes === "CalledByEntry" && script.at(-1) === 0x39, "on chain: CalledByEntry signer, script ends with ASSERT", `${tx.signers[0].scopes} last op 0x${script.at(-1).toString(16)}`);
  console.log(`    tx ${txid}: sysfee ${tx.sysfee} netfee ${tx.netfee} datoshi`);
  await page.waitForFunction((b) => document.getElementById("balance").dataset.raw !== b, String(start));
  check(await balanceRaw() === start - 150000000n, "balance refreshed");

  // 4. Over-balance: the wallet's test run FAULTs (abortOnFail) and it sends nothing back but an error
  const reqs = W.requests.length;
  await page.fill("#amount", "100000");
  await page.click("#send");
  s = await waitStatus(["error"], 60000);
  check(W.requests.length === reqs + 1, "over-balance transfer reached the wallet once", String(W.requests.length - reqs));
  console.log(`    message: ${s.text.slice(0, 160)}`);
  check(await balanceRaw() === start - 150000000n, "over-balance transfer refused, nothing sent");

  // 5. Reload: the session comes back without a new QR code
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 30000 });
  s = await waitStatus(["ok", "error"], 30000);
  check(s.state === "ok" && (await page.textContent("#account")).includes(ADDRESS) && await page.isHidden("#wcBox"), "reload restores the session (no QR)", s.text);

  // 6. Disconnect from the page → the wallet's session goes too
  await page.click("#disconnect");
  s = await waitStatus(["idle"], 10000);
  check(s.text === "Disconnected." && await page.isDisabled("#send"), "Disconnect button: page disconnected, Send disabled", s.text);
  await until(() => wcWallet.sessions.length === 0, 15000, "wallet session deleted");
  pass("wallet saw the session end (session_delete)");
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(!(await page.textContent("#account")).includes(ADDRESS), "after a reload nothing is restored");

  // 7. Wallet approves another chain than asked for (sign-client ≥ 2.21 sends chains as optional) → guard
  W.approveChain = "testnet";
  await pairFromPage();
  s = await waitStatus(["error"], 30000);
  check(/connected on neo3:testnet; this page needs neo3:private/.test(s.text) && await page.isDisabled("#send"), "wallet on the wrong chain → refused, Send disabled", s.text);
  W.approveChain = "private";
  await page.click("#disconnect");
  await waitStatus(["idle"], 10000);
  await until(() => wcWallet.sessions.length === 0, 15000, "wallet session deleted");

  // 7b. Right chain id, but the wallet's node is on another network (magic) → guard
  W.fakeMagic = 894710606;
  await pairFromPage();
  s = await waitStatus(["error"], 30000);
  check(/wallet's node is on network 894710606; this page needs/.test(s.text) && await page.isDisabled("#send"), "wallet's node on another network magic → refused", s.text);
  W.fakeMagic = null;
  await page.click("#disconnect");
  await waitStatus(["idle"], 10000);
  await until(() => wcWallet.sessions.length === 0, 15000, "wallet session deleted");

  // 8. Wallet ends the session
  await pairFromPage();
  await waitStatus(["ok"], 30000);
  await wcWallet.disconnect(wcWallet.sessions[0]);
  s = await waitStatus(["idle"], 15000, /ended/);
  check(/ended the WalletConnect session/.test(s.text) && await page.isDisabled("#send") && await page.isHidden("#disconnect"), "wallet disconnects → page notices, Send disabled", s.text);

  // 9. Wallet rejects the connection
  W.mode = "reject-session";
  await pairFromPage();
  s = await waitStatus(["idle", "error"], 30000);
  check(s.state === "idle" && /Cancelled in the wallet/.test(s.text) && await page.isHidden("#wcBox"), "wallet rejects the session → quiet 'Cancelled', QR hidden", s.text);
  W.mode = "sign";

  // 10. Cancel on the page while the QR is up
  await page.click("#connect");
  await page.waitForSelector("#wcBox:not([hidden]) #wcQr svg", { timeout: 20000 });
  await page.click("#wcCancel");
  s = await waitStatus(["idle"], 5000);
  check(s.text === "Pairing cancelled." && await page.isHidden("#wcBox"), "Cancel while the QR is shown → box closed", s.text);

  // sign-client logs every error answer from the wallet with its pino logger ({time, level: 50, msg}).
  const wcLog = consoleErrors.filter((e) => /^\{time: \d+, level: 50/.test(e));
  const other = consoleErrors.filter((e) => !wcLog.includes(e));
  if (wcLog.length) console.log(`    sign-client logged ${wcLog.length} wallet error answer(s) to the console (cancel, FAULT): expected`);
  check(other.length === 0, "no other console errors", other.join(" | ").slice(0, 600));
  console.log(`RESULT_TX=${txid}`);
} catch (e) {
  fail(`e2e-wc crashed: ${e?.stack ?? e}`);
  await page.screenshot({ path: path.join(process.env.E2E_OUT ?? ".", "e2e-wc-failure.png") }).catch(() => {});
} finally {
  await browser.close();
  server.close();
  for (const s of wcWallet.sessions) await wcWallet.disconnect(s).catch(() => {});
}
console.log(failed ? "E2E-WC: FAILED" : "E2E-WC: ALL PASSED");
process.exit(failed);
