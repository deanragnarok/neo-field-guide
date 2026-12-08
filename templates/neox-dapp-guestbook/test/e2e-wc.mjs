// End-to-end test of the page's WalletConnect path on Anvil, over the real WalletConnect relay.
// The "phone" is a scripted wallet in this Node process built on Reown WalletKit 1.7.0 (@walletconnect/core
// 2.26.1, what current phone wallets use). It pairs from the URI the page shows (and checks the QR code
// decodes to that URI), approves or rejects sessions and requests, and forwards eth_sendTransaction to Anvil,
// which signs for its own public dev accounts (no keys). Only a real phone wallet is left for a person.
// Usage: node e2e-wc.mjs <anvil rpc> <contract> <deployBlock> <user>
//   Project ID from $WALLETCONNECT_PROJECT_ID or ~/.config/neo-dev-kb/walletconnect-project-id.
//   Needs web/vendor/{viem,walletconnect}.js (npm run vendor).
import http from "node:http";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { Core } from "@walletconnect/core";
import { WalletKit } from "@reown/walletkit";
import { buildApprovedNamespaces, getSdkError } from "@walletconnect/utils";
import jsQR from "jsqr";
import { PNG } from "pngjs";

const [RPC, CONTRACT, DEPLOY_BLOCK, USER] = process.argv.slice(2);
if (!USER) { console.error("usage: node e2e-wc.mjs <anvil rpc> <contract> <deployBlock> <user>"); process.exit(2); }
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(RPC)) { console.error("local RPC only"); process.exit(2); }
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const idFile = path.join(os.homedir(), ".config", "neo-dev-kb", "walletconnect-project-id");
const PROJECT_ID = (process.env.WALLETCONNECT_PROJECT_ID ?? (existsSync(idFile) ? readFileSync(idFile, "utf8") : "")).trim();
if (!PROJECT_ID) { console.log("  ⏭  no WalletConnect project ID: skipped"); console.log("E2E-WC: SKIPPED"); process.exit(0); }
if (!existsSync(path.join(WEB, "vendor", "walletconnect.js"))) { console.error("web/vendor/walletconnect.js missing: npm run vendor"); process.exit(2); }
const GWEI = 1_000_000_000n;

let failed = 0;
const pass = (m) => console.log(`  ✅ ${m}`);
const fail = (m) => { console.log(`  ❌ ${m}`); failed = 1; };
const check = (cond, m, extra = "") => (cond ? pass(m) : fail(`${m}${extra ? " — " + extra : ""}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000, what = "condition") {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await sleep(100); }
}
let rpcId = 0;
async function rpc(method, params = []) {
  const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code });
  return j.result;
}
const CHAIN_ID = parseInt(await rpc("eth_chainId"), 16);

// ---------- the scripted WalletConnect wallet ----------
// W.chains: chains the wallet supports (a wallet that doesn't know the page's chain approves only its own,
// then gets wallet_switchEthereumChain → 4902 → wallet_addEthereumChain, like MetaMask).
const W = { mode: "sign", chains: [CHAIN_ID], proposals: [], requests: [], added: [] };
const METHODS = ["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4", "wallet_switchEthereumChain", "wallet_addEthereumChain"];
const nsFor = (chains) => ({ eip155: { chains: chains.map((c) => `eip155:${c}`), methods: METHODS,
  events: ["accountsChanged", "chainChanged"], accounts: chains.map((c) => `eip155:${c}:${USER}`) } });
const kit = await WalletKit.init({
  core: new Core({ projectId: PROJECT_ID }),
  metadata: { name: "e2e test wallet", description: "scripted wallet (Reown WalletKit)", url: "http://localhost", icons: [] },
});
kit.on("session_proposal", async ({ id, params }) => {
  W.proposals.push(params);
  try {
    if (W.mode === "reject-session") return await kit.rejectSession({ id, reason: getSdkError("USER_REJECTED") });
    // Chains the proposal offers and the wallet supports; none in common → the wallet's own chains, which is
    // what a wallet that doesn't know the chain does (all chains are optional, so that's a valid approval).
    let namespaces;
    try { namespaces = buildApprovedNamespaces({ proposal: params, supportedNamespaces: nsFor(W.chains) }); }
    catch { namespaces = nsFor(W.chains); }
    if (!namespaces.eip155?.chains?.length) namespaces = nsFor(W.chains);
    await kit.approveSession({ id, namespaces });
  } catch (e) { console.log(`    wallet: proposal handling failed: ${e.message}`); }
});
kit.on("session_request", async ({ topic, id, params }) => {
  const { request, chainId } = params;
  W.requests.push({ ...request, chainId });
  const reply = (r) => kit.respondSessionRequest({ topic, response: { id, jsonrpc: "2.0", ...r } });
  try {
    if (request.method === "eth_sendTransaction") {
      if (W.mode === "cancel") return reply({ error: { code: 4001, message: "User rejected the request." } });  // MetaMask's answer
      if (chainId !== `eip155:${CHAIN_ID}`) return reply({ error: { code: -32000, message: `wallet can't send on ${chainId}` } });
      return reply({ result: await rpc("eth_sendTransaction", request.params) });   // Anvil signs for its dev account
    }
    if (request.method === "wallet_switchEthereumChain") {
      const want = parseInt(request.params[0].chainId, 16);
      if (!W.chains.includes(want)) return reply({ error: { code: 4902, message: `Unrecognized chain ID "${request.params[0].chainId}".` } });
      // A wallet that switches updates the session to include the chain and says so, like MetaMask mobile.
      await kit.updateSession({ topic, namespaces: nsFor([...new Set([want, ...W.chains])]) });
      await kit.emitSessionEvent({ topic, event: { name: "chainChanged", data: want }, chainId: `eip155:${want}` });
      return reply({ result: null });
    }
    if (request.method === "wallet_addEthereumChain") {
      W.added.push(request.params[0]);
      W.chains.push(parseInt(request.params[0].chainId, 16));
      return reply({ result: null });
    }
    return reply({ error: { code: 4200, message: `unsupported ${request.method}` } });
  } catch (e) { return reply({ error: { code: -32603, message: e.message } }); }
});
const sessions = () => Object.values(kit.getActiveSessions());

