// G177 probe: does a WalletConnect session approved on one NeoFS-hosted site carry over to a different
// container's page on the same gateway? Headless Chromium + a scripted wallet (Reown WalletKit 1.7.0,
// @walletconnect/core 2.26.1) over the real WalletConnect relay. Nothing is signed or sent: the wallet
// approves the session with a public Anvil dev address and rejects every request.
//   npm install && npx playwright install chromium-headless-shell && node wc-origin.mjs
//   Project ID from $WALLETCONNECT_PROJECT_ID or ~/.config/neo-dev-kb/walletconnect-project-id.
// Site A = a page of container A on the gateway; site B = an object of another container on the same gateway.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { Core } from "@walletconnect/core";
import { WalletKit } from "@reown/walletkit";
import { buildApprovedNamespaces, getSdkError } from "@walletconnect/utils";

const GW = process.env.GATEWAY ?? "https://rest.t5.fs.neo.org";
const SITE_A = process.env.SITE_A ?? `${GW}/v1/objects/2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6/by_attribute/FilePath/index.html`;
const SITE_B = process.env.SITE_B ?? `${GW}/v1/objects/GrsHZ65hXqDAXdsf6GGQQNVSrZm6mfarQtyRCgoNf26p/by_attribute/FileName/hello.txt`;
const CHAIN = 12227332;                                   // Neo X T4; nothing is sent
const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"; // Anvil's public dev account 0 (no key used)
const idFile = path.join(os.homedir(), ".config", "neo-dev-kb", "walletconnect-project-id");
const PROJECT_ID = (process.env.WALLETCONNECT_PROJECT_ID ?? (existsSync(idFile) ? readFileSync(idFile, "utf8") : "")).trim();
if (!PROJECT_ID) { console.log("no WalletConnect project ID: skipped"); process.exit(0); }

let failed = 0;
const check = (c, m) => { console.log(`  ${c ? "✅" : "❌"} ${m}`); if (!c) failed++; };
const info = (m) => console.log(`     ${m}`);

const here = path.dirname(fileURLToPath(import.meta.url));
const bundle = (await build({ entryPoints: [path.join(here, "wc-entry.mjs")], bundle: true, format: "esm", write: false,
  platform: "browser", target: "es2022", minify: true, external: ["@reown/appkit/core"], logLevel: "error" })).outputFiles[0].text;

// ---- scripted wallet ----
const seen = { proposals: [], requests: [] };
const kit = await WalletKit.init({ core: new Core({ projectId: PROJECT_ID }),
  metadata: { name: "probe wallet", description: "scripted wallet", url: "http://localhost", icons: [] } });
const ns = { eip155: { chains: [`eip155:${CHAIN}`], methods: ["personal_sign", "eth_sendTransaction", "eth_signTypedData_v4"],
  events: ["accountsChanged", "chainChanged"], accounts: [`eip155:${CHAIN}:${ACCOUNT}`] } };
kit.on("session_proposal", async ({ id, params, verifyContext }) => {
  seen.proposals.push({ params, verifyContext });
  let namespaces; try { namespaces = buildApprovedNamespaces({ proposal: params, supportedNamespaces: ns }); } catch { namespaces = ns; }
  await kit.approveSession({ id, namespaces });
});
kit.on("session_request", async ({ topic, id, params, verifyContext }) => {
  const s = kit.getActiveSessions()[topic];
  seen.requests.push({ method: params.request.method, peer: s?.peer?.metadata, verifyContext });
  await kit.respondSessionRequest({ topic, response: { id, jsonrpc: "2.0", error: getSdkError("USER_REJECTED") } });
});

// ---- browser ----
const browser = await chromium.launch();
const ctx = await browser.newContext();
async function open(context, url, name) {
  const page = await context.newPage();
  await page.goto(url);
  await page.addScriptTag({ type: "module", content: bundle });
  await page.waitForFunction(() => window.WCP);
  await page.evaluate(async ({ projectId, chain, name }) => {
    window.p = await window.WCP.EthereumProvider.init({ projectId, optionalChains: [chain], showQrModal: false,
      metadata: { name, description: name, url: location.origin, icons: [] } });
    window.p.on("display_uri", (u) => { window.uri = u; });
  }, { projectId: PROJECT_ID, chain: CHAIN, name });
  return page;
}

console.log(`== site A ${SITE_A}`);
const a = await open(ctx, SITE_A, "Site A (connected by the user)");
a.evaluate(() => window.p.connect().then(() => (window.connected = true), (e) => (window.connectErr = e.message)));
const uri = await (await a.waitForFunction(() => window.uri, null, { timeout: 30000 })).jsonValue();
await kit.pair({ uri });
await a.waitForFunction(() => window.connected || window.connectErr, null, { timeout: 60000 });
const accA = await a.evaluate(() => window.p.accounts);
check(accA[0]?.toLowerCase() === ACCOUNT.toLowerCase(), `site A connected after the wallet approved: ${accA[0]}`);
const vp = seen.proposals[0]?.verifyContext?.verified;
info(`proposal as the wallet saw it: name "${seen.proposals[0]?.params?.proposer?.metadata?.name}", url ${seen.proposals[0]?.params?.proposer?.metadata?.url}, Verify origin ${vp?.origin} (${vp?.validation})`);

console.log(`== site B (another container, same gateway origin) ${SITE_B}`);
const b = await open(ctx, SITE_B, "Site B (never approved)");
const origins = [await a.evaluate(() => location.origin), await b.evaluate(() => location.origin)];
check(origins[0] === origins[1], `same origin: ${origins[1]}`);
const accB = await b.evaluate(() => window.p.request({ method: "eth_accounts" }));
check(accB[0]?.toLowerCase() === ACCOUNT.toLowerCase(), `site B reads the account with no prompt and no pairing: eth_accounts → ${JSON.stringify(accB)}`);
check(seen.proposals.length === 1, `the wallet got no new session proposal (${seen.proposals.length} in total)`);
const sign = await b.evaluate(async (acct) => {
  try { await window.p.request({ method: "personal_sign", params: ["0x68656c6c6f", acct] }); return "signed"; }
  catch (e) { return `rejected: ${e.message}`; }
}, ACCOUNT);
const r = seen.requests.at(-1);
check(r?.method === "personal_sign", `site B's signing request reached the wallet over site A's session (${sign})`);
info(`the wallet showed it as from: "${r?.peer?.name}" ${r?.peer?.url}; Verify origin ${r?.verifyContext?.verified?.origin} (${r?.verifyContext?.verified?.validation})`);
check(r?.peer?.name?.startsWith("Site A"), "…labelled with site A's name, not site B's");

console.log("== control: the same site B page in a fresh browser profile");
const c = await open(await browser.newContext(), SITE_B, "Site B, fresh profile");
const accC = await c.evaluate(() => window.p.request({ method: "eth_accounts" }).catch((e) => `error: ${e.message}`));
check(Array.isArray(accC) ? accC.length === 0 : true, `no session there: eth_accounts → ${JSON.stringify(accC)}`);

await a.evaluate(() => window.p.disconnect()).catch(() => {});
await browser.close();
console.log(failed ? `FAIL (${failed})` : "PASS");
process.exit(failed ? 1 : 0);
