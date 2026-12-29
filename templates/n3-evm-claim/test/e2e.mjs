// web/ and relayer/ end to end on a NeoGo privnet, in headless Chromium, without extensions. A stand-in MetaMask (EIP-6963)
// signs with viem and Anvil's published dev accounts; a stand-in NEP-21 wallet signs with neon-dappkit and NeoGo's public
// test wallet; the real relayer sends with neo-go. The page reads through a proxy served here, so a test can make the
// node lie. Usage: node e2e.mjs <rpc> <nep6 wallet> <wallet config> <address> <contract>. Local chains only.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { mnemonicToAccount } from "viem/accounts";
import { NeonInvoker } from "@cityofzion/neon-dappkit";
import { wallet } from "@cityofzion/neon-js";
import { createRelayer, jsonRpc, neoGoSign, serve } from "../relayer/relayer.mjs";

const [RPC, WALLET, WALLET_CONFIG, SENDER, CONTRACT] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+/.test(RPC ?? "") || !CONTRACT) { console.error("usage: node e2e.mjs <local rpc> <wallet.json> <wallet config> <address> <contract>"); process.exit(2); }
const OUT = process.env.E2E_OUT ?? ".";
let failed = 0;
const check = (cond, m, extra = "") => { console.log(`  ${cond ? "✅" : "❌"} ${m}${cond || !extra ? "" : " — " + extra}`); if (!cond) failed = 1; };

const rpc = jsonRpc(RPC);
const MAGIC = (await rpc("getversion", [])).protocol.network;
const dev = (i) => mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i });   // Anvil's public dev phrase
const senderHash = "0x" + wallet.getScriptHashFromAddress(SENDER);
const fresh = (n) => wallet.getAddressFromScriptHash(String(n).padStart(2, "0").repeat(20));   // recipients nobody holds a key for
const gasOf = async (a) => Number((await rpc("invokefunction", ["0xd2a4cff31913016155e38e474a2c06d08be276cf", "balanceOf",
  [{ type: "Hash160", value: "0x" + wallet.getScriptHashFromAddress(a) }]])).stack[0].value) / 1e8;

// ---------- a node that can lie ----------
const lie = { message: false };
const proxy = http.createServer(async (req, res) => {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  let body = ""; for await (const ch of req) body += ch;
  const j = JSON.parse(body);
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body })).json();
  if (lie.message && j.method === "invokefunction" && j.params[1] === "claimMessage")   // the thief's recipient in the text
    r.result.stack[0].value = btoa(atob(r.result.stack[0].value).replace(/To: N\w+/, `To: ${fresh(99)}`));
  res.writeHead(200, { "content-type": "application/json", ...cors }); res.end(JSON.stringify(r));
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));

const relay = { calls: 0 };
const realSign = neoGoSign({ rpcUrl: RPC, address: SENDER, walletConfig: WALLET_CONFIG });
const claim = createRelayer({ contract: CONTRACT, relayer: senderHash, rpc, sign: (ctx) => { relay.calls++; return realSign(ctx); } });
const server = await serve({ claim, port: Number(process.env.PAGE_PORT ?? 8788), config: { network: MAGIC, contract: CONTRACT, rpc: [`http://127.0.0.1:${proxy.address().port}`], relayer: "claim", waitSeconds: 20 } });
const PAGE = `http://127.0.0.1:${server.address().port}/`;

