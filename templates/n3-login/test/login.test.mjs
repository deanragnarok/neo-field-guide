// The checks and the attacks, against the real server over HTTP. No packages needed: node --test test/login.test.mjs
// Keys are made in memory for each run.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, test } from "node:test";
import { MAINNET, TESTNET, addressOf, scriptHash, signData, verifyResponse } from "../server/nep20.mjs";
import { createApp } from "../server/server.mjs";

const T0 = 1_790_000_000;
function newWallet() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const j = publicKey.export({ format: "jwk" });
  const x = Buffer.from(j.x, "base64url"), y = Buffer.from(j.y, "base64url");
  const pubkey = Buffer.concat([Buffer.from([y[31] & 1 ? 3 : 2]), x]);
  return { privateKey, pubkey, address: addressOf(pubkey) };
}
const sign = (w, data) => crypto.sign("sha256", data, { key: w.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
function answer(w, c, { now = c.timestamp + 5, network = c.networks[0], domain = c.domain, action = c.action } = {}) {
  const data = signData({ nonce: c.nonce, timestamp: now, network, hash: scriptHash(w.pubkey), action, domain });
  return { algorithm: "ECDSA-P256", network, pubkey: w.pubkey.toString("hex"), address: w.address, nonce: c.nonce, timestamp: now, signature: sign(w, data) };
}

const servers = [];
after(() => servers.forEach((s) => s.close()));
async function start(opts = {}) {
  const time = { now: T0 }, origin = opts.origin ?? "http://localhost:8787";
  const s = createApp({ origin, networks: [TESTNET], clock: () => time.now, ...opts });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return { port: s.address().port, origin, time };
}
// A browser: keeps cookies, sends Origin. node:http, so that a test can also set Host.
class Browser {
  constructor(app) { this.app = app; this.jar = {}; }
  req(method, path, body, headers = {}) {
    const h = { ...(method === "POST" ? { origin: this.app.origin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }),
      cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join("; "), ...headers };
    for (const k of Object.keys(h)) if (h[k] === undefined) delete h[k];
    return new Promise((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port: this.app.port, method, path, headers: h }, async (res) => {
        let t = ""; for await (const c of res) t += c;
        this.setCookies = res.headers["set-cookie"] ?? [];
        for (const c of this.setCookies) {
          const [k, v] = c.split(";")[0].split("=");
          if (/Max-Age=0/.test(c)) delete this.jar[k]; else this.jar[k] = v;
        }
        let json; try { json = JSON.parse(t); } catch { /* a page */ }
        resolve({ status: res.statusCode, json, text: t, headers: res.headers });
      });
      r.on("error", reject);
      r.end(typeof body === "string" ? body : body === undefined ? undefined : JSON.stringify(body));
    });
  }
  challenge = async (headers) => (await this.req("POST", "/api/challenge", undefined, headers)).json;
  login = (a) => this.req("POST", "/api/login", a);
  me = async () => (await this.req("GET", "/api/me")).json.address;
  async signIn(w) { const r = await this.login(answer(w, await this.challenge())); assert.equal(r.status, 200, r.text); return r; }
}
const refused = (r, code, status = 401) => { assert.equal(r.status, status, r.text); assert.equal(r.json.error, code); };

test("NeoLine's published vector: same bytes, same address, signature verifies", () => {
  // neoline v5.9.10 src/app/popup/_lib/neo3-sign-data.spec.ts (public test key: private key 1)
  const pubkey = Buffer.from("036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296", "hex");
  const c = { action: "Authentication", domain: "test.nexo.example", networks: [TESTNET], nonce: "1234567890123456789", timestamp: 1710000000 };
  assert.equal(signData({ ...c, timestamp: 1710000001, network: TESTNET, hash: scriptHash(pubkey) }).toString("hex"),
    "1581e97df41022118187ec654e33543566de052617e55519358c3885e049e3d3e07efe7e0e41757468656e7469636174696f6e11746573742e6e65786f2e6578616d706c65");
  assert.equal(verifyResponse(c, { algorithm: "ECDSA-P256", network: TESTNET, pubkey: pubkey.toString("hex"), address: "NVHt5YtAnadMwntAVAJLUy36M2nLYKHUeK",
    nonce: c.nonce, timestamp: 1710000001, signature: "SQulFepdhnVtCN5tebiE0/lMHPESOyCo9noxrmBDi+Nbw6WURIR3WfnPKo6I/2r7QXeV8numITL7RJUCuG3XJA==" }, 1710000002),
  "NVHt5YtAnadMwntAVAJLUy36M2nLYKHUeK");
});

