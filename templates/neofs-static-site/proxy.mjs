// Serves a NeoFS-hosted site under your own domain: a reverse proxy in front of the REST gateway.
//   GATEWAY=https://rest.t5.fs.neo.org CID=<container> PORT=8080 node proxy.mjs
// Maps /a/b.css → <GATEWAY>/v1/objects/<CID>/by_attribute/FilePath/a/b.css, / and folder URLs (ending in /)
// to their index.html, and a missing object to the site's own 404.html (the gateway's 404 is JSON).
// Adds Cache-Control, which the gateway doesn't send. Put TLS in front (Caddy, nginx, a CDN); a plain
// CNAME to the gateway doesn't work (its TLS certificate and nginx host don't match your name).
// GET and HEAD only, so writes can't go through it. Tested 2026-12-09 (recipes/neofs-static-site.md).
import http from "node:http";

const GATEWAY = (process.env.GATEWAY ?? "https://rest.t5.fs.neo.org").replace(/\/$/, "");
const CID = process.env.CID;
const PORT = Number(process.env.PORT ?? 8080);
const MAX_AGE = Number(process.env.MAX_AGE ?? 60);   // seconds; a re-deploy shows up after at most this
if (!/^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(CID ?? "")) { console.error("set CID to the container ID"); process.exit(2); }
const BASE = `${GATEWAY}/v1/objects/${CID}/by_attribute/FilePath/`;
const PASS = ["content-type", "content-length", "last-modified", "accept-ranges", "content-range"];

async function fetchObject(path, req) {
  const headers = req.headers.range ? { range: req.headers.range } : {};
  return fetch(BASE + path, { method: req.method, headers });
}

export const server = http.createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { Allow: "GET, HEAD" }); return res.end(); }
  let path = new URL(req.url, "http://x").pathname.slice(1);
  if (path === "" || path.endsWith("/")) path += "index.html";
  if (path.split("/").some((s) => s === ".." || s === ".")) { res.writeHead(400); return res.end(); }
  try {
    let r = await fetchObject(path, req);
    let status = r.status;
    if (status === 404) { r = await fetchObject("404.html", { method: req.method, headers: {} }); if (!r.ok) r = null; }
    const out = { "X-Content-Type-Options": "nosniff", "Cache-Control": status === 404 ? "no-store" : `public, max-age=${MAX_AGE}` };
    if (r) for (const h of PASS) { const v = r.headers.get(h); if (v) out[h] = v; }
    else out["content-type"] = "text/plain; charset=utf-8";
    res.writeHead(status, out);
    if (req.method === "HEAD") return res.end();
    res.end(r ? Buffer.from(await r.arrayBuffer()) : "Not found\n");
  } catch (e) {
    res.writeHead(502, { "Content-Type": "text/plain" });
    res.end("gateway unreachable\n");
  }
});

if (import.meta.url === `file://${process.argv[1]}`) {
  server.listen(PORT, () => console.log(`serving ${BASE} on http://localhost:${PORT}/`));
}
