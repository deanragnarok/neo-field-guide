// NEP-20 "Sign in with Neo": the challenge a server issues and the check of a wallet's answer (NEP-21 `authenticate`).
// No dependencies. Byte layout: knowledge/concepts/n3-dapp-wallets.md (NEP-20 login), G123.
import crypto from "node:crypto";

export const MAINNET = 860833102, TESTNET = 894710606;
export const MAX_AGE = 5 * 60;                    // seconds a challenge lives, and the most a wallet's clock may be off

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();

function base58(buf) {
  let n = BigInt("0x" + buf.toString("hex")), out = "";
  for (; n > 0n; n /= 58n) out = B58[Number(n % 58n)] + out;
  return out;                                     // N3 addresses start with 0x35, so no leading-zero case
}

// The 20 bytes inside the address (serialised order), from a compressed public key: single-signature accounts only.
export function scriptHash(pubkey) {
  const script = Buffer.concat([Buffer.from("0c21", "hex"), pubkey, Buffer.from("4156e7b327", "hex")]);
  return crypto.createHash("ripemd160").update(sha256(script)).digest();
}
export function addressOf(pubkey) {
  const data = Buffer.concat([Buffer.from([0x35]), scriptHash(pubkey)]);
  return base58(Buffer.concat([data, sha256(sha256(data)).subarray(0, 4)]));
}

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (s) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(s)); return b; };
function varString(s) {
  const b = Buffer.from(s, "utf8");
  if (b.length >= 0xfd) throw new Error("string too long");   // "Authentication" and a hostname (≤ 253) are shorter
  return Buffer.concat([Buffer.from([b.length]), b]);
}

export function signData({ nonce, timestamp, network, hash, action, domain }) {
  return Buffer.concat([u64(nonce), u32(timestamp), u32(network), hash, varString(action), varString(domain)]);
}
// What NeoLine 5.8.x to 5.9.6 signed. It doesn't cover the domain, so it is never accepted; only used for the message.
const oldSignData = ({ nonce, timestamp, network, hash }) =>
  Buffer.concat([u32(network), u64(nonce), u32(timestamp), Buffer.from(hash).reverse()]);

export function newChallenge({ domain, networks, now }) {
  return {
    action: "Authentication", grant_type: "Signature", allowed_algorithms: ["ECDSA-P256"],
    domain, networks, nonce: crypto.randomBytes(8).readBigUInt64LE().toString(), timestamp: now,
  };
}

function p256Key(pubkey) {                        // DER SubjectPublicKeyInfo header for a compressed P-256 point
  const der = Buffer.concat([Buffer.from("3039301306072a8648ce3d020106082a8648ce3d030107032200", "hex"), pubkey]);
  return crypto.createPublicKey({ key: der, format: "der", type: "spki" });
}

export class LoginError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const isU32 = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

// Returns the address that signed, or throws LoginError. `challenge` is the one THIS server issued to THIS browser:
// never build it from fields in `response` or from the request's Host header. The caller refuses used challenges.
export function verifyResponse(challenge, response, now) {
  const no = (code, message) => { throw new LoginError(code, message); };
  const r = response ?? {};
  if (now - challenge.timestamp > MAX_AGE || challenge.timestamp > now + 1) no("expired", "challenge expired");
  if (r.algorithm !== "ECDSA-P256") no("algorithm", "algorithm not allowed");
  // OneGate sends a nonce up to 2^53-1 as a JSON number, larger ones as a string; NeoLine always a string.
  const nonce = Number.isSafeInteger(r.nonce) ? String(r.nonce) : r.nonce;
  if (nonce !== challenge.nonce) no("nonce", "answer to another challenge");
  if (!challenge.networks.includes(r.network)) no("network", "network not offered");
  if (!isU32(r.timestamp) || Math.abs(now - r.timestamp) > MAX_AGE) no("clock", "the wallet's clock is more than 5 minutes off");
  if (typeof r.pubkey !== "string" || !/^0[23][0-9a-f]{64}$/i.test(r.pubkey)) no("pubkey", "bad public key");
  const pubkey = Buffer.from(r.pubkey, "hex");
  let key;
  try { key = p256Key(pubkey); } catch { no("pubkey", "bad public key"); }
  const address = addressOf(pubkey);
  if (address !== r.address) no("address", "public key belongs to another address");
  if (typeof r.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(r.signature)) no("signature", "bad signature");
  const sig = { key, dsaEncoding: "ieee-p1363" }, raw = Buffer.from(r.signature, "base64");
  const fields = { nonce, timestamp: r.timestamp, network: r.network, hash: scriptHash(pubkey), action: challenge.action, domain: challenge.domain };
  if (!crypto.verify("sha256", signData(fields), sig, raw)) {
    if (crypto.verify("sha256", oldSignData(fields), sig, raw)) no("old-wallet", "signed by an old NeoLine (before 5.9.7)");
    no("signature", "bad signature");
  }
  return address;
}