// ---------- stand-in wallets ----------
const E = { account: 5, signer: null, cancel: false, texts: [] };
const nep6 = JSON.parse(await fs.readFile(WALLET, "utf8"));
const account = new wallet.Account(nep6.accounts.find((a) => a.address === SENDER).key);
await account.decrypt(process.env.NEO_WALLET_PASSWORD ?? "");   // NeoGo's public test wallet
const invoker = await NeonInvoker.init({ rpcAddress: RPC, account });
const N = { mode: "send", sent: [] };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
await page.exposeFunction("__evm", async (method, params) => {
  if (method === "eth_requestAccounts" || method === "eth_accounts") return { ok: [dev(E.account).address] };
  if (method !== "personal_sign") return { err: { code: 4200, message: `unexpected ${method}` } };
  if (E.cancel) return { err: { code: 4001, message: "User rejected the request." } };
  E.texts.push(Buffer.from(params[0].slice(2), "hex").toString());
  return { ok: await dev(E.signer ?? E.account).signMessage({ message: { raw: params[0] } }) };
});
await page.exposeFunction("__n3", async (method, [invocations, signers] = []) => {
  if (method === "getAccounts") return { ok: [{ hash: senderHash.slice(2), address: SENDER }] };
  N.sent.push({ invocations, signers });
  if (N.mode === "cancel") return { err: { code: 10006, message: "CANCELED" } };
  try {
    const txid = await invoker.invokeFunction({ invocations: invocations.map((i) => ({ scriptHash: i.hash, operation: i.operation, args: i.args })), signers: signers.map((s) => ({ scopes: s.scopes })) });
    return N.mode === "lost" ? { err: { code: 10000, message: "request timed out" } } : { ok: txid };
  } catch (e) { return { err: { code: 10004, message: e.message } }; }
});
await page.addInitScript((network) => {
  const via = (f) => async (...a) => { const r = await f(...a); if (r.err) throw r.err; return r.ok; };
  const on = {};
  const evm = { request: ({ method, params }) => via(window.__evm)(method, params ?? []), on: (e, f) => { on[e] = f; } };
  window.__switchEvm = (a) => on.accountsChanged([a]);
  window.addEventListener("eip6963:requestProvider", () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "1", name: "StandInMask" }, provider: evm } })));
  const n3 = { name: "StandInN3", network, getAccounts: () => via(window.__n3)("getAccounts"), invoke: (...a) => via(window.__n3)("invoke", a), on() {} };
  window.addEventListener("Neo.DapiProvider.request", () => window.dispatchEvent(new CustomEvent("Neo.DapiProvider.ready", { detail: { provider: n3 } })));
}, MAGIC);

const status = async (re, timeout = 40000) => {
  await page.waitForFunction((r) => new RegExp(r).test(document.getElementById("status").textContent), re.source, { timeout }).catch(() => {});
  const t = await page.textContent("#status");
  return { ok: re.test(t), t };
};
const use = async (i) => { E.account = i; await page.evaluate((a) => window.__switchEvm(a), dev(i).address); await page.waitForFunction((a) => document.getElementById("evmAccount").textContent === a, dev(i).address); };
const entitled = async (re) => { await page.waitForFunction((r) => new RegExp(r).test(document.getElementById("entitled").textContent), re.source, { timeout: 10000 }).catch(() => {}); return re.test(await page.textContent("#entitled")); };
const signFor = async (to) => { await page.fill("#to", to); await page.click("#sign"); };

