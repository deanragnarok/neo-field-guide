// End-to-end test of ../index.html in headless Chromium on Anvil, with a stand-in EIP-1193 wallet (no extension).
// The wallet forwards personal_sign and eth_sendTransaction to Anvil, which signs for its own dev accounts (no keys
// here); it can be told to cancel (4001) or to sign with a random nonce like a smart-contract wallet.
// "Return what's left" must leave the session wallet at exactly 0.
//   npm run vendor && node e2e.mjs [anvil port, default 18646]
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { deriveFromSignature, buildMessage } from "@cityofzion/onesig";
import { createPublicClient, http as viemHttp, parseEther, keccak256, toBytes, hexToBytes, bytesToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1";

const PORT = Number(process.argv[2] ?? 18646);
const RPC = `http://127.0.0.1:${PORT}`;
const PAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = "onesig page demo anvil";
// Anvil's public dev accounts #0 (owner) and #2 (payee); #0's key is only used to sign like a "random-nonce" wallet.
const KEY0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const OWNER = privateKeyToAccount(KEY0).address;
const PAYEE = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

let failed = 0;
const check = (ok, m, extra = "") => { console.log(`  ${ok ? "✅" : "❌"} ${m}${extra ? " — " + extra : ""}`); if (!ok) failed = 1; };
let rpcId = 0;
async function rpc(method, params = []) {
  const j = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) }).then((r) => r.json());
  if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code });
  return j.result;
}

// ---------- the stand-in wallet ----------
const W = { mode: "ok", signs: 0, sends: [] };
const handlers = {
  eth_requestAccounts: async () => [OWNER],
  eth_accounts: async () => [OWNER],
  async personal_sign([msgHex, addr]) {
    W.signs++;
    if (W.mode === "cancel") throw { code: 4001, message: "User rejected the request." };
    if (W.mode === "random") {   // ERC-1271-like: a valid signature, but a different one every time
      const m = Buffer.from(msgHex.slice(2), "hex");
      const h = hexToBytes(keccak256(new Uint8Array([...toBytes(`\x19Ethereum Signed Message:\n${m.length}`), ...m])));
      const s = secp256k1.sign(h, hexToBytes(KEY0), { extraEntropy: true });
      return bytesToHex(new Uint8Array([...s.toCompactRawBytes(), 27 + s.recovery]));
    }
    return rpc("personal_sign", [msgHex, addr]);
  },
  async eth_sendTransaction([tx]) { W.sends.push(tx); if (W.mode === "cancel") throw { code: 4001, message: "User rejected the request." }; return rpc("eth_sendTransaction", [tx]); },
};
const walletRequest = async (method, params) => {
  try { return { result: handlers[method] ? await handlers[method](params ?? []) : await rpc(method, params ?? []) }; }
  catch (e) { return { error: { code: e.code ?? -32603, message: e.message } }; }
};

