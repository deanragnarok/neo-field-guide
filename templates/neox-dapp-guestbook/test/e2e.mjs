// End-to-end test of web/ in headless Chromium with a stand-in EIP-1193 wallet (no browser extension).
// The mock wallet announces itself through EIP-6963, starts on the wrong network (chain 1), answers
// wallet_switchEthereumChain with 4902 until the chain is added (like MetaMask), emits chainChanged /
// accountsChanged, and can be told to cancel (4001).
//   local: node e2e.mjs local <anvil rpc> <contract> <deployBlock> <user> <owner>
//          The wallet forwards eth_sendTransaction to Anvil, which signs for its own dev accounts. No keys.
//   t4:    node e2e.mjs t4 <contract> <deployBlock> <user>
//          Live Neo X T4, read + simulate only: the wallet cancels every send, so nothing is broadcast.
//          E2E_PAGE_URL=<deployed index.html> runs these checks on a deployed copy (e.g. the NeoFS TestNet demo)
//          instead of web/ served locally; the copy's own config.json (T4 demo) is used.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { encodeFunctionData, parseAbi } from "viem";

const [MODE, ...rest] = process.argv.slice(2);
let RPC, CONTRACT, DEPLOY_BLOCK, USER, OWNER, CHAIN_ID;
if (MODE === "local") {
  [RPC, CONTRACT, DEPLOY_BLOCK, USER, OWNER] = rest;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(RPC ?? "")) { console.error("local mode needs a 127.0.0.1 RPC"); process.exit(2); }
} else if (MODE === "t4") {
  [CONTRACT, DEPLOY_BLOCK, USER] = rest;
  RPC = "https://neoxt4seed1.ngd.network";
} else { console.error("usage: node e2e.mjs local|t4 …"); process.exit(2); }
if (!CONTRACT || !USER) { console.error("missing arguments"); process.exit(2); }
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const GWEI = 1_000_000_000n;

let failed = 0;
const pass = (m) => console.log(`  ✅ ${m}`);
const fail = (m) => { console.log(`  ❌ ${m}`); failed = 1; };
const check = (cond, m, extra = "") => (cond ? pass(m) : fail(`${m}${extra ? " — " + extra : ""}`));

let rpcId = 0;   // integer ids: Anvil answers "Invalid request" to a fractional id
async function rpc(method, params = [], url = RPC) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
  return j.result;
}
CHAIN_ID = parseInt(await rpc("eth_chainId"), 16);
const hex = (n) => "0x" + Number(n).toString(16);

// ---------- the stand-in wallet (Node side) ----------
const W = { chainId: 1, known: new Set([1]), account: USER, mode: MODE === "t4" ? "cancel" : "send", added: [], sendRequests: [], switchCalls: 0 };
const READ_ONLY = new Set(["eth_blockNumber", "eth_call", "eth_estimateGas", "eth_getBalance", "eth_getBlockByNumber",
  "eth_getTransactionReceipt", "eth_getTransactionByHash", "eth_maxPriorityFeePerGas", "eth_gasPrice", "eth_getCode",
  "eth_getLogs", "eth_getTransactionCount", "eth_feeHistory"]);
