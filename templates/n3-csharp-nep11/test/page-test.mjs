// ../web/index.html in headless Chromium against a chain (Neo-Express in scripts/verify_csharp_nep11.sh).
// The page's RPC requests are forwarded from Node (so the node needs no CORS); pictures are answered locally.
//   node page-test.mjs <rpc> <contract> <owner> <count> <name with an https picture> <name with a javascript: picture>
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const [RPC, CONTRACT, OWNER, COUNT, WITH_PIC, BAD_PIC] = process.argv.slice(2);
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
let failed = 0;
const check = (ok, m, extra = "") => { console.log(`  ${ok ? "✅" : "❌"} ${m}${extra ? " — " + extra : ""}`); if (!ok) failed++; };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/test-config.json") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ contract: CONTRACT, rpc: ["http://rpc.invalid/", "http://rpc.test/"], max: 20 }));
    return;
  }
  const p = path.join(WEB, decodeURIComponent(u.pathname).replace(/\/$/, "/index.html"));
  if (!p.startsWith(WEB)) { res.writeHead(403).end(); return; }
  try { res.writeHead(200, { "content-type": p.endsWith(".js") ? "text/javascript" : p.endsWith(".json") ? "application/json" : "text/html" }).end(await fs.readFile(p)); }
  catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const rpcCalls = [], pictures = [];
  await page.route("http://rpc.invalid/**", (route) => route.abort("connectionrefused"));      // first node down: failover (G181)
  await page.route("http://rpc.test/**", async (route) => {
    const body = route.request().postData();
    rpcCalls.push(JSON.parse(body).method);
    const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body });
    await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: await r.text() });
  });
  await page.route((u) => u.protocol === "https:", (route) => { pictures.push(route.request().url()); route.fulfill({ status: 200, contentType: "image/png", body: PNG }); });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?config=test-config.json&owner=${encodeURIComponent(OWNER)}`);
  await page.waitForFunction(() => /NFT|No NFTs|rror|answered/.test(document.getElementById("status").textContent), null, { timeout: 30000 });
  const statusText = await page.locator("#status").textContent();
  const cards = await page.locator("#nfts li").count();
  check(cards === Number(COUNT), `${COUNT} cards listed`, `${cards}; status "${statusText}"`);
  check(!rpcCalls.includes("traverseiterator") && rpcCalls.includes("invokescript"), "tokensOf read in the VM (invokescript), no RPC session", rpcCalls.join(","));
  const pic = page.locator("#nfts li", { hasText: WITH_PIC }).locator("img");
  const loaded = await pic.evaluate((img) => new Promise((ok) => img.complete && img.naturalWidth ? ok(true)
    : (img.onload = () => ok(true), img.onerror = () => ok(false), setTimeout(() => ok(false), 10000)))).catch(() => false);
  check(loaded && pictures.length >= 1, `"${WITH_PIC}" shows its https picture`, `${await pic.count()} img, src ${await pic.getAttribute("src").catch(() => "-")}, requests ${pictures.join(" ")}`);
  const bad = page.locator("#nfts li", { hasText: BAD_PIC });
  check(await bad.locator("img").count() === 0 && /not loaded/.test(await bad.textContent()), `"${BAD_PIC}" (javascript: picture) is not loaded`);
  check(errors.length === 0, "no page errors", errors.join(" | "));
  await page.goto(`http://127.0.0.1:${server.address().port}/?config=test-config.json&owner=NbTiM6h8r99kpRtb428XcsUk1TzKed2gTd`);
  await page.waitForFunction(() => document.getElementById("status").textContent.length > 0, null, { timeout: 10000 });
  check(/checksum/.test(await page.locator("#status").textContent()), "a mistyped address is refused before any call");
} catch (e) { console.log("  ❌ " + (e.stack ?? e)); failed++; }
finally { await browser.close(); server.close(); }
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