test("sign in, read and write your own data, sign out", async () => {
  const app = await start(), a = new Browser(app), b = new Browser(app), wa = newWallet(), wb = newWallet();
  assert.equal(await a.me(), null);
  refused(await a.req("GET", "/api/note"), "signed-out");
  await a.signIn(wa); await b.signIn(wb);
  assert.equal(await a.me(), wa.address);
  assert.equal((await a.req("POST", "/api/note", { note: "mine", address: wb.address })).status, 200);
  assert.equal((await a.req("GET", "/api/note")).json.note, "mine");
  assert.equal((await b.req("GET", "/api/note")).json.note, "", "another account sees nothing");
  const old = { ...a.jar };
  await a.req("POST", "/api/logout");
  assert.equal(await a.me(), null);
  a.jar = old;
  assert.equal(await a.me(), null, "a copied cookie is dead after signing out");
});

test("a sign-in works once", async () => {
  const app = await start(), a = new Browser(app), w = newWallet();
  const ans = answer(w, await a.challenge()), before = { ...a.jar };
  assert.equal((await a.login(ans)).status, 200);
  a.jar = before;                                  // somebody recorded the cookie and the answer
  refused(await a.login(ans), "used");
});

test("a second sign-in replaces the session", async () => {
  const app = await start(), a = new Browser(app);
  await a.signIn(newWallet()); const first = { ...a.jar };
  const w2 = newWallet(); await a.signIn(w2);
  assert.equal(await a.me(), w2.address);
  a.jar = first; assert.equal(await a.me(), null);
});

test("ATTACK sign the victim in to the attacker's account: refused, the challenge belongs to one browser", async () => {
  const app = await start(), attacker = new Browser(app), victim = new Browser(app);
  const ans = answer(newWallet(), await attacker.challenge());
  refused(await victim.login(ans), "expired");     // victim's browser has no challenge
  await victim.challenge();
  refused(await victim.login(ans), "nonce");       // or its own
  assert.equal(await victim.me(), null);
});

test("ATTACK fake site passes a real challenge on: the wallet signs the fake site's name, refused", async () => {
  const app = await start(), attacker = new Browser(app), victimWallet = newWallet();
  // The wallet only signs a challenge whose domain is the page it is on, so the fake site rewrites the domain.
  const c = await attacker.challenge();
  refused(await attacker.login(answer(victimWallet, { ...c, domain: "fake.example" })), "signature");
});

test("ATTACK the same with a forged Host header: the domain comes from ORIGIN", async () => {
  const app = await start(), attacker = new Browser(app), victimWallet = newWallet();
  const forged = { host: "fake.example", "x-forwarded-host": "fake.example" };
  const c = await attacker.challenge(forged);
  assert.equal(c.domain, "localhost");
  const ans = answer(victimWallet, { ...c, domain: "fake.example" });
  refused(await attacker.req("POST", "/api/login", ans, forged), "signature");
  // Why it matters: a server that takes the domain from the request accepts this very answer.
  assert.equal(verifyResponse({ ...c, domain: forged.host }, ans, app.time.now), victimWallet.address);
});

test("ATTACK another site's page posts to the server: refused", async () => {
  const app = await start(), a = new Browser(app); await a.signIn(newWallet());
  for (const origin of ["https://fake.example", "null", undefined, "http://localhost:9999"]) {
    for (const p of ["/api/challenge", "/api/login", "/api/logout", "/api/note"]) refused(await a.req("POST", p, { note: "x" }, { origin }), "origin", 403);
  }
  refused(await a.req("POST", "/api/note", "note=x", { "content-type": "text/plain" }), "type", 415);
});

test("forged, old and changed challenges are refused", async () => {
  const app = await start(), a = new Browser(app), w = newWallet();
  let c = await a.challenge();
  const [nonce, ts, tag] = a.jar.challenge.split(".");
  a.jar.challenge = `${nonce}.${Number(ts) + 1}.${tag}`; refused(await a.login(answer(w, c)), "expired");
  a.jar.challenge = `${BigInt(nonce) ^ 1n}.${ts}.${tag}`; refused(await a.login(answer(w, c)), "expired");
  for (const bad of ["", "..", "x", `${nonce}.${ts}`]) { a.jar.challenge = bad; refused(await a.login(answer(w, c)), "expired"); }
  c = await a.challenge();
  app.time.now = T0 + 300; const late = answer(w, c, { now: T0 + 300 }), jar = { ...a.jar };
  app.time.now = T0 + 301; refused(await a.login(late), "expired");
  app.time.now = T0 + 300; a.jar = jar; assert.equal((await a.login(late)).status, 200);
});

