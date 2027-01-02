// Checks the live TestNet demos on NeoFS (built by scripts/neofs_demos_build.py) in headless Chromium with stand-in
// wallets. Nothing is sent: every send request is cancelled in the stand-in wallet.
//   node demos-check.mjs <base URL ending in /FilePath/>
// The guestbook demo's flows are checked by its own e2e (templates/neox-dapp-guestbook/test/e2e.mjs t4 with
// E2E_PAGE_URL); here only its banner and WalletConnect option.
//   landing page: banner, marker, links to every demo
//   nep17:  a stand-in NEP-21 wallet (shaped like NeoLine) for NeoGo's PUBLIC test account, reads forwarded to N3
//           TestNet; checks token info, balance, history from rpc.t5.n3.nspcc.ru, WalletConnect offered, a cancelled send
//   onesig: a stand-in EIP-1193 wallet with Anvil's public dev account (signs only, sends nothing); checks the session
//           wallet is derived (two signatures, determinism check), its T4 balance is read, and funding is cancelled
import { chromium } from "playwright";
import { mnemonicToAccount } from "viem/accounts";

const BASE = process.argv[2] ?? "https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/";
const N3_RPC = "https://rpc.t5.n3.nspcc.ru:20331";
const N3_MAGIC = 894710606;
const PUBLIC_TEST = { address: "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn" };   // NeoGo's published test account (reads only)
const BANNER = "Use an account that holds no funds on any network, not your normal account switched to TestNet. This page shares its web address with other sites.";

let failed = 0;
const check = (c, m, extra = "") => { console.log(`  ${c ? "✅" : "❌"} ${m}${!c && extra ? ` — ${extra}` : ""}`); if (!c) failed++; };
const browser = await chromium.launch();

async function newPage() {
  const page = await browser.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  const notFound = [];
  page.on("response", (r) => { if (r.status() >= 400) notFound.push(`${r.status()} ${new URL(r.url()).pathname.split("/FilePath/")[1] ?? r.url()}`); });
  return { page, errors, notFound };
}
async function banner(page, name) {
  const b = page.locator(".neo-demo-banner");
  check(await b.isVisible() && (await b.textContent()).includes(BANNER) && /G177/.test(await b.textContent()), `${name}: banner visible with the G177 link`);
  check(await page.locator('meta[name="neo-demo"][content="testnet"]').count() === 1, `${name}: neo-demo marker`);
}

// ---------- landing ----------
{
  console.log(`== landing ${BASE}index.html`);
  const { page, errors } = await newPage();
  const r = await page.goto(BASE + "index.html");
  check(r.status() === 200, "landing 200");
  await banner(page, "landing");
  for (const d of ["nep17", "guestbook", "onesig"]) {
    const href = await page.getAttribute(`a[href="${d}/index.html"]`, "href");
    const s = href ? (await page.request.get(BASE + href)).status() : 0;
    check(s === 200, `link ${d}/index.html → ${s}`);
  }
  check(errors.length === 0, "landing: no console errors", errors.join(" | "));
  await page.close();
}

