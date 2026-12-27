// The page in headless Chromium with a stand-in NEP-21 wallet that applies NeoLine 5.9.10's checks (from its source)
// and signs with neon-js, not with this template's code. Local only; the wallets' keys are made in memory for each run.
//   npm i && npx playwright install chromium && npm run e2e
import { chromium } from "playwright";
import { u, wallet } from "@cityofzion/neon-js";
import { MAINNET, TESTNET } from "../server/nep20.mjs";
import { createApp } from "../server/server.mjs";

let failed = 0;
const check = (ok, name, extra = "") => { console.log(`  ${ok ? "✅" : "❌"} ${name}${ok ? "" : ` (${extra})`}`); if (!ok) failed = 1; };

const PORT = Number(process.env.PORT ?? 8787), ORIGIN = `http://localhost:${PORT}`;
const server = createApp({ origin: ORIGIN, networks: [TESTNET] });
await new Promise((resolve, reject) => { server.on("error", reject); server.listen(PORT, "127.0.0.1", resolve); });

const accounts = [0, 1].map(() => new wallet.Account(wallet.generatePrivateKey()));
const mock = { mode: "ok", account: 0, network: TESTNET, asked: [] };
const le = (n, bytes) => u.reverseHex(BigInt(n).toString(16).padStart(bytes * 2, "0"));
const varString = (s) => { const h = u.str2hexstring(s); return u.num2VarInt(h.length / 2) + h; };

function authenticate(c, hostname) {
  mock.asked.push(c);
  const fail = (code, message) => { throw { code, message }; };
  if (c?.action !== "Authentication" || c.grant_type !== "Signature" || !Array.isArray(c.allowed_algorithms) || !c.domain || !Array.isArray(c.networks) || c.timestamp === undefined) fail(10002, "'payload' must be a valid authentication challenge payload");
  if (!c.allowed_algorithms.includes("ECDSA-P256")) fail(10001, "Unsupported algorithm. Only ECDSA-P256 is supported.");
  if (typeof c.nonce !== "string" || !/^\d+$/.test(c.nonce) || BigInt(c.nonce) >= 1n << 64n) fail(10002, "'nonce' must be a uint64 decimal string");
  if (c.domain !== hostname) fail(10002, `The challenge domain '${c.domain}' does not belong to the requesting site '${hostname}'.`);
  if (Math.abs(Date.now() / 1000 - c.timestamp) > 300) fail(10002, "The authentication challenge has expired, please request a new one.");
  if (mock.mode === "ledger") fail(10001, "Hardware wallets do not support ECDSA-P256 authentication signatures yet.");
  if (mock.mode === "cancel") fail(10006, "The user cancelled the request");
  const network = c.networks.includes(mock.network) ? mock.network : c.networks[0];
  const a = accounts[mock.account], timestamp = Math.floor(Date.now() / 1000);
  let hex = le(c.nonce, 8) + le(timestamp, 4) + le(network, 4) + u.reverseHex(a.scriptHash) + varString(c.action) + varString(mock.mode === "fake" ? "fake.example" : c.domain);
  if (mock.mode === "old") hex = le(network, 4) + le(c.nonce, 8) + le(timestamp, 4) + a.scriptHash;
  return { algorithm: "ECDSA-P256", network, pubkey: a.publicKey, address: a.address, nonce: c.nonce, timestamp, signature: u.hex2base64(wallet.sign(hex, a.privateKey)) };
}

