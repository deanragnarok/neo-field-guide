// End-to-end test of web/ in headless Chromium with a stand-in EIP-1193 wallet (no browser extension).
//   local: node e2e.mjs local <anvil rpc> <contract> <deployBlock>
//          Anvil must be started with --timestamp <about 2000 s ago> --gas-limit 60000000, period 600, minimum 0.01 GAS.
//          The wallet forwards eth_sendTransaction to Anvil, which signs for its own dev accounts. No keys.
//   t4:    node e2e.mjs t4 <contract> <deployBlock> <user>
//          Live Neo X T4, read + simulate only: the wallet cancels every send, so nothing is broadcast.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { encodeFunctionData, decodeFunctionResult, parseAbi } from "viem";
import { withMargin } from "../web/neox.js";

const [MODE, ...rest] = process.argv.slice(2);
let RPC, CONTRACT, DEPLOY_BLOCK, USER;
const ALICE = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", BOB = "0x90F79bf6EB2c4f870365E785982E1f101E93b906"; // Anvil dev accounts
const FILLER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", DEV9 = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720";
if (MODE === "local") {
  [RPC, CONTRACT, DEPLOY_BLOCK] = rest; USER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(RPC ?? "")) { console.error("local mode needs a 127.0.0.1 RPC"); process.exit(2); }
} else if (MODE === "t4") { [CONTRACT, DEPLOY_BLOCK, USER] = rest; RPC = "https://neoxt4seed1.ngd.network"; }
if (!CONTRACT || !USER) { console.error("usage: node e2e.mjs local <rpc> <contract> <block> | t4 <contract> <block> <user>"); process.exit(2); }
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const GWEI = 1_000_000_000n, MIN = 10n ** 16n;
const abi = parseAbi(["function deposit(uint256) payable", "function settle()", "function round() view returns (uint256)",
  "function pot() view returns (uint256)", "function last() view returns (address)", "function deadline() view returns (uint64)",
  "function owed(address) view returns (uint256)"]);

let failed = 0;
const check = (cond, m, extra = "") => { console.log(`  ${cond ? "✅" : "❌"} ${m}${!cond && extra !== "" ? " — " + extra : ""}`); if (!cond) failed = 1; };
let rpcId = 0;
async function rpc(method, params = []) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
  return j.result;
}
const hex = (n) => "0x" + BigInt(n).toString(16);
const CHAIN_ID = parseInt(await rpc("eth_chainId"), 16);
const FEES = { maxPriorityFeePerGas: hex(20n * GWEI), maxFeePerGas: hex(60n * GWEI) };
const read = async (functionName, args = []) => decodeFunctionResult({ abi, functionName, data: await rpc("eth_call", [{ to: CONTRACT, data: encodeFunctionData({ abi, functionName, args }) }, "latest"]) });
const depositTx = (from, round, value = MIN) => ({ from, to: CONTRACT, value: hex(value), data: encodeFunctionData({ abi, functionName: "deposit", args: [round] }), gas: hex(200_000), ...FEES });
const latest = () => rpc("eth_getBlockByNumber", ["latest", false]);
const now = () => Math.floor(Date.now() / 1000);

