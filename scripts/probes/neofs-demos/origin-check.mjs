// Can a page served from a NeoFS gateway reach the chains? Opens a page on the gateway in headless Chromium and,
// from that origin, calls the N3 TestNet and Neo X T4 RPCs the demo pages use, opens the WalletConnect relay
// WebSocket, and loads a module script from the same container. Prints the gateway's CSP and each RPC's CORS answer.
//   node origin-check.mjs [page URL on the gateway]
import { chromium } from "playwright";
const PAGE = process.argv[2] ?? "https://rest.t5.fs.neo.org/v1/objects/2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6/by_attribute/FilePath/index.html";
const N3 = ["https://rpc.t5.n3.nspcc.ru:20331"];
const NEOX = ["https://neoxt4seed1.ngd.network", "https://neoxt4seed2.ngd.network", "https://neoxt4seed3.ngd.network", "https://testnet.rpc.banelabs.org"];
let failed = 0;
const check = (c, m) => { console.log(`  ${c ? "✅" : "❌"} ${m}`); if (!c) failed++; };
const b = await chromium.launch(); const p = await b.newPage();
const resp = await p.goto(PAGE);
const h = resp.headers();
console.log(`== ${PAGE}\n     CSP: ${h["content-security-policy"] ?? "(none)"}`);
check(!/connect-src|default-src|script-src/.test(h["content-security-policy"] ?? ""), "gateway CSP doesn't restrict connect-src / script-src");
const call = (url, body) => p.evaluate(async ([url, body]) => {
  try { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
        return { ok: r.ok, status: r.status, body: (await r.text()).slice(0, 120) }; }
  catch (e) { return { ok: false, error: String(e) }; } }, [url, body]);
for (const u of N3) {
  const r = await call(u, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getblockcount", params: [] }));
  check(r.ok && /"result":\d+/.test(r.body), `N3 ${u} getblockcount from the gateway origin (${r.status ?? r.error})`);
  const t = await call(u, JSON.stringify({ jsonrpc: "2.0", id: 2, method: "getnep17transfers", params: ["NT3gkZ7mkYFqZKir3kdJk3Bq3dzCPuKJA9"] }));
  check(t.ok && /"result"/.test(t.body), `N3 ${u} getnep17transfers (history) (${t.status ?? t.error})`);
}
for (const u of NEOX) {
  const r = await call(u, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }));
  check(r.ok && /0xba9304/.test(r.body), `Neo X T4 ${u} eth_chainId (${r.status ?? r.error}) ${r.ok ? "" : r.body ?? ""}`);
}
const ws = await p.evaluate(() => new Promise((ok) => {
  const s = new WebSocket("wss://relay.walletconnect.org/?projectId=0000"); const t = setTimeout(() => ok("timeout"), 8000);
  s.onopen = () => { clearTimeout(t); s.close(); ok("open"); }; s.onerror = () => { clearTimeout(t); ok("error (a bad project ID is refused at the relay; the G177 probe paired from this origin with a real one)"); };
}));
console.log(`     WalletConnect relay WebSocket with a dummy project ID: ${ws}`);
const mod = await p.evaluate(async () => { const u = new URL("app.js", location.href); u.pathname = u.pathname.replace(/[^/]*$/, "app.js"); try { await import(u.href); return "loaded"; } catch (e) { return String(e); } });
check(mod === "loaded", `module script from the same container (app.js): ${mod}`);
await b.close();
console.log(failed ? `FAIL (${failed})` : "PASS"); process.exit(failed ? 1 : 0);