// ---------- Anvil, static server, browser ----------
const anvil = spawn("anvil", ["--port", String(PORT), "--silent"], { stdio: "ignore" });
const server = http.createServer(async (req, res) => {
  const p = path.join(PAGE_DIR, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!p.startsWith(PAGE_DIR)) { res.writeHead(403).end(); return; }
  try { res.writeHead(200, { "content-type": p.endsWith(".js") ? "text/javascript" : "text/html" }).end(await fs.readFile(p)); }
  catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const URL_ = `http://127.0.0.1:${server.address().port}/?rpc=${encodeURIComponent(RPC)}&chainId=31337&app=${encodeURIComponent(APP)}`;
const browser = await chromium.launch();
try {
  for (let i = 0; ; i++) { try { await rpc("eth_chainId"); break; } catch { if (i > 50) throw new Error("anvil didn't start"); await new Promise((r) => setTimeout(r, 200)); } }
  const pub = createPublicClient({ transport: viemHttp(RPC) });
  const expected = deriveFromSignature(await privateKeyToAccount(KEY0).signMessage({ message: buildMessage({ app: APP, owner: OWNER }) }), { app: APP, owner: OWNER });
  const ctx = await browser.newContext();
  await ctx.exposeFunction("__wallet", walletRequest);
  await ctx.addInitScript(() => {
    window.ethereum = { isStandIn: true, on() {}, removeListener() {},
      request: async ({ method, params }) => { const r = await window.__wallet(method, params); if (r.error) throw Object.assign(new Error(r.error.message), r.error); return r.result; } };
  });
  const page = await ctx.newPage();
  const statusText = () => page.locator("#status").textContent();
  const waitStatus = (re) => page.waitForFunction((s) => new RegExp(s).test(document.getElementById("status").textContent), re.source, { timeout: 20000 });

  console.log("== first visit: connect, create (two signatures), only the address is cached");
  await page.goto(URL_);
  await page.click("#connect"); await waitStatus(/Connected/);
  await page.click("#create"); await waitStatus(/ready|wallet|Cancel/i);
  await waitStatus(/ready/);
  check(W.signs === 2, "first derive asks for two signatures (assertDeterministic)", `${W.signs}`);
  check((await page.locator("#session").textContent()) === expected.address, "page wallet = deriveFromSignature in Node", expected.address);
  const stored = await page.evaluate(() => Object.entries(localStorage));
  check(stored.length === 1 && stored[0][1] === expected.address, "localStorage holds the address only", JSON.stringify(stored));
  check(!JSON.stringify(stored).toLowerCase().includes(expected.privateKey.slice(2).toLowerCase()) && !/0x[0-9a-f]{64}/i.test(JSON.stringify(stored)), "no key in localStorage");

  console.log("== reload: one signature, same wallet");
  W.signs = 0;
  await page.reload(); await page.click("#connect"); await waitStatus(/Connected/);
  await page.click("#create"); await waitStatus(/ready/);
  check(W.signs === 1 && (await page.locator("#session").textContent()) === expected.address, "re-derivation with one signature matches the cache", `${W.signs}`);

  console.log("== fund from the owner, pay from the session wallet (no popup), cap");
  await page.click("#fund"); await waitStatus(/Funded|rror|Cancel/);
  const fundTx = W.sends.at(-1);
  check(/Funded/.test(await statusText()) && BigInt(fundTx.maxPriorityFeePerGas) >= 20_000_000_000n, "fund through the wallet with tip ≥ 20 gwei", `${BigInt(fundTx.maxPriorityFeePerGas)}`);
  const before = await pub.getBalance({ address: PAYEE });
  const sendsBefore = W.sends.length;
  await page.fill("#to", PAYEE); await page.fill("#amount", "0.004"); await page.click("#pay"); await waitStatus(/Paid|Failed|rror/);
  const paidHash = (await statusText()).match(/0x[0-9a-f]{64}/)?.[0];
  check(/Paid/.test(await statusText()) && (await pub.getBalance({ address: PAYEE })) - before === parseEther("0.004") && W.sends.length === sendsBefore, "session wallet pays with no wallet popup", paidHash);
  const payTx = await pub.getTransaction({ hash: paidHash });
  check(payTx.from.toLowerCase() === expected.address.toLowerCase() && payTx.maxPriorityFeePerGas >= 20_000_000_000n, "sent from the session wallet with tip ≥ 20 gwei");
  await page.fill("#amount", "0.5"); await page.click("#pay"); await waitStatus(/between/);
  check(true, "a payment above the 0.01 GAS cap is refused by the page");

  console.log("== return what's left: a legacy send empties the session wallet to 0 (G192)");
  const left = await pub.getBalance({ address: expected.address });
  const ownerBefore = await pub.getBalance({ address: OWNER });
  const sendsBeforeSweep = W.sends.length;
  await page.click("#sweep"); await waitStatus(/Returned|Failed|rror|Nothing/);
  const sweepHash = (await statusText()).match(/0x[0-9a-f]{64}/)?.[0];
  check(/Returned/.test(await statusText()) && W.sends.length === sendsBeforeSweep, "returned with no wallet popup", sweepHash);
  const sweepTx = await pub.getTransaction({ hash: sweepHash });
  const sweepRc = await pub.getTransactionReceipt({ hash: sweepHash });
  check(sweepTx.type === "legacy" && sweepTx.to.toLowerCase() === OWNER.toLowerCase(), "a legacy-type transaction to the owner", sweepTx.type);
  check((await pub.getBalance({ address: expected.address })) === 0n, "session wallet balance is exactly 0 afterwards");
  check((await pub.getBalance({ address: OWNER })) - ownerBefore === left - sweepRc.gasUsed * sweepRc.effectiveGasPrice,
        "the owner got the balance minus the fee", `${left} − ${sweepRc.gasUsed} × ${sweepRc.effectiveGasPrice}`);
  check(sweepTx.gasPrice >= 40_000_000_000n, "gas price ≥ 40 gwei (Neo X legacy minimum, G7)", `${sweepTx.gasPrice}`);
  await page.click("#sweep"); await waitStatus(/Nothing to return/);
  check(true, "an empty session wallet: 'Nothing to return', no transaction");

  console.log("== cancel, then a non-deterministic wallet");
  await page.click("#forget"); W.mode = "cancel";
  await page.click("#create"); await waitStatus(/Cancelled/);
  check((await page.locator("#session").textContent()) === "–", "cancel → quiet message, no wallet");
  W.mode = "random";
  await page.click("#create"); await waitStatus(/deterministic/);
  check((await page.locator("#session").textContent()) === "–" && (await page.evaluate(() => localStorage.length)) === 0, "random-nonce wallet refused (NonDeterministicWalletError), nothing cached");
} catch (e) { console.log("  ❌ " + (e.stack ?? e)); failed = 1; }
finally { await browser.close(); server.close(); anvil.kill(); }
console.log(failed ? "FAILED" : "ALL PASS");
process.exit(failed);