// ---------- nep17 on N3 TestNet ----------
{
  console.log(`== nep17 ${BASE}nep17/index.html`);
  const { page, errors, notFound } = await newPage();
  const W = { sent: [] };
  const rawRpc = async (method, params) => {
    const j = await (await fetch(N3_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
    if (j.error) throw { code: 10008, message: j.error.message };
    return j.result;
  };
  const toArg = (a) => (a.type === "Any" ? { type: "Any" } : { type: a.type, value: a.value });
  // script hash in display order without 0x, as NeoLine returns it (G101): base58 → bytes 1..20, reversed
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const ch of PUBLIC_TEST.address) n = n * 58n + BigInt(B58.indexOf(ch));
  const bytes = n.toString(16).padStart(50, "0").match(/../g);
  const hashNo0x = bytes.slice(1, 21).reverse().join("");
  const handlers = {
    async getAccounts() { return [{ hash: hashNo0x, address: PUBLIC_TEST.address, label: "public test account" }]; },
    async getBlockCount() { return rawRpc("getblockcount", []); },
    async call(inv) { return rawRpc("invokefunction", [inv.hash, inv.operation, (inv.args ?? []).map(toArg)]); },
    async getBalance(asset, acct) {
      const r = await rawRpc("invokefunction", [asset, "balanceOf", [{ type: "Hash160", value: "0x" + String(acct).replace(/^0x/, "") }]]);
      return String(r.stack[0].value);
    },
    async getApplicationLog(txid) { return rawRpc("getapplicationlog", [txid]); },
    async invoke(invocations, signers, options) { W.sent.push({ invocations, signers, options, height: await rawRpc("getblockcount", []) }); throw { code: 10006, message: "CANCELED" }; },
  };
  await page.exposeFunction("__mockWallet", async (method, args) => {
    try { return { ok: await handlers[method](...args) }; } catch (e) { return { err: { code: e.code, message: e.message } }; }
  });
  await page.addInitScript((magic) => {
    const fwd = (m) => async (...a) => { const r = await window.__mockWallet(m, a); if (r.err) throw r.err; return r.ok; };
    const provider = { name: "Stand-in NEP-21 wallet", version: "0.0.1", website: "", dapiVersion: "1.0", compatibility: ["NEP-17", "NEP-21"],
      supportedNetworks: [magic], connected: true, network: magic,
      getAccounts: fwd("getAccounts"), getBlockCount: fwd("getBlockCount"), call: fwd("call"), getBalance: fwd("getBalance"),
      getApplicationLog: fwd("getApplicationLog"), invoke: fwd("invoke"), on() {} };
    const announce = () => window.dispatchEvent(new CustomEvent("Neo.DapiProvider.ready", { detail: { provider } }));
    window.addEventListener("Neo.DapiProvider.request", announce);
    window.addEventListener("DOMContentLoaded", announce);
  }, N3_MAGIC);
  await page.goto(BASE + "nep17/index.html");
  await banner(page, "nep17");
  await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 20000 });
  const opts = await page.$$eval("#providerSel option", (os) => os.map((o) => o.value));
  check(opts.includes("wc"), `WalletConnect offered (project ID in the demo config): ${opts.join(", ")}`);
  await page.click("#connect");
  await page.waitForFunction(() => ["ok", "error"].includes(document.getElementById("status").dataset.state), null, { timeout: 30000 });
  check(await page.getAttribute("#status", "data-state") === "ok", "connect on N3 TestNet (network guard passes)", await page.textContent("#status"));
  await page.waitForFunction(() => document.getElementById("symbol").textContent !== "–", null, { timeout: 20000 });
  check(await page.textContent("#symbol") === "DEMO", `token info read from TestNet: ${await page.textContent("#symbol")}, decimals ${await page.textContent("#decimals")}, supply ${await page.textContent("#supply")}`);
  const bal = BigInt(await page.getAttribute("#balance", "data-raw"));
  check(bal > 0n, `balance of the public test account: ${Number(bal) / 1e8} DEMO`);
  await page.waitForFunction(() => document.querySelectorAll("#events tr").length > 0 || /no transfers/i.test(document.getElementById("historyNote").textContent), null, { timeout: 30000 }).catch(() => {});
  const rows = await page.locator("#events tr").count();
  check(rows > 0, `history from ${N3_RPC}: ${rows} rows (${(await page.textContent("#historyNote")).trim().slice(0, 80)})`);
  await page.fill("#to", PUBLIC_TEST.address); await page.fill("#amount", "1");
  await page.evaluate(() => { const el = document.getElementById("status"); el.dataset.state = ""; el.textContent = ""; });
  await page.click("#send");
  await page.waitForFunction(() => document.getElementById("status").dataset.state === "idle", null, { timeout: 30000 }).catch(() => {});
  check(await page.textContent("#status") === "Cancelled in the wallet." && W.sent.length === 1, `send reached the wallet and was cancelled (abortOnFail ${W.sent[0]?.invocations?.[0]?.abortOnFail})`, await page.textContent("#status"));
  const life = (W.sent[0]?.options?.validUntilBlock ?? NaN) - (W.sent[0]?.height ?? NaN);
  check(life > 0 && life <= 41, `the deployed page asks for a short lifetime (validUntilBlock ${life} blocks ahead, G216)`, JSON.stringify(W.sent[0]?.options));
  check(errors.length === 0, "nep17: no console errors", errors.join(" | "));
  check(notFound.every((n) => /walletconnect\.local\.json/.test(n)), "nep17: no missing files", notFound.join(", "));
  await page.close();
}

// ---------- WalletConnect from the gateway origin: the relay accepts the demo's project ID ----------
{
  console.log("== nep17 WalletConnect pairing URI (relay reached from the gateway origin)");
  const { page, errors } = await newPage();
  await page.goto(BASE + "nep17/index.html");
  await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 20000 });
  await page.selectOption("#providerSel", "wc");
  await page.click("#connect");
  const uri = await page.waitForFunction(() => document.getElementById("wcUri").value, null, { timeout: 45000 }).then((h) => h.jsonValue()).catch(() => "");
  check(/^wc:[0-9a-f]{64}@2\?/.test(uri) && /relay-protocol=irn/.test(uri), "pairing URI shown (the relay accepted the project ID from this origin)", uri.slice(0, 40));
  await page.click("#wcCancel").catch(() => {});
  check(errors.filter((e) => !/WalletConnect|relay|pairing|cancel/i.test(e)).length === 0, "no console errors", errors.join(" | "));
  await page.close();
}

