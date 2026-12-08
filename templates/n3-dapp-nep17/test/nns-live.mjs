// Read-only: the page resolves real NNS names on N3 TestNet (no wallet; reads through config.rpc).
// neodevkb.neo was registered on 2026-12-07, TXT = the registering account's address,
// www.neodevkb.neo is a CNAME to it. Usage: node nns-live.mjs [rpc]   (expires 2027-12-07 unless renewed)
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const RPC = process.argv[2] ?? "https://testnet1.neo.coz.io:443";
const WANT = "N[1-9A-HJ-NP-Za-km-z]{33}";   // the name's TXT record: an N3 address
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const config = { network: 894710606, contract: "0xd2a4cff31913016155e38e474a2c06d08be276cf", rpc: RPC };
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  if (p === "/config.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(config)); }
  try { const d = await fs.readFile(path.join(WEB, path.normalize(p))); res.writeHead(200, { "content-type": types[path.extname(p)] ?? "application/octet-stream" }); res.end(d); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
const page = await browser.newPage();
let failed = 0;
const check = (ok, m, x = "") => { console.log(`  ${ok ? "✅" : "❌"} ${m}${ok ? "" : " — " + x}`); if (!ok) failed = 1; };
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  for (const [input, re, label] of [
    ["NeoDevKB.neo", new RegExp(`^neodevkb\\.neo → ${WANT}`), "TestNet: NeoDevKB.neo → n3-account's address (TXT record), no wallet"],
    ["www.neodevkb.neo", new RegExp(`→ ${WANT}`), "TestNet: www.neodevkb.neo (CNAME) → same address"],
    ["neo.neo", /no address \(TXT\) record/, "TestNet: neo.neo (registered, no TXT) → 'no address (TXT) record'"],
    ["no-such-name-kb.neo", /isn't registered/, "TestNet: unregistered name → 'isn't registered'"],
  ]) {
    await page.fill("#to", input); await page.dispatchEvent("#to", "change");
    await page.waitForFunction(() => ["ok", "error"].includes(document.getElementById("toResolved").dataset.state), null, { timeout: 20000 });
    const t = await page.textContent("#toResolved");
    check(re.test(t), label, t);
  }
} finally { await browser.close(); server.close(); }
process.exit(failed);