let page;
const emit = (ev, v) => setTimeout(() => page.evaluate(([e, x]) => window.__mockEmit(e, x), [ev, v]).catch(() => {}), 10);
const handlers = {
  async eth_requestAccounts() { return [W.account]; },
  async eth_accounts() { return [W.account]; },
  async eth_chainId() { return hex(W.chainId); },
  async wallet_switchEthereumChain([{ chainId }]) {
    W.switchCalls++;
    const id = parseInt(chainId, 16);
    if (!W.known.has(id)) throw { code: 4902, message: `Unrecognized chain ID "${chainId}". Try adding the chain using wallet_addEthereumChain first.` };
    W.chainId = id; emit("chainChanged", chainId); return null;
  },
  async wallet_addEthereumChain([p]) { W.added.push(p); W.known.add(parseInt(p.chainId, 16)); return null; },
  async eth_sendTransaction([tx]) {
    W.sendRequests.push(tx);
    if (W.mode === "cancel") throw { code: 4001, message: "User rejected the request." };
    if (W.chainId !== CHAIN_ID) throw { code: -32000, message: "wallet is on another chain" };
    if (tx.from?.toLowerCase() !== W.account.toLowerCase()) throw { code: 4100, message: "unknown from" };
    const hash = await rpc("eth_sendTransaction", [tx]);    // Anvil signs for its own dev accounts
    // "lost": the wallet sends it, then its answer never reaches the page (a relay timeout, a closed popup)
    if (W.mode === "lost") { W.lostTx = hash; throw { code: -32603, message: "request timed out" }; }
    return hash;
  },
};
async function walletRequest(method, params) {
  if (handlers[method]) return handlers[method](params ?? []);
  if (W.chainId !== CHAIN_ID) throw { code: -32603, message: `mock wallet on chain ${W.chainId} can't answer ${method}` };
  if (!READ_ONLY.has(method)) throw { code: 4200, message: `unsupported ${method}` };
  return rpc(method, params ?? []);
}