// ---------- guestbook (its flows are checked by templates/neox-dapp-guestbook/test/e2e.mjs t4 + E2E_PAGE_URL) ----------
{
  console.log(`== guestbook ${BASE}guestbook/index.html (banner and WalletConnect only)`);
  const { page, errors } = await newPage();
  await page.goto(BASE + "guestbook/index.html");
  await banner(page, "guestbook");
  await page.waitForFunction(() => document.body.dataset.ready, null, { timeout: 60000 });
  const opts = await page.$$eval("#walletSel option", (os) => os.map((o) => o.textContent));
  check(opts.some((o) => /WalletConnect/.test(o)), `WalletConnect offered: ${opts.join(" | ")}`);
  check(errors.length === 0, "guestbook: no console errors", errors.join(" | "));
  await page.close();
}

// ---------- onesig on T4 ----------
{
  console.log(`== onesig ${BASE}onesig/index.html`);
  const { page, errors, notFound } = await newPage();
  const owner = mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 0 });   // Anvil's public dev phrase
  const W = { signs: 0, sends: 0 };
  await page.exposeFunction("__eth", async (method, params) => {
    try {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return { ok: [owner.address] };
      if (method === "eth_chainId") return { ok: "0xba9304" };
      if (method === "personal_sign") {
        W.signs++;
        const msg = params[0];
        return { ok: await owner.signMessage({ message: /^0x[0-9a-f]*$/i.test(msg) ? { raw: msg } : msg }) };
      }
      if (method === "eth_sendTransaction") { W.sends++; return { err: { code: 4001, message: "User rejected the request." } }; }
      return { err: { code: 4200, message: `stand-in wallet doesn't do ${method}` } };
    } catch (e) { return { err: { code: -32603, message: String(e) } }; }
  });
  await page.addInitScript(() => {
    window.ethereum = { request: async ({ method, params }) => { const r = await window.__eth(method, params ?? []); if (r.err) { const e = new Error(r.err.message); e.code = r.err.code; throw e; } return r.ok; }, on() {}, removeListener() {} };
  });
  await page.goto(BASE + "onesig/index.html");
  await banner(page, "onesig");
  const st = () => page.textContent("#status");
  await page.click("#connect");
  await page.waitForFunction(() => /Connected|err/.test(document.getElementById("status").textContent + document.getElementById("status").className), null, { timeout: 20000 });
  check(await st() === "Connected." && (await page.textContent("#owner")) === owner.address, "connect (T4 chain id)", await st());
  await page.click("#create");
  await page.waitForFunction(() => /ready|err/.test(document.getElementById("status").textContent + document.getElementById("status").className), null, { timeout: 60000 });
  const session = await page.textContent("#session");
  check(await st() === "Session wallet ready." && /^0x[0-9a-fA-F]{40}$/.test(session) && W.signs === 2, `session wallet derived (${W.signs} signatures, determinism check): ${session}`, await st());
  await page.waitForFunction(() => /GAS/.test(document.getElementById("balance").textContent), null, { timeout: 20000 }).catch(() => {});
  check(/\([\d.]+ GAS\)/.test(await page.textContent("#balance")), `session balance read from T4: ${await page.textContent("#balance")}`);
  const cached = await page.evaluate(() => Object.entries(localStorage));
  check(cached.length === 1 && /^0x[0-9a-fA-F]{40}$/.test(cached[0][1]), "only the session address is cached in localStorage, not the key (G175)", JSON.stringify(cached));
  await page.click("#fund");
  await page.waitForFunction(() => /Cancelled|err/.test(document.getElementById("status").textContent), null, { timeout: 30000 }).catch(() => {});
  check(await st() === "Cancelled in the wallet." && W.sends === 1, "fund 0.01 GAS: wallet asked, cancelled", await st());
  check(errors.length === 0, "onesig: no console errors", errors.join(" | "));
  check(notFound.length === 0, "onesig: no missing files", notFound.join(", "));
  await page.close();
}

await browser.close();
console.log(failed ? `FAIL (${failed})` : "PASS");
process.exit(failed ? 1 : 0);
