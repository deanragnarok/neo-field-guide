// Serves web/ and forwards Meshline relay HTTP calls on the same origin.
// Why: the public relay (relay.meshline.neo.builders, 2026-12-08) sends no CORS headers, so a browser page
// can't call it directly (G157). The page's RelayClientPool gets a fetch that rewrites
// https://<relay>/meshline/v1/... to /meshline-relay/<relay>/meshline/v1/..., and this server forwards it.
// Only hosts in RELAY_HOSTS are forwarded (an open proxy would be abused). Cookies, Origin and Referer are
// dropped. Messages are end-to-end encrypted, but this server sees session tokens and metadata: run it yourself.
// Usage: node server.mjs [port]   env RELAY_HOSTS=relay.meshline.neo.builders (comma-separated)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, resolve } from "node:path";

const PORT = Number(process.argv[2] ?? process.env.PORT ?? 8013);
const WEB = resolve(new URL("./web", import.meta.url).pathname);
const RELAY_HOSTS = new Set((process.env.RELAY_HOSTS ?? "relay.meshline.neo.builders").split(",").map((h) => h.trim()).filter(Boolean));
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
const PASS_REQ = ["content-type", "accept", "x-meshline-session"];
const PASS_RES = ["content-type", "retry-after", "cache-control"];
export const stats = { forwarded: 0, refused: 0 };

async function forward(req, res, host, rest) {
  if (!RELAY_HOSTS.has(host) || !rest.startsWith("/meshline/")) { stats.refused++; return res.writeHead(403).end("relay host not allowed"); }
  const chunks = []; for await (const c of req) chunks.push(c);
  const headers = {}; for (const h of PASS_REQ) if (req.headers[h]) headers[h] = req.headers[h];
  try {
    const r = await fetch(`https://${host}${rest}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual" });
    const out = {}; for (const h of PASS_RES) { const v = r.headers.get(h); if (v) out[h] = v; }
    stats.forwarded++;
    res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(502).end(String(e.message)); }
}

export function start(port = PORT) {
  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const m = url.pathname.match(/^\/meshline-relay\/([a-z0-9.-]+)(\/.*)$/i);
    if (m) return forward(req, res, m[1].toLowerCase(), m[2] + url.search);
    try {
      const p = join(WEB, decodeURIComponent(url.pathname).replace(/\/$/, "/index.html"));
      if (!p.startsWith(WEB)) throw new Error("outside");
      res.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" }).end(await readFile(p));
    } catch { res.writeHead(404).end(); }
  }).listen(port, "127.0.0.1");
}

if (import.meta.url === `file://${process.argv[1]}`) { start(); console.log(`http://127.0.0.1:${PORT}/  (relay hosts: ${[...RELAY_HOSTS].join(", ")})`); }
