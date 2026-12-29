// Serves web/ and sends signed claims for people without GAS. Node ≥ 20, no dependencies; needs neo-go.
//   RPC=… CONTRACT=0x… RELAYER_ADDRESS=N… RELAYER_WALLET_CONFIG=wallet-config.yml node relayer/relayer.mjs
// The wallet config (path + password of a wallet you made with neo-go) is only passed to neo-go, never read here. Use a
// separate account with a little GAS on it: that is the most this service can lose.
//
// What it refuses, because the relayer pays for every transaction, also a failed one:
//   - anything whose test run fails (a wrong or expired signature, an address not on the list, a second claim);
//   - a recipient that is a contract, or that a node can't tell about: its onNEP17Payment runs on the relayer's fee, and it could pass the test run, then
//     fail in the block, again and again (nothing is claimed then, so the signature stays good);
//   - more than maxTries sends per address a day and maxPerHour in total, and any claim that needs more than MAX_FEE_GAS.
// It builds the transaction itself, with the system fee of its own test run, and neo-go only signs and sends it: no
// transaction can cost more than the cap. (`neo-go contract invokefunction` sets the fee from a second test run of its own.)
// It signs with witness scope None: the transaction pays the fee and gives no contract any right over the account.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normHash, addressToHash, base64ToHash, feeProbeTx } from "../web/n3.js";
import { claimInvocation, claimSigners, evmHex, reason } from "../web/claim.js";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
class Refuse extends Error { constructor(status, message) { super(message); this.status = status; } }

export function parseClaim(b) {
  const bad = new Refuse(400, "This claim is malformed. Sign again.");
  try {
    const c = { evm: evmHex(b.evm), recipient: normHash(b.recipient), validUntil: Number(b.validUntil), publicKey: b.publicKey, signature: b.signature };
    if (!Number.isSafeInteger(c.validUntil) || c.validUntil <= 0) throw bad;
    if (!/^0x[0-9a-f]{128}$/.test(c.publicKey) || !/^0x[0-9a-f]{130}$/.test(c.signature)) throw bad;
    return c;
  } catch { throw bad; }
}

const le = (n, size) => { const b = Buffer.alloc(size); size === 8 ? b.writeBigInt64LE(BigInt(n)) : b.writeUInt32LE(n); return b; };
const varint = (n) => (n < 0xfd ? Buffer.from([n]) : Buffer.from([0xfd, n & 0xff, n >> 8]));

/** Unsigned transaction with one signer, scope None, as a neo-go ParameterContext (G183), and its id. */
export function signingContext({ script, relayer, network, sysfee, netfee, vub, nonce = crypto.randomBytes(4).readUInt32LE() }) {
  const code = Buffer.from(script, "base64"), signer = Buffer.from(normHash(relayer).slice(2), "hex").reverse();
  const tx = Buffer.concat([Buffer.from([0]), le(nonce, 4), le(sysfee, 8), le(netfee, 8), le(vub, 4), Buffer.from([1]), signer, Buffer.from([0, 0]), varint(code.length), code]);
  const hash = "0x" + crypto.createHash("sha256").update(tx).digest().reverse().toString("hex");
  return { type: "Neo.Network.P2P.Payloads.Transaction", network, hash, data: tx.toString("base64"), items: {} };
}

const BLOCKS = 20;   // a claim that isn't in a block after about a minute never will be, so a later try can't meet it
export function createRelayer({ contract, relayer, rpc, sign, maxFee = 5_000_000n, maxTries = 3, maxPerHour = 100, now = Date.now }) {
  const tries = new Map();        // evm → [{ at, txid, key }] of the last 24 h
  let queue = Promise.resolve(), waiting = 0;
  const recent = () => { for (const [k, l] of tries) { const keep = l.filter((t) => now() - t.at < 864e5); keep.length ? tries.set(k, keep) : tries.delete(k); } };
  // "Unknown contract" (-102, NeoGo and C#) is the only answer that means no contract. Can't tell = refuse.
  const isContract = async (hash) => { try { await rpc("getcontractstate", [hash]); return true; } catch (e) { if (e.code === -102) return false; throw e; } };
  const prepare = async (c) => {
    const inv = claimInvocation(contract, c);
    const r = await rpc("invokefunction", [inv.hash, inv.operation, inv.args, claimSigners(relayer)]);
    if (r.state !== "HALT") throw new Refuse(409, reason(r.exception));
    const [fee, height, version] = [await rpc("calculatenetworkfee", [feeProbeTx(r.script)]), await rpc("getblockcount", []), await rpc("getversion", [])];
    if (BigInt(r.gasconsumed) + BigInt(fee.networkfee) > maxFee) throw new Refuse(409, "This claim costs more than the relayer pays. Send it with your own N3 wallet.");
    return signingContext({ script: r.script, relayer, network: version.protocol.network, sysfee: r.gasconsumed, netfee: fee.networkfee, vub: height + BLOCKS });
  };
  async function one(c) {
    recent();
    const key = JSON.stringify(c), mine = tries.get(c.evm) ?? [];
    const last = mine.at(-1);
    if (last && now() - last.at < 90_000) {        // still on its way: the test run can't see it yet
      if (last.key === key && last.txid) return { txid: last.txid };
      throw new Refuse(409, "A claim for this address was just sent. Wait two minutes.");
    }
    if (mine.length >= maxTries) throw new Refuse(429, "Too many tries for this address today. Send it with your own N3 wallet.");
    if ([...tries.values()].flat().filter((t) => now() - t.at < 36e5).length >= maxPerHour) throw new Refuse(503, "The relayer is busy. Try later, or send it with your own N3 wallet.");
    if (await isContract(c.recipient))
      throw new Refuse(409, "The relayer doesn't pay out to contracts. Send it with your own N3 wallet.");
    const ctx = await prepare(c);
    const t = { at: now(), txid: ctx.hash, key };
    tries.set(c.evm, [...mine, t]);                // counted before sending: an unclear answer counts too
    await sign(ctx);
    return { txid: t.txid };
  }
  return async function claim(body) {              // one at a time
    const c = parseClaim(body);
    if (waiting >= 20) throw new Refuse(503, "The relayer is busy. Try again in a minute.");
    waiting++;
    const p = queue.then(() => one(c));
    queue = p.catch(() => {});
    try { return await p; } finally { waiting--; }
  };
}

