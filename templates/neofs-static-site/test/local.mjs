// Offline test: serves ../site through a stand-in for the NeoFS REST gateway's by_attribute route
// and runs check.mjs against it. The stand-in copies what the TestNet gateway does (checked 2026-12-09):
// GET /v1/objects/<cid>/by_attribute/FilePath/<path> → the object with that FilePath, its Content-Type,
// X-Content-Type-Options: nosniff; anything else → 404 {"message":"object not found","type":"GW"}.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSite } from "./check.mjs";

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "site");
const TYPES = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  png: "image/png", svg: "image/svg+xml" };   // same values scripts/neofs_site_deploy.sh sets
const CID = "2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6";
const PREFIX = `/v1/objects/${CID}/by_attribute/FilePath/`;

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const rel = p.startsWith(PREFIX) ? p.slice(PREFIX.length) : null;
  if (rel && !rel.split("/").includes("..")) {
    try {
      const body = await fs.readFile(path.join(SITE, rel));
      res.writeHead(200, { "Content-Type": TYPES[rel.split(".").pop()] ?? "application/octet-stream" });
      return res.end(body);
    } catch {}
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ message: "object not found", type: "GW" }));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const url = `http://127.0.0.1:${server.address().port}${PREFIX}index.html`;
console.log(`== local stand-in gateway ${url}`);
const failed = await checkSite(url, { build: "dev", gone: ["old.html"], present: ["docs/guide.html"] });
server.close();
console.log(failed ? `FAIL (${failed})` : "PASS");
process.exit(failed ? 1 : 0);
