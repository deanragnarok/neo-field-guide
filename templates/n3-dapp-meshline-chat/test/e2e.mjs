// Headless e2e for the Meshline chat page: two Chromium profiles (alice, bob) with stand-in NEP-21 wallets.
// Each wallet's signMessage(base64, account, { isBase64Encoded: true }) is signed in Node by the SDK's
// Nep6AccountSigner over the decoded bytes (what NeoLine 5.9's SignMessageV3 does, G154), using two of your
// own throwaway N3 accounts made only for this, never funded (wallet-config.mjs refuses a funded one; this is the
// named exception in SKILL.md's headless-test rule). The keys are decrypted into this process and never printed.
// Never use shared public test accounts: their device lists fill up (G166).
// Each account keeps one device: alice and bob use persistent browser profiles in $MESHLINE_PROFILES
// (default ./.profiles), which hold the device keys and store (IndexedDB). Keep that folder and the port
// between runs: IndexedDB belongs to the origin, so another PORT is another device.
// Talks to the real MainNet registry (read-only) and its public relay. Sends no transactions.
// Usage: MESHLINE_WALLET_A=<a.yml> MESHLINE_WALLET_B=<b.yml> node e2e.mjs
//   MESHLINE_WALLET_A/B: neo-go --wallet-config files (Path + Password), passed by path; the loader reads them.
//   Serves ../web on 127.0.0.1:$PORT (default 8013).
import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { NetworkContext } from "@meshline/sdk";
import { signerFromWalletConfig } from "./wallet-config.mjs";

const WALLET_A = process.env.MESHLINE_WALLET_A, WALLET_B = process.env.MESHLINE_WALLET_B;
if (!WALLET_A || !WALLET_B) { console.error("set MESHLINE_WALLET_A and MESHLINE_WALLET_B (neo-go --wallet-config files)"); process.exit(2); }
const PROFILES = resolve(process.env.MESHLINE_PROFILES ?? new URL("./.profiles", import.meta.url).pathname);
const PORT = Number(process.env.PORT ?? 8013);
const WEB = resolve(new URL("../web", import.meta.url).pathname);
const CTX = NetworkContext.parse(JSON.parse(await readFile(join(WEB, "config.json"), "utf8")).meshlineNetwork);
let failed = 0, passed = 0;
const t0 = Date.now();
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"} [${((Date.now() - t0) / 1000).toFixed(0)}s] ${what}`); ok ? passed++ : failed++; };

const { start, stats } = await import(new URL("../server.mjs", import.meta.url).href);
const server = start(PORT);
const URL0 = `http://127.0.0.1:${PORT}/`;

const varint = (n) => (n < 0xfd ? Buffer.from([n]) : Buffer.from([0xfd, n & 255, n >> 8]));
const envelope = (m) => Buffer.concat([Buffer.from("010001f0", "hex"), varint(m.length), m, Buffer.from("0000", "hex")]);

// persistent = true: the account's kept profile (same device every run); false: a throwaway context.
async function openUser(browser, name, walletConfig, mode = "raw", persistent = false) {
  const signer = await signerFromWalletConfig(walletConfig, CTX);
  const address = signer.accountId.split(":").pop();
  let ctx;
  if (persistent) {
    await mkdir(PROFILES, { recursive: true, mode: 0o700 });
    ctx = await chromium.launchPersistentContext(join(PROFILES, name));
  } else ctx = await browser.newContext();
  const page = ctx.pages()[0] ?? await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const wallet = { mode, signs: 0 };
  await page.exposeFunction("__wallet", async (method, args) => {
    if (method === "getAccounts") return { ok: [{ address, hash: "", label: name }] };
    if (method === "signMessage") {
      const [message, , options] = args;
      if (wallet.mode === "cancel") return { err: { code: 10006, message: "CANCELED" } };
      if (!options?.isBase64Encoded) return { err: { code: 10002, message: "test wallet expects isBase64Encoded" } };
      const bytes = Buffer.from(message, "base64");
      const toSign = wallet.mode === "envelope" ? envelope(bytes) : bytes;   // envelope = legacy NeoLine signMessage shape
      const sig = await signer.sign(new Uint8Array(toSign));
      wallet.signs++;
      return { ok: { publicKey: Buffer.from(signer.publicKey).toString("hex"), signature: Buffer.from(sig).toString("base64"), payload: message } };
    }
    return { err: { code: 10001, message: "UNSUPPORTED" } };
  });
  await page.addInitScript((nm) => {
    const fwd = (m) => async (...a) => { const r = await window.__wallet(m, a); if (r.err) throw r.err; return r.ok; };
    const provider = { name: `Stand-in (${nm})`, dapiVersion: "1.0", compatibility: ["NEP-21"], network: 894710606,
      getAccounts: fwd("getAccounts"), signMessage: fwd("signMessage"), on() {} };
    const announce = () => window.dispatchEvent(new CustomEvent("Neo.DapiProvider.ready", { detail: { provider } }));
    window.addEventListener("Neo.DapiProvider.request", announce);
    window.addEventListener("DOMContentLoaded", announce);
  }, name);
  return { name, page, ctx, signer, address, accountId: signer.accountId, wallet, errors };
}