try {
  await page.goto(PAGE);
  await page.waitForFunction(() => document.body.dataset.ready, null, { timeout: 15000 });
  await page.click("#evmConnect");
  check(await entitled(/isn't on the list/) && await page.isDisabled("#sign"), "an address that isn't on the list: told so, can't sign");

  await use(0);
  check(await entitled(/You can claim 10\.00000000 GAS/), "listed address: sees its amount", await page.textContent("#entitled"));
  await signFor("not an address");
  let s = await status(/isn't a Neo N3 address/);
  check(s.ok && E.texts.length === 0, "bad N3 address: wallet not asked", s.t);
  lie.message = true;
  await signFor(fresh(21));
  s = await status(/different text/);
  check(s.ok && E.texts.length === 0, "a node that returns a text with another recipient: the page doesn't sign", s.t);
  lie.message = false;
  E.cancel = true; await signFor(fresh(21));
  s = await status(/nothing was signed/); check(s.ok, "cancelled in MetaMask", s.t); E.cancel = false;
  E.signer = 1; await signFor(fresh(21));
  s = await status(/can't be checked on N3/); check(s.ok, "signature that isn't the connected account's: refused before sending", s.t); E.signer = null;

  await signFor(fresh(21));
  s = await status(/^Signed\./);
  check(s.ok && E.texts.at(-1).includes(`To: ${fresh(21)}\n`) && E.texts.at(-1).includes(`network: ${MAGIC}\n`), "signed; the text names recipient and network", s.t);
  await page.screenshot({ path: path.join(OUT, "e2e-signed.png"), fullPage: true });
  await page.click("#relay");
  s = await status(/^Done: 10\.00000000 GAS arrived/);
  check(s.ok && await gasOf(fresh(21)) === 10, "relayer sent it: 10 GAS at the signed address, no N3 wallet used", s.t);
  await page.screenshot({ path: path.join(OUT, "e2e-done.png"), fullPage: true });
  const txid = s.t.match(/0x[0-9a-f]{64}/)?.[0];
  const tx = await rpc("getrawtransaction", [txid, true]);
  check(tx.signers.length === 1 && tx.signers[0].scopes === "None", "relayer's transaction: one signer, scope None", JSON.stringify(tx.signers));
  console.log(`     fees: system ${tx.sysfee / 1e8} + network ${tx.netfee / 1e8} GAS, ${tx.size} bytes`);
  check(await entitled(new RegExp(`already claimed.*${fresh(21)}`)) && await page.isDisabled("#sign"), "claimed: can't sign again");

  await use(1);
  await signFor(fresh(22)); await status(/^Signed\./);
  await page.click("#n3Connect");
  await page.waitForFunction(() => /With your N3 wallet: Fee about/.test(document.getElementById("fee").textContent), null, { timeout: 10000 }).catch(() => {});
  check(/Fee about/.test(await page.textContent("#fee")) && await page.inputValue("#to") === fresh(22), "N3 wallet connected after signing: recipient unchanged, fee shown", await page.textContent("#fee"));
  N.mode = "cancel"; await page.click("#send");
  s = await status(/Your signature is still good/); check(s.ok, "cancelled in the N3 wallet", s.t);
  N.mode = "send"; await page.click("#send");
  s = await status(/^Done: /);
  check(s.ok && await gasOf(fresh(22)) === 10 && N.sent.at(-1).signers[0].scopes === "None", "N3 wallet sent it: 10 GAS at the signed address", s.t);

  await use(2);
  await signFor(fresh(23)); await status(/^Signed\./);
  N.mode = "lost"; await page.click("#send");
  s = await status(/^Done: /);
  check(s.ok && await gasOf(fresh(23)) === 10, "wallet's answer lost after sending: the contract shows the claim went through", s.t);

  await use(3);
  const before = relay.calls;
  await signFor(wallet.getAddressFromScriptHash(CONTRACT.slice(2))); await status(/^Signed\./);
  await page.click("#relay");
  s = await status(/doesn't pay out to contracts/); check(s.ok && relay.calls === before, "relayer refuses a contract as recipient", s.t);
  check(await page.getAttribute("#to", "readonly") !== null, "a signed recipient can't be edited by accident");
  // Signed for one address, then for another; the first claim is sent by somebody who kept it
  await page.click("#change");
  s = await status(/stays valid until/); check(s.ok, "Change address: told that the earlier claim stays valid", s.t);
  let kept;
  await page.route("**/claim", (r) => { kept = r.request().postData(); return r.abort(); }, { times: 1 });
  await signFor(fresh(24)); await status(/^Signed\./); await page.click("#relay"); await page.waitForTimeout(500);
  await page.waitForFunction(() => !document.getElementById("change").disabled, null, { timeout: 40000 });
  await page.click("#change"); await signFor(fresh(25)); await status(/^Signed\./);
  await claim(JSON.parse(kept));
  for (let i = 0; i < 20 && await gasOf(fresh(24)) !== 10; i++) await page.waitForTimeout(1000);
  N.mode = "send"; await page.click("#relay");
  s = await status(/just sent|already claimed|went to/);
  check(s.ok && !/^Done/.test(s.t) && await gasOf(fresh(25)) === 0, "an earlier claim arrived first: the page doesn't say Done", s.t);
  await use(0); await use(3);
  check(await entitled(new RegExp(`went to ${fresh(24)}`)), "and shows where the tokens really went", await page.textContent("#entitled"));
} catch (e) { check(false, "test crashed", e.stack); }
check(errors.filter((e) => !/409|ERR_FAILED/.test(e)).length === 0, "no page errors", errors.join(" | "));
await browser.close(); server.close(); proxy.close();
console.log(failed ? "E2E: FAILED" : "E2E: ALL PASSED");
process.exit(failed);