test("changed answers are refused", async () => {
  const app = await start(), a = new Browser(app), w = newWallet(), other = newWallet();
  const c = await a.challenge(), good = answer(w, c);
  const flip = Buffer.from(good.signature, "base64"); flip[10] ^= 1;
  const cases = [
    [{ nonce: String(BigInt(c.nonce) ^ 1n) }, "nonce"], [{ nonce: Number(c.nonce) }, "nonce"], [{ nonce: undefined }, "nonce"],
    [{ network: MAINNET }, "network"], [{ network: String(TESTNET) }, "network"],
    [{ address: other.address }, "address"], [{ pubkey: other.pubkey.toString("hex") }, "address"],
    [{ pubkey: other.pubkey.toString("hex"), address: other.address }, "signature"],
    [{ pubkey: "02" + "ff".repeat(32) }, "pubkey"], [{ pubkey: "00" }, "pubkey"], [{ pubkey: [good.pubkey] }, "pubkey"], [{ signature: [good.signature] }, "signature"],
    [{ timestamp: good.timestamp + 1 }, "signature"], [{ timestamp: T0 + 9999 }, "clock"], [{ timestamp: -1 }, "clock"], [{ timestamp: "x" }, "clock"],
    [{ signature: flip.toString("base64") }, "signature"], [{ signature: "" }, "signature"], [{ signature: Buffer.alloc(64).toString("base64") }, "signature"],
    [{ algorithm: "none" }, "algorithm"],
  ];
  for (const [change, code] of cases) refused(await a.login({ ...good, ...change }), code);
  refused(await a.login(answer(w, { ...c, action: "Transfer" })), "signature");
  for (const body of ["null", "[]", "1", '"x"']) assert.equal((await a.login(body)).status, 401);
  refused(await a.login("{"), "json", 400);
  refused(await a.login({ pad: "x".repeat(9000) }), "size", 413);
  assert.equal((await a.login(good)).status, 200, "the untouched answer still works");
});

test("the format NeoLine used before 5.9.7 is refused with its own message", async () => {
  const app = await start(), a = new Browser(app), w = newWallet(), c = await a.challenge(), now = T0 + 1;
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, u64 = Buffer.alloc(8); u64.writeBigUInt64LE(BigInt(c.nonce));
  const old = Buffer.concat([u32(TESTNET), u64, u32(now), Buffer.from(scriptHash(w.pubkey)).reverse()]);
  refused(await a.login({ ...answer(w, c, { now }), signature: sign(w, old) }), "old-wallet");
});

test("OneGate's number nonce (up to 2^53-1) is accepted, a rounded one isn't", () => {
  const w = newWallet(), c = { action: "Authentication", domain: "a.example", networks: [MAINNET], nonce: "9007199254740991", timestamp: T0 };
  assert.equal(verifyResponse(c, { ...answer(w, c), nonce: 9007199254740991 }, T0), w.address);
  const big = { ...c, nonce: "9007199254740993" };
  assert.throws(() => verifyResponse(big, { ...answer(w, big), nonce: 9007199254740993 }, T0), { code: "nonce" });
});

test("ATTACK one key fills the session store: only its own sessions go", async () => {
  const app = await start({ maxSessions: 30 }), user = new Browser(app), w = newWallet(), attacker = newWallet();
  await user.signIn(w);
  const tabs = [];
  for (let i = 0; i < 60; i++) { const b = new Browser(app); await b.signIn(attacker); tabs.push(b); }
  assert.equal(await user.me(), w.address, "the user is still signed in");
  assert.equal((await Promise.all(tabs.map((b) => b.me()))).filter(Boolean).length, 10, "the attacker keeps 10");
  await new Browser(app).signIn(newWallet());      // and others can still sign in
});

test("a full store drops the oldest session, never refuses a sign-in", async () => {
  const app = await start({ maxSessions: 3 }), all = [];
  for (let i = 0; i < 5; i++) { const b = new Browser(app); await b.signIn(newWallet()); all.push(b); }
  assert.deepEqual((await Promise.all(all.map((b) => b.me()))).map(Boolean), [false, false, true, true, true]);
});

test("sessions end after 12 hours", async () => {
  const app = await start(), a = new Browser(app); await a.signIn(newWallet());
  app.time.now += 12 * 3600 - 1; assert.notEqual(await a.me(), null);
  app.time.now += 1; assert.equal(await a.me(), null);
  refused(await a.req("POST", "/api/note", { note: "x" }), "signed-out");
});

test("cookies and headers; ORIGIN must be https outside localhost", async () => {
  const app = await start({ origin: "https://app.example.com" }), a = new Browser(app);
  assert.equal((await a.challenge()).domain, "app.example.com");
  await a.signIn(newWallet());
  const c = a.setCookies.find((x) => x.startsWith("__Host-session="));
  for (const flag of ["Path=/", "HttpOnly", "SameSite=Lax", "Secure"]) assert.ok(c.includes(flag), flag);
  assert.ok(!/Domain=/i.test(c));
  assert.equal((await a.req("GET", "/api/me")).headers["cache-control"], "no-store");
  const page = await a.req("GET", "/");
  assert.match(page.headers["content-security-policy"], /script-src 'self'.*frame-ancestors 'none'/);
  for (const p of ["/../server/server.mjs", "/server/server.mjs", "/%2e%2e/package.json", "/__proto__", "/constructor"]) assert.equal((await a.req("GET", p)).status, 404, p);
  for (const origin of ["http://app.example.com", "https://app.example.com/", "https://app.example.com/login", "app.example.com"]) assert.throws(() => createApp({ origin }), undefined, origin);
});