export function jsonRpc(url) {
  return async (method, params) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "claim-relayer" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15000) });
    const b = await res.json();
    if (b.error) throw Object.assign(new Error(b.error.message), { rpc: true, code: b.error.code });
    return b.result;
  };
}

/** neo-go signs the prepared transaction and sends it. The key stays inside neo-go. */
export function neoGoSign({ rpcUrl, address, walletConfig, bin = "neo-go" }) {
  return async (ctx) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claim-")), file = path.join(dir, "ctx.json");
    try {
      fs.writeFileSync(file, JSON.stringify(ctx));
      await new Promise((ok, no) => execFile(bin, ["wallet", "sign", "--wallet-config", walletConfig, "-a", address, "--in", file, "-r", rpcUrl],
        { timeout: 30000 }, (e, so, se) => (e ? no(new Error(se || e.message)) : ok(so))));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
}

export function serve({ claim, config, port, host = "127.0.0.1" }) {
  const server = http.createServer(async (req, res) => {
    const send = (status, type, data) => { res.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff", "content-security-policy": "frame-ancestors 'none'" }); res.end(data); };
    const json = (status, o) => send(status, "application/json", JSON.stringify(o));
    const p = new URL(req.url, "http://x").pathname;
    try {
      if (p === "/claim") {
        if (req.method !== "POST" || !/^application\/json/.test(req.headers["content-type"] ?? "")) return json(405, { message: "POST JSON" });
        let body = "";
        for await (const ch of req) { body += ch; if (body.length > 4096) return json(413, { message: "too large" }); }
        let b; try { b = JSON.parse(body); } catch { return json(400, { message: "not JSON" }); }
        return json(200, await claim(b));
      }
      if (p === "/config.json") return json(200, config);
      const file = path.join(WEB, path.normalize(p === "/" ? "/index.html" : p));
      if (!file.startsWith(WEB + path.sep) || !TYPES[path.extname(file)]) return send(404, "text/plain", "not found");
      send(200, TYPES[path.extname(file)], await fs.promises.readFile(file));
    } catch (e) {
      if (e instanceof Refuse) return json(e.status, { message: e.message });
      if (e.code === "ENOENT") return send(404, "text/plain", "not found");
      console.error("claim:", e.message);          // the operator sees why; the visitor doesn't
      json(502, { message: "The relayer couldn't send it just now. If nothing arrives in a minute, try again." });
    }
  });
  return new Promise((r) => server.listen(port, host, () => r(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const { RPC, CONTRACT, RELAYER_ADDRESS, RELAYER_WALLET_CONFIG, PORT = "8788", HOST = "127.0.0.1", NEO_GO = "neo-go", MAX_FEE_GAS = "0.05" } = process.env;
  if (!RPC || !CONTRACT || !RELAYER_ADDRESS || !RELAYER_WALLET_CONFIG) { console.error("set RPC, CONTRACT, RELAYER_ADDRESS and RELAYER_WALLET_CONFIG"); process.exit(2); }
  const contract = normHash(CONTRACT), rpc = jsonRpc(RPC);
  const { protocol } = await rpc("getversion", []);
  const token = base64ToHash((await rpc("invokefunction", [contract, "getToken", []])).stack[0].value);   // fails now if the contract is wrong
  const claim = createRelayer({ contract, rpc, relayer: await addressToHash(RELAYER_ADDRESS), maxFee: BigInt(Math.round(Number(MAX_FEE_GAS) * 1e8)),
    sign: neoGoSign({ rpcUrl: RPC, address: RELAYER_ADDRESS, walletConfig: RELAYER_WALLET_CONFIG, bin: NEO_GO }) });
  const file = JSON.parse(fs.readFileSync(path.join(WEB, "config.json"), "utf8"));
  // RPC may carry an API key, so visitors never get it: they read through PAGE_RPC or config.json's list.
  await serve({ claim, port: Number(PORT), host: HOST, config: { ...file, network: protocol.network, contract, rpc: process.env.PAGE_RPC?.split(",") ?? file.rpc, relayer: "claim" } });
  console.log(`claims for token ${token} on network ${protocol.network}: http://${HOST}:${PORT}`);
}
