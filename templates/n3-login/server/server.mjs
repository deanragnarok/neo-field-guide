// "Sign in with Neo": serves web/ and checks logins. Node ≥ 20, no dependencies.
//   ORIGIN=https://app.example.com NETWORKS=860833102 node server/server.mjs
// ORIGIN is the exact address users see in the browser. The signed domain comes from it, never from a request.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LoginError, MAX_AGE, TESTNET, newChallenge, verifyResponse } from "./nep20.mjs";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const FILES = { "/": ["index.html", "text/html; charset=utf-8"], "/app.js": ["app.js", "text/javascript"],
  "/providers.js": ["providers.js", "text/javascript"], "/style.css": ["style.css", "text/css"] };
const SESSION_AGE = 12 * 3600, MAX_BODY = 8192, MAX_NOTE = 1000;

const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
};

class Http extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

export function createApp({ origin, networks = [TESTNET], clock = () => Math.floor(Date.now() / 1000), maxSessions = 50_000, maxPerAddress = 10 }) {
  const url = new URL(origin);
  if (url.origin !== origin) throw new Error(`ORIGIN must be scheme://host[:port] with nothing after it, e.g. ${url.origin}`);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) throw new Error("ORIGIN must be https:// (plain http only for localhost)");
  const secure = url.protocol === "https:";
  // __Host-: the browser refuses the cookie unless it is Secure, for "/" and set by this exact host, so another
  // subdomain can't plant one.
  const NAME = (n) => (secure ? "__Host-" : "") + n;
  const cookie = (name, value, age) => `${NAME(name)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? "; Secure" : ""}`;

  // In memory: a restart signs everybody out. For several server processes, share SECRET, `used` and `sessions` (e.g. Redis).
  const SECRET = crypto.randomBytes(32);
  const used = new Map();                          // nonce → time it can be forgotten
  const sessions = new Map();                      // sha256(token) → { address, network, expires }
  const notes = new Map();                         // address → text. Stands in for your app's own data.
  // Drops what has expired, then makes room: an address keeps its newest sessions, and when the store is full the
  // oldest session goes. Refusing new ones instead would let one key fill the store and lock everybody out.
  function makeRoom(address) {
    const now = clock(), own = [];
    for (const [k, t] of used) if (t < now) used.delete(k);
    for (const [k, s] of sessions) {               // a Map keeps insertion order: oldest first
      if (s.expires <= now) sessions.delete(k);
      else if (s.address === address) own.push(k);
    }
    for (const k of own.slice(0, Math.max(0, own.length - maxPerAddress + 1))) sessions.delete(k);
    if (sessions.size >= maxSessions) sessions.delete(sessions.keys().next().value);
  }

  // The challenge lives in the browser's cookie, signed by us: nothing is stored for people who never finish, and an
  // answer only counts in the browser that asked. Without that, somebody can sign you in to THEIR account.
  const mac = (nonce, timestamp) => crypto.createHmac("sha256", SECRET).update(`challenge|${nonce}|${timestamp}`).digest("base64url");
  const pack = (c) => `${c.nonce}.${c.timestamp}.${mac(c.nonce, c.timestamp)}`;
  function unpack(value) {
    const [nonce, timestamp, tag] = (value ?? "").split(".");
    const want = Buffer.from(mac(nonce, timestamp)), got = Buffer.from(tag ?? "");
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    return { ...newChallenge({ domain: url.hostname, networks, now: Number(timestamp) }), nonce };
  }

  const readCookie = (req, name) => {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const i = part.indexOf("=");
      if (part.slice(0, i).trim() === NAME(name)) return part.slice(i + 1).trim();
    }
  };
  const tokenKey = (t) => crypto.createHash("sha256").update(t).digest("hex");   // a leaked store holds no usable tokens
  function session(req) {
    const t = readCookie(req, "session");
    const s = t && sessions.get(tokenKey(t));
    return s && s.expires > clock() ? s : null;
  }
  const needSession = (req) => session(req) ?? (() => { throw new Http(401, "signed-out", "sign in first"); })();
  const endSession = (req) => { const t = readCookie(req, "session"); if (t) sessions.delete(tokenKey(t)); };

  async function body(req) {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new Http(415, "type", "send JSON");
    const chunks = []; let size = 0;
    for await (const c of req) { if ((size += c.length) > MAX_BODY) throw new Http(413, "size", "too large"); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Http(400, "json", "bad JSON"); }
  }

  const api = {
    "GET /api/me": async (req) => { const s = session(req); return { json: s ? { address: s.address, network: s.network, expires: s.expires } : { address: null } }; },
    "POST /api/challenge": async () => {
      const c = newChallenge({ domain: url.hostname, networks, now: clock() });
      return { json: c, cookies: [cookie("challenge", pack(c), MAX_AGE)] };
    },
    "POST /api/login": async (req) => {
      const answer = await body(req);
      const c = unpack(readCookie(req, "challenge"));
      if (!c) throw new Http(401, "expired", "no challenge for this browser");
      if (used.has(c.nonce)) throw new Http(401, "used", "challenge already used");
      const address = verifyResponse(c, answer, clock());
      used.set(c.nonce, c.timestamp + MAX_AGE + 2);
      endSession(req);                             // a new token on every sign-in
      makeRoom(address);
      const token = crypto.randomBytes(32).toString("base64url");
      const s = { address, network: answer.network, expires: clock() + SESSION_AGE };
      sessions.set(tokenKey(token), s);
      return { json: s, cookies: [cookie("session", token, SESSION_AGE), cookie("challenge", "", 0)] };
    },
    "POST /api/logout": async (req) => { endSession(req); return { json: { address: null }, cookies: [cookie("session", "", 0)] }; },
    // Private data: always keyed by the session's address, never by one the page sends.
    "GET /api/note": async (req) => ({ json: { note: notes.get(needSession(req).address) ?? "" } }),
    "POST /api/note": async (req) => {
      const { address } = needSession(req), { note } = (await body(req)) ?? {};
      if (typeof note !== "string" || note.length > MAX_NOTE) throw new Http(400, "note", `a note is text, at most ${MAX_NOTE} characters`);
      notes.set(address, note);
      return { json: { note } };
    },
  };

  return http.createServer(async (req, res) => {
    const send = (status, json, cookies = []) => {
      res.writeHead(status, { ...HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store", ...(cookies.length ? { "Set-Cookie": cookies } : {}) });
      res.end(JSON.stringify(json));
    };
    try {
      const p = req.url.split("?")[0];
      if (req.method === "GET" && Object.hasOwn(FILES, p)) {
        const [file, type] = FILES[p];
        res.writeHead(200, { ...HEADERS, "Content-Type": type, "Cache-Control": "no-cache" });
        return res.end(fs.readFileSync(path.join(WEB, file)));
      }
      const route = `${req.method} ${p}`;
      if (!Object.hasOwn(api, route)) throw new Http(404, "not-found", "not found");
      // Browsers send Origin with every POST: refuse other sites' pages.
      if (req.method === "POST" && req.headers.origin !== origin) throw new Http(403, "origin", `open the page at ${origin}`);
      const { json, cookies } = await api[route](req);
      send(200, json, cookies);
    } catch (e) {
      if (e instanceof LoginError) return send(401, { error: e.code, message: e.message });
      if (e instanceof Http) return send(e.status, { error: e.code, message: e.message });
      console.error(e);
      send(500, { error: "server", message: "server error" });
    }
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8787), origin = process.env.ORIGIN ?? `http://localhost:${port}`;
  const networks = (process.env.NETWORKS ?? String(TESTNET)).split(",").map(Number);
  if (!networks.length || networks.some((n) => !Number.isInteger(n) || n <= 0)) { console.error("NETWORKS: comma-separated network magics"); process.exit(2); }
  let app;
  try { app = createApp({ origin, networks }); } catch (e) { console.error(e.message); process.exit(2); }
  // Loopback only: put an HTTPS reverse proxy in front (README).
  app.listen(port, "127.0.0.1", () => console.log(`open ${origin} | networks ${networks.join(", ")}`));
}