// ---------- the stand-in wallet (Node side) ----------
const W = { chainId: 1, known: new Set([1]), account: USER, mode: MODE === "t4" ? "cancel" : "send", added: [], sent: [], hashes: [] };
let page;
const emit = (ev, v) => page.evaluate(([e, x]) => window.__mockEmit(e, x), [ev, v]);
const handlers = {
  async eth_requestAccounts() { return [W.account]; }, async eth_accounts() { return [W.account]; },
  async eth_chainId() { return hex(W.chainId); },
  async wallet_switchEthereumChain([{ chainId }]) {
    const id = parseInt(chainId, 16);
    if (!W.known.has(id)) throw { code: 4902, message: "Unrecognized chain ID" };
    W.chainId = id; setTimeout(() => emit("chainChanged", chainId).catch(() => {}), 10); return null;
  },
  async wallet_addEthereumChain([p]) { W.added.push(p); W.known.add(parseInt(p.chainId, 16)); return null; },
  async eth_sendTransaction([tx]) {
    W.sent.push(tx);
    if (W.mode === "cancel") throw { code: 4001, message: "User rejected the request." };
    if (W.chainId !== CHAIN_ID) throw { code: -32000, message: "wallet is on another chain" };
    const h = await rpc("eth_sendTransaction", [tx]); W.hashes.push(h);
    if (W.mode === "lost") throw { code: -32603, message: "request timed out" };
    return h;
  },
};
async function walletRequest(method, params) {
  if (handlers[method]) return handlers[method](params ?? []);
  throw { code: 4200, message: `unsupported ${method}` };       // the page reads through its own RPCs
}

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  if (p === "/config.json") {
    const c = { chainId: CHAIN_ID, contract: CONTRACT, deployBlock: Number(DEPLOY_BLOCK), pollMs: MODE === "t4" ? 4000 : 400 };
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(MODE === "t4" ? c : { ...c, chain: { name: "Anvil (e2e)", rpcs: ["http://127.0.0.1:9", RPC] } }));
  }
  try {
    const data = await fs.readFile(path.join(WEB, path.normalize(p).replace(/^(\.\.[/\\])+/, "")));
    res.writeHead(200, { "content-type": types[path.extname(p)] ?? "application/octet-stream" }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
page = await browser.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(m.text())) consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));
await page.exposeFunction("__mockWallet", async (method, params) => {
  try { return { ok: await walletRequest(method, params) }; } catch (e) { return { err: { code: e.code, message: e.message, data: e.data } }; }
});
await page.addInitScript(() => {
  const listeners = {};
  const provider = {
    async request({ method, params }) {
      const r = await window.__mockWallet(method, params ?? []);
      if (r.err) { const e = new Error(r.err.message); e.code = r.err.code; e.data = r.err.data; throw e; }
      return r.ok;
    },
    on(ev, fn) { (listeners[ev] ??= []).push(fn); }, removeListener(ev, fn) { listeners[ev] = (listeners[ev] ?? []).filter((f) => f !== fn); },
  };
  window.__mockEmit = (ev, v) => (listeners[ev] ?? []).forEach((f) => f(v));
  window.addEventListener("eip6963:requestProvider", () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider",
    { detail: Object.freeze({ info: { uuid: "mock", name: "Mock wallet", rdns: "test.mock" }, provider }) })));
});

const text = (id) => page.locator("#" + id).textContent();
const until = async (fn, arg, ms = 15_000) => { try { await page.waitForFunction(fn, arg, { timeout: ms }); return true; } catch { return false; } };
const waitStatus = (re) => until((src) => new RegExp(src).test(document.getElementById("status").textContent), re.source, MODE === "t4" ? 60_000 : 15_000);
const waitPhase = (p) => until((x) => document.body.dataset.phase === x, p);
const waitText = (id, t) => until(([i, x]) => document.getElementById(i).textContent.includes(x), [id, t]);
const clear = () => page.evaluate(() => { document.getElementById("status").textContent = ""; });
const press = async (id) => { await clear(); await page.click("#" + id); };
const enabled = async (id) => !(await page.locator("#" + id).isDisabled());
async function open() {
  await page.goto(BASE); await until(() => document.body.dataset.ready, null, 60_000);
  return page.evaluate(() => document.body.dataset.ready);
}
async function sentOne(n) { for (let i = 0; i < 100 && W.sent.length < n; i++) await new Promise((r) => setTimeout(r, 100)); return W.sent.length === n; }
async function connectAndSwitch() {
  await page.click("#connect"); await until(() => !document.getElementById("netWarn").hidden);
  const blocked = !(await enabled("send"));
  await page.click("#switchNet"); await until(() => document.getElementById("netWarn").hidden);
  return blocked;
}