const statusOf = (u) => u.page.evaluate(() => ({ text: document.getElementById("status").textContent, state: document.getElementById("status").dataset.state }));
async function connectAndSetup(u, query = "") {
  await u.page.goto(URL0 + query);
  await u.page.click("#connect");
  await u.page.waitForFunction(() => document.getElementById("status").dataset.state === "ok", null, { timeout: 15000 });
  await u.page.click("#setup");
  // setup() disables the button at once and re-enables it only on failure or cancel; success shows #chat.
  await u.page.waitForFunction(() => !document.getElementById("setup").disabled || !document.getElementById("chat").hidden, null, { timeout: 120000 });
  return statusOf(u);
}

const browser = await chromium.launch();
let alice, bob;
try {
  alice = await openUser(browser, "alice", WALLET_A, "raw", true);
  bob = await openUser(browser, "bob", WALLET_B, "raw", true);

  // 1. Setup on both pages: wallet signs the probe + establishment (kept profile = same device as last run).
  for (const u of [alice, bob]) {
    const s = await connectAndSetup(u);
    const ready = await u.page.isVisible("#chat");
    check(ready && s.state === "ok", `${u.name}: setup → chat ready, wallet signed ${u.wallet.signs}× ("${s.text.slice(0, 60)}…")`);
  }

  // 2. Invite link → contact request → accept.
  await alice.page.click("#invite");
  await alice.page.waitForFunction(() => document.getElementById("inviteOut").value.includes("#invite="), null, { timeout: 30000 });
  const link = await alice.page.inputValue("#inviteOut");
  check(link.startsWith(URL0) && link.length > 200, `alice: invite link (${link.length} chars)`);
  await bob.page.fill("#inviteIn", link);
  await bob.page.click("#addContact");
  await bob.page.waitForFunction(() => ["pending", "error"].includes(document.getElementById("status").dataset.state), null, { timeout: 60000 });
  const bs = await statusOf(bob);
  const already = /already contacts/i.test(bs.text);
  check(bs.state === "pending" || already, `bob: ${already ? "already contacts (earlier run on these accounts)" : "request sent"}: "${bs.text.slice(0, 70)}"`);
  if (!already) {
    await alice.page.waitForSelector(`#requests li[data-account="${bob.accountId}"] button.accept`, { timeout: 120000 });
    check(true, "alice: bob's request shown with Accept");
    await alice.page.click(`#requests li[data-account="${bob.accountId}"] button.accept`);
  }
  for (const [u, peer] of [[alice, bob], [bob, alice]]) {
    await u.page.waitForFunction((id) => [...document.querySelectorAll("#peer option")].some((o) => o.value === id), peer.accountId, { timeout: 120000 })
      .then(() => check(true, `${u.name}: ${peer.name} listed as an active contact`), () => check(false, `${u.name}: ${peer.name} not listed`));
  }

  // 3. Messages both ways.
  for (const [from, to] of [[alice, bob], [bob, alice]]) {
    const text = `${from.name} says hi ${Date.now()}`;
    await from.page.selectOption("#peer", to.accountId);
    await to.page.selectOption("#peer", from.accountId);
    const t = Date.now();
    await from.page.fill("#msg", text);
    await from.page.click("#send");
    await from.page.waitForFunction(() => /Sending/.test(document.getElementById("status").textContent), null, { timeout: 30000 }).catch(() => {});
    const pend = await statusOf(from);
    check(pend.state === "pending" && /~30 s/.test(pend.text), `${from.name}: pending state explained ("${pend.text.slice(0, 50)}…")`);
    await to.page.waitForSelector(`#messages li.theirs[data-text="${text}"]`, { timeout: 150000 })
      .then(() => check(true, `${to.name}: received and decrypted "${text}" after ${((Date.now() - t) / 1000).toFixed(1)} s`),
            () => check(false, `${to.name}: didn't receive "${text}"`));
    await from.page.waitForSelector(`#messages li.mine[data-text="${text}"][data-send="targetAccepted"]`, { timeout: 150000 })
      .then(() => check(true, `${from.name}: own message marked delivered`), () => check(false, `${from.name}: own message not marked delivered`));
  }

  // 4. Reload: same browser profile → same device (protector key + store survive), history still there.
  const signsBefore = alice.wallet.signs;
  const s = await connectAndSetup(alice);
  await alice.page.selectOption("#peer", bob.accountId);
  // The page fills the contact list and then the history asynchronously after "ready" (IndexedDB reads): wait for it.
  await alice.page.waitForFunction(() => document.querySelectorAll("#messages li").length >= 2, null, { timeout: 20000 }).catch(() => {});
  const n = await alice.page.locator("#messages li").count();
  check(s.state === "ok" && n >= 2, `alice after reload: chat ready again, ${n} messages in history, wallet signed ${alice.wallet.signs - signsBefore}× more`);

  // 5–7 use throwaway contexts on account A; none of them gets as far as registering a device.
  // 5. Wallet cancels the setup signature → "Cancelled in the wallet.", not an error.
  const carol = await openUser(browser, "alice-cancel", WALLET_A, "cancel");
  const cs = await connectAndSetup(carol);
  check(cs.state === "idle" && /Cancelled in the wallet/.test(cs.text), `cancel: "${cs.text}"`);
  await carol.ctx.close();

  // 6. A wallet whose signMessage adds the legacy envelope is refused before anything is registered (G154).
  const dave = await openUser(browser, "alice-envelope", WALLET_A, "envelope");
  const ds = await connectAndSetup(dave);
  check(ds.state === "error" && /envelope/.test(ds.text) && dave.wallet.signs === 1, `envelope wallet refused after 1 signature: "${ds.text.slice(0, 80)}…"`);
  await dave.ctx.close();

  // 7. Without the same-origin proxy the browser can't reach the public relay (no CORS headers, G157).
  //    If this starts passing setup, the relay added CORS: update G157 and make the proxy optional.
  const erin = await openUser(browser, "alice-direct", WALLET_A);
  const es = await connectAndSetup(erin, "?config=config.direct.json");
  const corsBlocked = erin.errors.some((e) => /CORS/i.test(e));
  check(es.state === "error" && corsBlocked, `direct to the relay (no proxy): refused by CORS as expected (G157): "${es.text.slice(0, 70)}…"`);
  await erin.ctx.close();

  for (const u of [alice, bob]) {
    const real = u.errors.filter((e) => !/favicon/.test(e));
    check(real.length === 0, `${u.name}: no page errors${real.length ? ": " + real.slice(0, 3).join(" | ") : ""}`);
  }
} catch (e) {
  check(false, `${e.name}: ${e.message}`);
} finally {
  for (const u of [alice, bob]) { try { u?.signer.dispose(); await u?.ctx.close(); } catch {} }
  await browser.close();
  server.close();
}
console.log(`relay calls forwarded by server.mjs: ${stats.forwarded}, refused: ${stats.refused}`);
console.log(`== ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