// ---------- static server ----------
const config = { chainId: CHAIN_ID, contract: CONTRACT, deployBlock: Number(DEPLOY_BLOCK), chain: { name: "Anvil (e2e-wc)", rpcs: [RPC] } };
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
const waitStatus = async (states, timeout = 60000, re = null) => {
  await page.waitForFunction(([s, r]) => s.includes(document.getElementById("status").dataset.state)
    && (!r || new RegExp(r).test(document.getElementById("status").textContent)), [states, re?.source ?? null], { timeout });
  return status();
};
const count = async () => BigInt(await rpc("eth_call", [{ to: CONTRACT, data: "0x06661abd" }, "latest"]));   // count()
async function pairFromPage() {
  await page.selectOption("#walletSel", "walletconnect");
  await page.click("#connect");
  await page.waitForSelector("#wcBox:not([hidden]) #wcQr svg", { timeout: 20000 });
  await kit.pair({ uri: await page.inputValue("#wcUri") });
}

try {
  console.log("== e2e-wc: page", PAGE, "| chain", CHAIN_ID, "| relay via @walletconnect/core defaults");
  await page.goto(PAGE);
  await page.waitForFunction(() => document.body.dataset.ready, null, { timeout: 20000 });
  const opts = await page.$$eval("#walletSel option", (os) => os.map((o) => o.value));
  check(opts.includes("walletconnect"), "WalletConnect offered in the wallet list (project ID found)", JSON.stringify(opts));

  // 1. Pairing
  await page.selectOption("#walletSel", "walletconnect");
  await page.click("#connect");
  await page.waitForSelector("#wcBox:not([hidden]) #wcQr svg", { timeout: 20000 });
  const uri = await page.inputValue("#wcUri");
  check(/^wc:[0-9a-f]{64}@2\?/.test(uri) && /relay-protocol=irn/.test(uri) && /symKey=[0-9a-f]{64}/.test(uri), "pairing URI shown: wc:…@2, irn relay, symKey", uri.replace(/symKey=[0-9a-f]+/, "symKey=…"));
  const shot = PNG.sync.read(await page.locator("#wcQr svg").screenshot());
  check(jsQR(new Uint8ClampedArray(shot.data), shot.width, shot.height)?.data === uri, "QR code on screen decodes to exactly that URI");
  await kit.pair({ uri });
  let s = await waitStatus(["ok", "error"], 30000);
  check(s.state === "ok" && await page.isHidden("#netWarn"), "wallet approved → connected on the page's chain", s.text);
  const prop = W.proposals.at(-1);
  const opt = prop.optionalNamespaces?.eip155;
  check(opt?.chains?.join() === `eip155:${CHAIN_ID}` && opt.methods.includes("eth_sendTransaction") && opt.methods.includes("wallet_addEthereumChain") && !Object.keys(prop.requiredNamespaces ?? {}).length,
    "proposal: page's chain as optional, eth_sendTransaction + switch/add methods, nothing required", JSON.stringify(prop.optionalNamespaces).slice(0, 200));
  const acct = await page.textContent("#account");
  check(acct.toLowerCase().includes(USER.toLowerCase()) && /via WalletConnect/.test(acct) && await page.isVisible("#disconnect"), "account from the session, Disconnect shown", acct);

  // The contract's minimum tip (the other e2e raises it to 0.002 GAS on the same Anvil).
  const TIP = (await page.textContent("#minTip")).split(" ")[0];
  const [ti, tf = ""] = TIP.split(".");
  const TIP_WEI = BigInt(ti) * 10n ** 18n + BigInt(tf.padEnd(18, "0"));

  // 2. Cancel in the wallet (MetaMask answers 4001)
  W.mode = "cancel";
  await page.fill("#message", "cancel me"); await page.fill("#tip", TIP);
  await page.click("#send");
  s = await waitStatus(["idle", "error"], 60000, /Cancel|fail|rror|revert|minimum|enough/);
  check(s.state === "idle" && s.text === "Cancelled in the wallet.", "wallet rejects (4001) → quiet 'Cancelled'", s.text);
  W.mode = "sign";

  // 3. Real entry through the wallet, with Neo X fees
  const before = await count();
  await page.fill("#message", "hello over WalletConnect"); await page.fill("#tip", TIP);
  await page.click("#send");
  s = await waitStatus(["ok", "error"], 90000, /Done|fail|rror|revert|Cancel|minimum|enough/);
  check(s.state === "ok" && /Done: entry #\d+ signed/.test(s.text), "entry signed through WalletConnect: receipt + Signed event", s.text);
  check(await count() === before + 1n, "count() went up by one on chain");
  const tx = W.requests.filter((r) => r.method === "eth_sendTransaction").at(-1).params[0];
  check(BigInt(tx.maxPriorityFeePerGas) === 20n * GWEI && BigInt(tx.maxFeePerGas) >= 40n * GWEI && tx.from.toLowerCase() === USER.toLowerCase() && BigInt(tx.value) === TIP_WEI,
    "wallet got Neo X fees (tip 20 gwei, cap ≥ 40 gwei, G7), from = user, value = tip", JSON.stringify({ tip: tx.maxPriorityFeePerGas, cap: tx.maxFeePerGas, gas: tx.gas }));
  const hash = s.text.match(/0x[0-9a-f]{64}/)?.[0];
  const rc = await rpc("eth_getTransactionReceipt", [hash]);
  const onchain = await rpc("eth_getTransactionByHash", [hash]);
  check(rc?.status === "0x1" && BigInt(onchain.maxPriorityFeePerGas) === 20n * GWEI, "on chain: success, tip 20 gwei as asked", `${rc?.status} ${onchain?.maxPriorityFeePerGas}`);
  console.log(`    tx ${hash}: gasUsed ${parseInt(rc.gasUsed, 16)}, effective gas price ${parseInt(rc.effectiveGasPrice, 16) / 1e9} gwei`);

  // 4. Reload: the session comes back without a new QR code
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready, null, { timeout: 30000 });
  s = await waitStatus(["ok", "error", "idle"], 30000);
  check((await page.textContent("#account")).toLowerCase().includes(USER.toLowerCase()) && await page.isHidden("#wcBox") && !(await page.isDisabled("#send")), "reload restores the session (no QR, Sign enabled)", s.text);

  // 5. Disconnect from the page → the wallet's session goes too
  await page.click("#disconnect");
  s = await waitStatus(["idle"], 10000);
  check(s.text === "Disconnected." && await page.isDisabled("#send"), "Disconnect button: page disconnected, Sign disabled", s.text);
  await until(() => sessions().length === 0, 15000, "wallet session deleted");
  pass("wallet saw the session end");
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready);
  check(!(await page.textContent("#account")).toLowerCase().includes(USER.toLowerCase()), "after a reload nothing is restored");

  // 6. A wallet that doesn't know the chain: approves chain 1 only → page warns → Switch → 4902 → add → switch
  W.chains = [1];
  await pairFromPage();
  s = await waitStatus(["idle", "ok", "error"], 30000);
  await page.waitForSelector("#netWarn:not([hidden])", { timeout: 10000 });
  check(/chain 1 \(|chain 1;/.test(await page.textContent("#netWarnText")) && await page.isDisabled("#send"), "wallet on chain 1 → warning + Switch button, Sign disabled", await page.textContent("#netWarnText"));
  await page.click("#switchNet");
  s = await waitStatus(["ok", "error"], 30000);
  const add = W.added.at(-1);
  check(s.state === "ok" && await page.isHidden("#netWarn") && add && parseInt(add.chainId, 16) === CHAIN_ID && add.nativeCurrency?.symbol === "GAS",
    "Switch: 4902 → wallet_addEthereumChain (GAS) → switch → on the page's chain", `${s.text} ${JSON.stringify(add)}`);
  const sw = W.requests.filter((r) => r.method === "wallet_switchEthereumChain");
  check(sw.length >= 2 && sw.every((r) => r.chainId === "eip155:1"), "switch requests went to the wallet on its current chain", JSON.stringify(sw.map((r) => r.chainId)));
  await page.fill("#message", "after adding the chain"); await page.fill("#tip", TIP);
  await page.click("#send");
  s = await waitStatus(["ok", "error"], 90000, /Done|fail|rror|revert|Cancel|minimum|enough/);
  check(s.state === "ok" && /Done: entry/.test(s.text), "entry signed after the add + switch (session updated by the wallet)", s.text);
  W.chains = [CHAIN_ID];

  // 7. Wallet ends the session
  await kit.disconnectSession({ topic: sessions()[0].topic, reason: getSdkError("USER_DISCONNECTED") });
  s = await waitStatus(["idle"], 15000, /ended/);
  check(await page.isDisabled("#send") && await page.isHidden("#disconnect"), "wallet disconnects → page notices, Sign disabled", s.text);

  // 8. Wallet rejects the connection
  W.mode = "reject-session";
  await pairFromPage();
  s = await waitStatus(["idle", "error"], 30000, /cancel|fail|rror/i);
  check(s.state === "idle" && /cancelled in the wallet/i.test(s.text) && await page.isHidden("#wcBox"), "wallet rejects the session (5000) → quiet 'cancelled', QR hidden", s.text);
  W.mode = "sign";

  // 9. Cancel on the page while the QR is up
  await page.selectOption("#walletSel", "walletconnect");
  await page.click("#connect");
  await page.waitForSelector("#wcBox:not([hidden]) #wcQr svg", { timeout: 20000 });
  await page.click("#wcCancel");
  s = await waitStatus(["idle"], 5000);
  check(s.text === "Pairing cancelled." && await page.isHidden("#wcBox"), "Cancel while the QR is shown → box closed", s.text);

  const wcLog = consoleErrors.filter((e) => /^\{time: \d+, level: 50|User rejected|USER_REJECTED|Connection request reset|Proposal expired|rejected/i.test(e));
  const other = consoleErrors.filter((e) => !wcLog.includes(e));
  if (wcLog.length) console.log(`    WalletConnect logged ${wcLog.length} rejection(s) to the console: expected`);
  check(other.length === 0, "no other console errors", other.join(" | ").slice(0, 600));
} catch (e) {
  fail(`e2e-wc crashed: ${e?.stack ?? e}`);
  await page.screenshot({ path: path.join(process.env.E2E_OUT ?? ".", "e2e-wc-failure.png") }).catch(() => {});
} finally {
  await browser.close();
  server.close();
  for (const x of sessions()) await kit.disconnectSession({ topic: x.topic, reason: getSdkError("USER_DISCONNECTED") }).catch(() => {});
}
console.log(failed ? "E2E-WC: FAILED" : "E2E-WC: ALL PASSED");
process.exit(failed);