if (MODE === "local") {
  console.log(`== e2e local (chain ${CHAIN_ID}, contract ${CONTRACT})`);
  check(await open() === "1" && /skipped: http:\/\/127\.0\.0\.1:9 down/.test(await text("rpcUsed")), "page ready without a wallet, dead first RPC skipped", await text("status"));
  check(await waitPhase("empty") && /nobody yet/.test(await text("leader")) && await text("minDeposit") === "0.01 GAS" && /10:00/.test(await text("period")), "empty round: rules shown");
  check(await connectAndSwitch() && W.added[0]?.nativeCurrency?.symbol === "GAS" && await enabled("send") && !(await enabled("settle")), "wrong network → Deposit disabled → add + switch → enabled; Pay stays disabled");

  await page.fill("#amount", "0.009"); await press("send");
  check(await waitStatus(/minimum deposit is 0\.01 GAS/) && W.sent.length === 0, "too small: refused before the wallet opens");
  await page.fill("#amount", "0.02");
  W.mode = "cancel"; await press("send");
  check(await waitStatus(/^Cancelled in the wallet/), "cancel → quiet message"); W.mode = "send";

  // Chain time is about 2000 s behind this machine's clock: by wall clock every deadline has already passed.
  await rpc("eth_sendTransaction", [depositTx(ALICE, 1n)]);
  check(await waitPhase("waiting") && /until then a deposit can still get in/.test(await text("phase")) && !(await enabled("settle")) && await enabled("send"),
    "deadline passed by the clock but not by any block: not called over, Pay disabled, Deposit open", await text("phase"));
  await press("send");
  check(await waitStatus(/^You lead round 1 with 0\.03 GAS in the pot\..*the pot is yours/), "a deposit in that gap gets in and leads", await text("status"));
  const sent = W.sent.at(-1);
  check(BigInt(sent.maxPriorityFeePerGas) === 20n * GWEI && BigInt(sent.maxFeePerGas) >= 40n * GWEI, "Neo X fees: tip 20 gwei, cap at least 40");
  check(await waitText("events", "deposit") && await page.locator("#events tr").count() === 2, "history lists both deposits");
  let n = W.sent.length; await press("send");
  check(await waitStatus(/already leading this round/) && W.sent.length === n, "leader presses Deposit again: asked first");

  // one second before, then exactly at the deadline
  let D = Number(await read("deadline"));
  await rpc("evm_setNextBlockTimestamp", [D - 1]); await rpc("evm_mine");
  await new Promise((r) => setTimeout(r, 900));
  check(await page.evaluate(() => document.body.dataset.phase) === "waiting" && !(await enabled("settle")), "block one second before the deadline: still not over");
  await rpc("evm_setNextBlockTimestamp", [D]); await rpc("evm_mine");
  check(await waitPhase("over") && /you won 0\.03 GAS/.test(await text("phase")) && await enabled("settle") && !(await enabled("send")), "block stamped exactly at the deadline: over, Pay enabled, Deposit disabled", await text("phase"));
  // anyone can pay: BOB presses, USER gets it
  W.account = BOB; await emit("accountsChanged", [BOB]); await waitText("account", BOB);
  const before = BigInt(await rpc("eth_getBalance", [USER, "latest"])); await press("settle");
  check(await waitStatus(/^Round 1: 0\.03 GAS paid to 0x3C44/) && BigInt(await rpc("eth_getBalance", [USER, "latest"])) - before === 3n * MIN, "somebody else presses Pay: the pot goes to the leader", await text("status"));
  check(await waitPhase("empty") && await waitText("round", "2"), "round 2 waits for its first deposit");
  W.account = USER; await emit("accountsChanged", [USER]); await waitText("account", USER);

  // round 2: closing, then a deposit that is mined after the deadline
  await rpc("evm_setNextBlockTimestamp", [now() - 575]); await rpc("eth_sendTransaction", [depositTx(ALICE, 2n)]);
  check(await waitPhase("closing") && /may arrive too late/.test(await text("phase")), "last seconds: the page says a deposit may be too late", await text("phase"));
  D = Number(await read("deadline"));
  await rpc("evm_setAutomine", [false]); n = W.sent.length; const lateBalance = BigInt(await rpc("eth_getBalance", [USER, "latest"]));
  await press("send"); await sentOne(n + 1);
  await rpc("evm_setNextBlockTimestamp", [D + 3]); await rpc("evm_mine"); await rpc("evm_setAutomine", [true]);
  check(await waitStatus(/arrived too late or the round changed/) && lateBalance - BigInt(await rpc("eth_getBalance", [USER, "latest"])) < 2n * 10n ** 15n, "signed in time, mined after the deadline: refused, only the fee is gone", await text("status"));
  await waitPhase("over"); await press("settle"); await waitStatus(/^Round 2: 0\.01 GAS paid/);

  // round 3: the same-second estimate (G208), measured on this contract
  await rpc("eth_sendTransaction", [depositTx(BOB, 3n)]);
  const t = Number((await latest()).timestamp); const again = depositTx(BOB, 3n); delete again.gas;
  const est = (time) => rpc("eth_estimateGas", [again, "latest", null, { time: hex(time) }]).then(BigInt);
  const same = await est(t), later = await est(t + 20);
  check(later - same === 2800n, `estimate in the same second ${same}, 20 s later ${later}: ${later - same} gas short`);
  await rpc("evm_setNextBlockTimestamp", [t + 20]);
  let h = await rpc("eth_sendTransaction", [{ ...again, gas: hex(same) }]); let rc = await rpc("eth_getTransactionReceipt", [h]);
  check(rc.status === "0x0", "sent with the bare same-second estimate: out of gas");
  await rpc("evm_setNextBlockTimestamp", [t + 40]);
  h = await rpc("eth_sendTransaction", [{ ...again, gas: hex(withMargin(same)) }]); rc = await rpc("eth_getTransactionReceipt", [h]);
  check(rc.status === "0x1", "sent with the page's margin: goes through");

  // full blocks (G215): big transactions plus a small one fill a 60M block at the lowest tip and leave 30,000 gas: too little for a deposit, enough for a plain transfer
  const BURN = "0x00000000000000000000000000000000000b0123"; await rpc("anvil_setCode", [BURN, "0x5b600056"]);
  await rpc("anvil_setBalance", [FILLER, hex(10n ** 24n)]);
  const fill = async (tip) => { for (const gas of [15_000_000, 15_000_000, 15_000_000, 14_800_000, 170_000]) await rpc("eth_sendTransaction", [{ from: FILLER, to: BURN, gas: hex(gas), maxPriorityFeePerGas: hex(tip * GWEI), maxFeePerGas: hex(1000n * GWEI) }]); };
  await rpc("evm_setAutomine", [false]);
  await fill(20n); await rpc("evm_mine"); const b1 = await latest();
  await fill(20n); const plain = await rpc("eth_sendTransaction", [{ ...depositTx(ALICE, 3n), maxFeePerGas: hex(1000n * GWEI) }]);   // the usual tip, sent after the fillers
  n = W.sent.length; await press("send"); await sentOne(n + 1); const bid = W.sent.at(-1);
  const said = await waitStatus(/Sent 0x/);
  await rpc("evm_mine");
  const inBlock = async (x) => !!(await rpc("eth_getTransactionReceipt", [x]).catch(() => null));
  check(BigInt(b1.gasUsed) === 59_970_000n && said && BigInt(bid.maxPriorityFeePerGas) === 25n * GWEI, "full block seen → the page offers 25 gwei instead of 20", `${BigInt(b1.gasUsed)} / ${BigInt(bid.maxPriorityFeePerGas)}`);
  check(await inBlock(W.hashes.at(-1)) && !(await inBlock(plain)), "next full block: the page's deposit is in, one with the usual tip is left out");
  check(await waitStatus(/^You lead round 3/), "and it leads", await text("status"));
  await rpc("evm_mine"); await rpc("evm_mine");

  // blocks filled at 300 gwei plus one tiny transaction at the minimum: the bid follows the 300, not the tiny one
  const fillDear = async () => { await fill(300n); return rpc("eth_sendTransaction", [{ from: DEV9, to: DEV9, gas: hex(21_000), ...FEES }]); };
  await rpc("eth_sendTransaction", [depositTx(BOB, 3n)]); await rpc("evm_mine"); await waitText("leader", BOB);
  const tiny = await fillDear(); await rpc("evm_mine");
  n = W.sent.length; await press("send"); await sentOne(n + 1);
  check(await inBlock(tiny) && BigInt(W.sent.at(-1).maxPriorityFeePerGas) === 375n * GWEI, "one tiny cheap transaction in a block filled at 300 gwei: the page still bids 375", String(BigInt(W.sent.at(-1).maxPriorityFeePerGas)));
  await waitStatus(/Sent 0x/); await rpc("evm_mine"); await waitStatus(/^You lead round 3/);

  // blocks fill up after sending: the page names "Speed up"; the replacement counts as the deposit; a cancel doesn't
  await rpc("eth_sendTransaction", [depositTx(BOB, 3n)]); await rpc("evm_mine"); await rpc("evm_mine"); await waitText("leader", BOB);
  for (const [what, cancel] of [["Speed up", false], ["Cancel", true]]) {
    n = W.sent.length; await press("send"); await sentOne(n + 1); const stuck = W.sent.at(-1);
    await waitStatus(/Sent 0x/); const nonce = (await rpc("eth_getTransactionByHash", [W.hashes.at(-1)])).nonce;
    await fillDear(); await rpc("evm_mine");
    const told = await waitStatus(/blocks are full and others pay more.*"Speed up".*at least 375 gwei/);
    const higher = { maxPriorityFeePerGas: hex(375n * GWEI), maxFeePerGas: hex(415n * GWEI) };
    const potBefore = await read("pot");
    await rpc("eth_sendTransaction", [cancel ? { from: USER, to: USER, value: "0x0", gas: hex(21_000), nonce, ...higher } : { ...stuck, nonce, ...higher }]);
    await fillDear(); await rpc("evm_mine");
    if (!cancel) check(told && await waitStatus(/^You lead round 3/) && await read("pot") - potBefore === 2n * MIN, `stuck behind full blocks → told to ${what}; the replacement gets in, one deposit in the pot`, await text("status"));
    else check(told && await waitStatus(/^You cancelled it in the wallet: nothing was deposited/) && await read("pot") === potBefore, "stuck, then cancelled in the wallet: 'nothing was deposited'", await text("status"));
    await rpc("evm_mine"); await rpc("evm_mine"); await rpc("evm_mine");
    if (!cancel) { await rpc("eth_sendTransaction", [depositTx(BOB, 3n)]); await rpc("evm_mine"); await rpc("evm_mine"); await waitText("leader", BOB); }
  }
  await rpc("evm_setAutomine", [true]);

  // a lost wallet answer; a reload; still waiting in the mempool
  await rpc("evm_setAutomine", [false]); W.mode = "lost"; n = W.sent.length;
  await rpc("evm_mine"); await press("send");
  check(await waitStatus(/^Outcome unknown: the wallet gave no transaction hash/), "wallet sent, answer lost → outcome unknown", await text("status")); W.mode = "send";
  await open(); await page.click("#connect"); await waitText("account", USER); await until(() => !document.getElementById("send").disabled); await press("send");
  check(await waitStatus(/still waiting for a block/) && W.sent.length === n + 1, "after a reload, tx still in the mempool: no second deposit", await text("status"));
  await rpc("evm_mine"); await rpc("evm_setAutomine", [true]); await waitText("leader", "(you)"); await press("send");
  check(await waitStatus(/already leading/) && W.sent.length === n + 1, "once mined: the page says you already lead");

  // a winner that refuses GAS
  const STONE = "0x00000000000000000000000000000000000b0456"; await rpc("anvil_setBalance", [STONE, hex(10n ** 18n)]); await rpc("anvil_impersonateAccount", [STONE]);
  await rpc("eth_sendTransaction", [depositTx(STONE, 3n)]); await rpc("anvil_setCode", [STONE, "0x60006000fd"]);
  D = Number(await read("deadline")); await rpc("evm_setNextBlockTimestamp", [D + 60]); await rpc("evm_mine");
  const pot = await read("pot"); await waitPhase("over"); await press("settle");
  check(await waitStatus(/account refused the transfer.*waits there/) && await read("owed", [STONE]) === pot && await waitText("events", "waiting for the winner"), "winner refuses GAS: credited, the game goes on", await text("status"));
  await rpc("anvil_setCode", [STONE, "0x"]);     // so Anvil lets this address send (EIP-3607)
  W.account = STONE; await emit("accountsChanged", [STONE]); await until(() => !document.getElementById("owedBox").hidden);
  await press("withdraw"); check(await waitStatus(/Enter the address/), "withdraw asks for a recipient");
  await page.fill("#owedTo", ALICE); const a0 = BigInt(await rpc("eth_getBalance", [ALICE, "latest"])); await press("withdraw");
  check(await waitStatus(/GAS sent to 0x7099/) && BigInt(await rpc("eth_getBalance", [ALICE, "latest"])) - a0 === pot && BigInt(await rpc("eth_getBalance", [CONTRACT, "latest"])) === 0n, "withdrawn elsewhere, contract empty", await text("status"));

  // the warning for a pot worth stuffing blocks for
  W.account = USER; await emit("accountsChanged", [USER]);
  check(await page.locator("#potWarn").isHidden(), "no warning on a small pot");
  await rpc("anvil_setBalance", [ALICE, hex(10n ** 24n)]); await rpc("eth_sendTransaction", [depositTx(ALICE, 4n, 20n * 10n ** 18n)]);
  check(await until(() => !document.getElementById("potWarn").hidden) && /Large pot: for about/.test(await text("potWarn")), "20 GAS in the pot: the page warns well below the cost");

  await emit("chainChanged", "0x1"); check(!(await enabled("send")), "wallet changes network → Deposit disabled");
} else {
  console.log(`== e2e T4 read/simulate (chain ${CHAIN_ID}, contract ${CONTRACT}); the wallet cancels every send`);
  W.known.add(CHAIN_ID);
  check(await open() === "1", "page ready against live T4", await text("status"));
  console.log(`     round ${await text("round")}, pot ${await text("pot")}, phase ${await page.evaluate(() => document.body.dataset.phase)}, ${await page.locator("#events tr").count()} history rows`);
  await connectAndSwitch();
  if (await page.evaluate(() => document.body.dataset.phase) === "over") await press("settle"); else await press("send");
  check(await waitStatus(/^Cancelled in the wallet/) && W.sent.length === 1, "simulation and gas estimate passed, wallet asked, cancelled", await text("status"));
}
check(consoleErrors.length === 0, "no console errors", consoleErrors.slice(0, 3).join(" | "));
await browser.close(); server.close();
console.log(failed ? "E2E: FAILED" : "E2E: ALL PASSED");
process.exit(failed);