const browser = await chromium.launch();
const context = await browser.newContext(), errors = [];
await context.exposeFunction("__mockAuth", (c, host) => { try { return { ok: authenticate(c, host) }; } catch (e) { return { err: e }; } });
async function open(withWallet = true) {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 401/.test(m.text())) errors.push(m.text()); });
  if (withWallet) await page.addInitScript(() => {
    const listeners = {};
    const provider = { name: "MockWallet", dapiVersion: "1.0", compatibility: ["NEP-11", "NEP-17", "NEP-20", "NEP-21"],
      on(ev, cb) { (listeners[ev] ??= []).push(cb); }, __emit(ev) { for (const cb of listeners[ev] ?? []) cb({}); },
      async authenticate(c) { const r = await window.__mockAuth(c, location.hostname); if (r.err) throw r.err; return r.ok; } };
    window.__mock = provider;
    const announce = () => window.dispatchEvent(new CustomEvent("Neo.DapiProvider.ready", { detail: { provider } }));
    window.addEventListener("Neo.DapiProvider.request", announce);
    document.addEventListener("DOMContentLoaded", announce);
  });
  await page.goto(ORIGIN + "/");
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  return page;
}
const status = (p) => p.textContent("#status");
async function act(p, button) {
  await p.click(button);
  await p.waitForFunction(() => !document.getElementById("signin").disabled && document.getElementById("status").dataset.state !== "pending");
  return status(p);
}

try {
  const none = await open(false);
  check(/No wallet found.*NeoLine/.test(await act(none, "#signin")), "no wallet: says what to install", await status(none));
  await none.close();

  const page = await open();
  check(await page.isVisible("#out") && !(await page.isVisible("#in")), "starts signed out");
  mock.mode = "cancel";
  check(/Cancelled in the wallet/.test(await act(page, "#signin")) && await page.isVisible("#out"), "cancel: not signed in, not shown as an error", await status(page));
  mock.mode = "ledger";
  check(/can't sign in/.test(await act(page, "#signin")), "unsupported account explained", await status(page));
  mock.mode = "fake";
  check(/couldn't confirm/.test(await act(page, "#signin")) && await page.isVisible("#out"), "a signature for another site is refused by the server", await status(page));
  mock.mode = "old";
  check(/Update NeoLine/.test(await act(page, "#signin")), "old NeoLine format: told to update", await status(page));

  mock.mode = "ok"; mock.network = MAINNET;        // on MainNet, but this site only offers TestNet
  await act(page, "#signin");
  check(await page.textContent("#address") === accounts[0].address && /Nothing was sent/.test(await status(page)), "signed in with a neon-js signature", await status(page));
  const c = mock.asked.at(-1);
  check(c.domain === "localhost" && /^\d+$/.test(c.nonce) && c.networks.join() === String(TESTNET), "challenge: bare hostname, string nonce, TestNet only");
  check(new Set(mock.asked.map((x) => x.nonce)).size === mock.asked.length, "a new nonce for every attempt");
  await page.fill("#note", "hello <b>neo</b>");
  check(await act(page, "#save") === "Note saved.", "private note saved", await status(page));
  check(!(await page.evaluate(() => document.cookie)), "page scripts can't read the cookies");
  check((await page.evaluate(() => localStorage.length + sessionStorage.length)) === 0, "nothing kept in browser storage");

  await page.reload(); await page.waitForFunction(() => document.body.dataset.ready === "1");
  check(await page.isVisible("#in") && await page.inputValue("#note") === "hello <b>neo</b>", "still signed in after a reload");
  mock.account = 1;
  const tab2 = await open();
  check(await tab2.textContent("#address") === accounts[0].address, "a second tab shares the session");

  await act(page, "#signout");
  check(await page.isVisible("#out") && await page.inputValue("#note") === "", "signed out, note gone from the page");
  check(/signed out/i.test(await act(tab2, "#save")) && await tab2.isVisible("#out"), "the other tab notices when it next acts", await status(tab2));
  await tab2.close();

  await act(page, "#signin");
  check(await page.textContent("#address") === accounts[1].address && await page.inputValue("#note") === "", "second account signs in and sees its own (empty) note");
  await page.evaluate(() => window.__mock.__emit("accountchanged"));
  check(await page.isVisible("#changed") && (await page.textContent("#changed")).includes(accounts[1].address), "account switched in the wallet: the page says who is still signed in");
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  check(errors.length === 0, "no console errors, nothing blocked by the CSP", errors.join(" | "));
} finally { await browser.close(); server.close(); server.closeAllConnections(); }
console.log(failed ? "❌ e2e failed" : "✅ e2e passed");
process.exit(failed);