// ---------- static server + config files + misbehaving RPCs ----------
const DEAD = "http://127.0.0.1:9";
let BASE = "";
const configs = () => {
  const c = { chainId: CHAIN_ID, contract: CONTRACT, deployBlock: Number(DEPLOY_BLOCK) };
  if (MODE === "local") return {
    "/config.json": { ...c, chain: { name: "Anvil (e2e)", rpcs: [DEAD, RPC] } },
    "/capped.json": { ...c, chain: { name: "Anvil (capped logs)", rpcs: [BASE + "rpc-capped"] }, logChunk: 1000 },
    "/wrongchain.json": { ...c, chain: { name: "Anvil", rpcs: [BASE + "rpc-wrongchain", RPC] } },
  };
  return { "/config.json": { ...c, rpcs: [DEAD, "https://neoxt4seed1.ngd.network", "https://neoxt4seed2.ngd.network"] } };
};
let cappedRefusals = 0;
async function proxy(req, res, kind) {
  let body = ""; for await (const ch of req) body += ch;
  const j = JSON.parse(body);
  const reply = (o) => { res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }); res.end(JSON.stringify(o)); };
  if (kind === "wrongchain" && j.method === "eth_chainId") return reply({ jsonrpc: "2.0", id: j.id, result: "0x1" });
  if (kind === "capped" && j.method === "eth_getLogs") {
    const f = j.params[0]; const from = BigInt(f.fromBlock); const to = f.toBlock === "latest" ? BigInt(await rpc("eth_blockNumber")) : BigInt(f.toBlock);
    if (to - from + 1n > 4n) { cappedRefusals++; return reply({ jsonrpc: "2.0", id: j.id, error: { code: -32005, message: "query exceeds max block range 4" } }); }
  }
  try { reply({ jsonrpc: "2.0", id: j.id, result: await rpc(j.method, j.params) }); }
  catch (e) { reply({ jsonrpc: "2.0", id: j.id, error: { code: e.code ?? -32000, message: e.message, data: e.data } }); }
}
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  if (p === "/rpc-capped") return proxy(req, res, "capped");
  if (p === "/rpc-wrongchain") return proxy(req, res, "wrongchain");
  const cfg = configs()[p];
  if (cfg) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(cfg)); }
  try {
    const file = path.join(WEB, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    const data = await fs.readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
BASE = `http://127.0.0.1:${server.address().port}/`;

// ---------- browser ----------
const browser = await chromium.launch();
page = await browser.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(m.text())) consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));
await page.exposeFunction("__mockWallet", async (method, params) => {
  try { return { ok: await walletRequest(method, params) }; }
  catch (e) { return { err: { code: e.code, message: e.message, data: e.data } }; }
});
await page.addInitScript(() => {
  const listeners = {};
  const provider = {
    async request({ method, params }) {
      const r = await window.__mockWallet(method, params ?? []);
      if (r.err) { const e = new Error(r.err.message); e.code = r.err.code; e.data = r.err.data; throw e; }
      return r.ok;
    },
    on(ev, fn) { (listeners[ev] ??= []).push(fn); return provider; },
    removeListener(ev, fn) { listeners[ev] = (listeners[ev] ?? []).filter((f) => f !== fn); return provider; },
  };
  window.__mockEmit = (ev, v) => (listeners[ev] ?? []).forEach((f) => f(v));
  const info = { uuid: "0b2f6c1e-mock", name: "Mock EIP-1193 wallet", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", rdns: "test.mock" };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();   // before the page listens: lost on purpose, the page must ask (eip6963:requestProvider)
});

const text = (id) => page.locator("#" + id).textContent();
const statusText = () => text("status");
async function open(cfg = "config.json") {
  const url = process.env.E2E_PAGE_URL ?? BASE;
  await page.goto(url + (cfg === "config.json" ? "" : `?config=${cfg}`));
  await page.waitForFunction(() => document.body.dataset.ready, null, { timeout: 60_000 });
  return page.evaluate(() => document.body.dataset.ready);
}
async function waitStatus(re, ms = 60_000) {
  try { await page.waitForFunction((src) => new RegExp(src).test(document.getElementById("status").textContent), re.source, { timeout: ms }); return true; }
  catch { return false; }
}
async function submit(message, tip) {
  await page.fill("#message", message); await page.fill("#tip", tip);
  await page.evaluate(() => { document.getElementById("status").textContent = ""; });
  await page.click("#send");
}
const rows = () => page.locator("#events tr").count();

if (MODE === "local") {
  console.log(`== e2e local (chain ${CHAIN_ID}, contract ${CONTRACT})`);
  // 1. reads before any wallet, through the RPC fallback
  check(await open() === "1", "page ready without a wallet connection");
  const via = await text("rpcUsed");
  check(via.startsWith(RPC) && /skipped: http:\/\/127\.0\.0\.1:9 down/.test(via), "RPC fallback: dead first RPC skipped", via);
  check(await text("count") === "3" && await text("minTip") === "0.001 GAS", "contract state: 3 entries, min tip 0.001 GAS", `${await text("count")} / ${await text("minTip")}`);
  check(await rows() === 3, "3 Signed events listed", String(await rows()));
  check((await page.locator("#events tr").first().locator("td").nth(4).textContent()) === "third", "newest entry first");
  check(await page.locator("#walletSel option").first().textContent() === "Mock EIP-1193 wallet", "wallet found via EIP-6963 requestProvider");

  // 2. RPC answering for the wrong chain is skipped; capped eth_getLogs ranges are halved
  await open("wrongchain.json");
  check(/skipped: .*rpc-wrongchain is chain 1/.test(await text("rpcUsed")), "RPC on the wrong chain skipped", await text("rpcUsed"));
  await open("capped.json");
  const note = await text("eventsNote");
  check(await rows() === 3 && cappedRefusals > 0 && /chunk [1-4]\)/.test(note), `node with a 4-block getLogs cap: all 3 events (${cappedRefusals} refusals, ${note})`);

  // 3. connect on the wrong network → warning, Sign disabled; switch → 4902 → add → switch
  await open();
  await page.click("#connect");
  await page.waitForFunction(() => !document.getElementById("netWarn").hidden);
  check(/chain 1; this page uses Anvil \(e2e\) \(31337\)/.test(await text("netWarnText")), "wrong network shown", await text("netWarnText"));
  check(await page.locator("#send").isDisabled(), "Sign disabled on the wrong network");
  await page.click("#switchNet");
  await page.waitForFunction(() => document.getElementById("netWarn").hidden, null, { timeout: 10_000 }).catch(() => {});
  const added = W.added[0];
  check(added?.chainId === hex(CHAIN_ID) && added?.nativeCurrency?.symbol === "GAS" && added?.nativeCurrency?.decimals === 18 && W.switchCalls === 2,
    "4902 → wallet_addEthereumChain (GAS, 18 decimals) → switch", JSON.stringify(added));
  check(!(await page.locator("#send").isDisabled()) && /switched/.test(await statusText()), "Sign enabled after the switch");
  check(await page.locator("#ownerBox").isHidden(), "owner box hidden for a non-owner");

  // 4. input checks: nothing reaches the wallet
  await submit("👋".repeat(71), "0.001");
  check(/284 bytes; the limit is 280/.test(await statusText()), "emoji message over 280 bytes refused", await statusText());
  await submit("hi", "1e3");
  check(/Enter an amount/.test(await statusText()), "bad amount refused");
  await submit("hi", "0.0001");
  check(/minimum tip is 0.001 GAS/.test(await statusText()), "tip below the minimum refused");
  check(W.sendRequests.length === 0, "no wallet request for invalid input");

  // 5. stale minimum: owner raises it behind the page's back → simulation decodes TipTooSmall
  const abi = parseAbi(["function setMinTip(uint256)", "function withdraw(address)"]);
  await rpc("eth_sendTransaction", [{ from: OWNER, to: CONTRACT, data: encodeFunctionData({ abi, functionName: "setMinTip", args: [2n * 10n ** 15n] }),
    maxPriorityFeePerGas: hex(20n * GWEI), maxFeePerGas: hex(60n * GWEI) }]);
  await submit("hello", "0.001");
  check(await waitStatus(/Tip too small: sent 0.001 GAS, the minimum is now 0.002 GAS/), "simulate decodes the custom error TipTooSmall", await statusText());
  check(W.sendRequests.length === 0, "nothing sent to the wallet after a failed simulation");

  // 6. cancel in the wallet
  W.mode = "cancel";
  await submit("hello", "0.002");
  check(await waitStatus(/^Cancelled in the wallet\.$/), "cancel (4001) → quiet message", await statusText());
  W.mode = "send";

  // 7. a real sign
  const msg = "gm from the e2e 👋 <b>not bold</b>";
  await submit(msg, "0.0025");
  check(await waitStatus(/^Done: entry #3 signed\. Tx 0x[0-9a-f]{64}/), "sign → receipt → Signed event → Done", await statusText());
  const txHash = (await statusText()).match(/0x[0-9a-f]{64}/)?.[0];
  await page.waitForFunction(() => document.getElementById("count").textContent === "4", null, { timeout: 20_000 }).catch(() => {});   // the page refreshes after "Done"
  const top = page.locator("#events tr").first().locator("td");
  check(await top.nth(4).textContent() === msg && await page.locator("#events b").count() === 0, "new entry listed first, message shown as text (no HTML)", await top.nth(4).textContent());
  check(await top.nth(3).textContent() === "0.0025" && await text("count") === "4", "tip 0.0025 and count 4 after refresh", `${await top.nth(3).textContent()} / ${await text("count")}`);
  const tx = await rpc("eth_getTransactionByHash", [txHash]);
  const rc = await rpc("eth_getTransactionReceipt", [txHash]);
  const sent = W.sendRequests.at(-1);
  check(tx.type === "0x2" && BigInt(tx.maxPriorityFeePerGas) >= 20n * GWEI && BigInt(tx.maxFeePerGas) >= 40n * GWEI && rc.status === "0x1",
    `on chain: type 2, tip ${BigInt(tx.maxPriorityFeePerGas) / GWEI} gwei, cap ${BigInt(tx.maxFeePerGas) / GWEI} gwei, value ${BigInt(tx.value)} wei, gasUsed ${BigInt(rc.gasUsed)} of limit ${BigInt(tx.gas)}`);
  check(BigInt(sent.gas) > BigInt(rc.gasUsed), "page passed its own gas limit (estimate × 1.2)");
  console.log(`RESULT_TX=${txHash}`);

  // 7b. the wallet sends but its answer is lost (G181): the page asks the chain before the wallet opens again. The
  // page keeps nothing in storage, so a reload (the same as a deleted record, G177) must not open the door either.
  const sends0 = W.sendRequests.length;
  W.mode = "lost";
  await submit("lost answer", "0.002");
  check(await waitStatus(/^Outcome unknown: the wallet gave no transaction hash/) && !!W.lostTx, "wallet sent, answer lost → 'outcome unknown, don't sign again'", await statusText());
  W.mode = "send";
  await submit("lost answer", "0.002");
  check(await waitStatus(/^Already signed: entry #4 with this message/) && W.sendRequests.length === sends0 + 1, "second press: the Signed event is found on chain, no wallet request", await statusText());
  await open(); await page.click("#connect");
  await page.waitForFunction(() => document.getElementById("netWarn").hidden && /0x/.test(document.getElementById("account").textContent), null, { timeout: 10_000 }).catch(() => {});
  await submit("lost answer", "0.002");
  check(await waitStatus(/^Already signed: entry #4/) && (await statusText()).includes(W.lostTx) && W.sendRequests.length === sends0 + 1,
    "after a reload (nothing remembered): still found on chain, names the tx, no wallet request", await statusText());
  // still waiting in the mempool (Anvil automine off): the pending nonce blocks it
  await rpc("evm_setAutomine", [false]);
  W.mode = "lost";
  await submit("pending one", "0.002");
  await waitStatus(/^Outcome unknown/);
  W.mode = "send";
  await open(); await page.click("#connect");
  await page.waitForFunction(() => document.getElementById("netWarn").hidden && /0x/.test(document.getElementById("account").textContent), null, { timeout: 10_000 }).catch(() => {});
  await submit("pending one", "0.002");
  check(await waitStatus(/^A transaction from your account is still waiting for a block/) && W.sendRequests.length === sends0 + 2,
    "lost answer, tx still in the mempool, page reloaded → 'still waiting', no wallet request", await statusText());
  await rpc("evm_mine", []); await rpc("evm_setAutomine", [true]);
  await submit("pending one", "0.002");
  check(await waitStatus(/^Already signed: entry #5/) && W.sendRequests.length === sends0 + 2, "after the block: 'already signed', no wallet request", await statusText());
  await page.click("#send");
  check(await waitStatus(/^Done: entry #6 signed/) && W.sendRequests.length === sends0 + 3, "second press after 'already signed' → signs (a deliberate repeat)", await statusText());

  // 8. the wallet changes network on its own → guard; switching back needs no add
  emit("chainChanged", "0x1"); W.chainId = 1;
  await page.waitForFunction(() => !document.getElementById("netWarn").hidden);
  check(await page.locator("#send").isDisabled(), "chainChanged event → Sign disabled");
  await page.click("#switchNet");
  await page.waitForFunction(() => document.getElementById("netWarn").hidden, null, { timeout: 10_000 }).catch(() => {});
  check(W.added.length === 1 && !(await page.locator("#send").isDisabled()), "switch back without a second add");

  // 9. the wallet is on another chain but never said so → viem's chain check stops the send
  W.chainId = 1;
  const before = W.sendRequests.length;
  await submit("should not send", "0.002");
  const caught = await waitStatus(/chain/i);
  check(caught && W.sendRequests.length === before, `silent chain change caught before sending: "${(await statusText()).split("\n")[0].slice(0, 120)}"`);
  W.chainId = CHAIN_ID; emit("chainChanged", hex(CHAIN_ID));
  await page.waitForFunction(() => document.getElementById("netWarn").hidden);

  // 10. switch account to the owner → withdraw; then nothing left
  W.account = OWNER; emit("accountsChanged", [OWNER]);
  await page.waitForFunction(() => !document.getElementById("ownerBox").hidden, null, { timeout: 10_000 }).catch(() => {});
  check(await page.locator("#ownerBox").isVisible() && (await text("account")).toLowerCase() === OWNER.toLowerCase(), "accountsChanged → owner box shown");
  const held = BigInt(await rpc("eth_getBalance", [CONTRACT, "latest"]));
  await page.evaluate(() => { document.getElementById("status").textContent = ""; });
  await page.click("#withdraw");
  check(await waitStatus(/^Done: tips withdrawn/), `withdraw ${Number(held) / 1e18} GAS`, await statusText());
  check(BigInt(await rpc("eth_getBalance", [CONTRACT, "latest"])) === 0n && await text("held") === "0 GAS", "contract balance 0");
  await page.evaluate(() => { document.getElementById("status").textContent = ""; });
  await page.click("#withdraw");
  check(await waitStatus(/There is nothing to withdraw/), "second withdraw: NothingToWithdraw decoded", await statusText());
} else {
  console.log(`== e2e T4 read/simulate (chain ${CHAIN_ID}, contract ${CONTRACT}); the wallet cancels every send`);
  W.known.add(CHAIN_ID);   // a wallet that already has T4
  check(await open() === "1", "page ready against live T4");
  if (process.env.E2E_PAGE_URL) check(/ngd\.network|banelabs/.test(await text("rpcUsed")), `deployed page at ${process.env.E2E_PAGE_URL} reads T4`, await text("rpcUsed"));
  else check(/neoxt4seed1\.ngd\.network.*skipped: http:\/\/127\.0\.0\.1:9 down/.test(await text("rpcUsed")), "RPC fallback on T4", await text("rpcUsed"));
  const count = Number(await text("count"));
  check(count >= 1 && await rows() === Math.min(count, 50), `T4 state: ${count} entries, min tip ${await text("minTip")}, ${await rows()} listed (${await text("eventsNote")})`);
  await page.click("#connect");
  await page.waitForFunction(() => !document.getElementById("netWarn").hidden);
  await page.click("#switchNet");
  await page.waitForFunction(() => document.getElementById("netWarn").hidden, null, { timeout: 15_000 }).catch(() => {});
  check(W.added.length === 0 && W.chainId === CHAIN_ID, "switch to a known T4 without wallet_addEthereumChain");
  const minTip = await text("minTip");
  await submit("simulated only, never sent", minTip.replace(" GAS", ""));
  check(await waitStatus(/^Cancelled in the wallet\.$/), "simulate + gas estimate on T4 passed, wallet asked, cancelled", await statusText());
  const req = W.sendRequests.at(-1);
  if (req) {
    const tip = BigInt(req.maxPriorityFeePerGas), cap = BigInt(req.maxFeePerGas);
    check(tip >= 20n * GWEI && cap >= 40n * GWEI, `fees asked of the wallet on T4: tip ${tip / GWEI} gwei, cap ${cap / GWEI} gwei, gas ${BigInt(req.gas)}, value ${BigInt(req.value)} wei`);
  }
  // an empty account: the simulation fails with insufficient funds, decoded before the wallet opens
  const EMPTY = "0x00000000000000000000000000000000000E2E01";
  const bal = BigInt(await rpc("eth_getBalance", [EMPTY, "latest"]));
  if (bal === 0n) {
    W.account = EMPTY; emit("accountsChanged", [EMPTY]);
    await page.waitForFunction((a) => document.getElementById("account").textContent.toLowerCase() === a.toLowerCase(), EMPTY);
    const n = W.sendRequests.length;
    await submit("from an empty account", minTip.replace(" GAS", ""));
    check(await waitStatus(/Not enough GAS/) && W.sendRequests.length === n, "empty account: 'Not enough GAS' from the simulation, wallet not asked", await statusText());
  } else console.log(`  ⚠️  ${EMPTY} has a balance on T4; empty-account check skipped`);
}

check(consoleErrors.length === 0, "no console errors", consoleErrors.slice(0, 3).join(" | "));
await browser.close(); server.close();
console.log(failed ? "E2E: FAILED" : "E2E: ALL PASSED");
process.exit(failed);
