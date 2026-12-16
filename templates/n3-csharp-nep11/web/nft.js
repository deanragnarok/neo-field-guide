// Read an account's NEP-11 tokens and their properties over N3 JSON-RPC, read-only. Browser and Node (ES module).
//
// Why not just invokefunction tokensOf: it returns an iterator, and most public N3 nodes have RPC sessions off,
// so the iterator can't be paged (G186). listNfts() reads the ids inside the VM with one invokescript that stops
// after `max` items, then calls properties(tokenId) once per token, each call on its own: one bad token (FAULT)
// is reported for that token and doesn't fail the list.
// Explorers are no substitute on TestNet: Dora's NFT tab depends on GhostMarket's TestNet API, which is gone (G196).

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const OP = { PUSHINT8: 0x00, PUSH1: 0x11, PUSH15: 0x1f, PUSHDATA1: 0x0c, SYSCALL: 0x41, INITSLOT: 0x57, STLOC0: 0x70,
  STLOC1: 0x71, LDLOC0: 0x68, LDLOC1: 0x69, NEWARRAY0: 0xc2, SIZE: 0xca, GE: 0xb8, PACK: 0xc0, APPEND: 0xcf,
  JMP: 0x22, JMPIF: 0x24, JMPIFNOT: 0x26, RET: 0x40 };
export const SYSCALLS = {   // first 4 bytes of sha256(name), checked in test/nft-test.mjs
  "System.Contract.Call": [0x62, 0x7d, 0x5b, 0x52],
  "System.Iterator.Next": [0x9c, 0x08, 0xed, 0x9c],
  "System.Iterator.Value": [0xf3, 0x54, 0xbf, 0x1d],
};

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
export const b64 = (b) => btoa(String.fromCharCode(...b));
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** N… address (checksum checked) or 0x script hash → little-endian 20 bytes, as a script pushes it (G12). */
export async function accountBytes(account) {
  const s = account.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return unhex(s.slice(2)).reverse();
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error("Not an N3 address (N…) or 0x script hash.");
    n = n * 58n + BigInt(i);
  }
  const raw = unhex(n.toString(16).padStart(50, "0"));
  const sha = async (b) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
  const check = (await sha(await sha(raw.slice(0, 21)))).slice(0, 4);
  if (raw.length !== 25 || raw[0] !== 0x35 || hex(check) !== hex(raw.slice(21))) throw new Error("Not a valid N3 address (checksum).");
  return raw.slice(1, 21);
}

const pushData = (b) => [OP.PUSHDATA1, b.length, ...b];

/** Script: call contract.tokensOf(owner), copy at most `max` (1–100) items into an Array, return it. */
export function tokensOfScript(contractHash, ownerLE, max = 20) {
  if (!(max >= 1 && max <= 100)) throw new Error("max must be 1..100");
  const contractLE = unhex(contractHash.replace(/^0x/, "")).reverse();
  const s = [OP.INITSLOT, 2, 0,
    ...pushData(ownerLE), OP.PUSH1, OP.PACK, OP.PUSH15,                       // [args], CallFlags.All
    ...pushData(new TextEncoder().encode("tokensOf")), ...pushData(contractLE),
    OP.SYSCALL, ...SYSCALLS["System.Contract.Call"], OP.STLOC0,               // it
    OP.NEWARRAY0, OP.STLOC1];                                                 // out = []
  const loop = s.length;
  s.push(OP.LDLOC1, OP.SIZE, OP.PUSHINT8, max, OP.GE);
  const j1 = s.length; s.push(OP.JMPIF, 0);                                   // out.size >= max → end
  s.push(OP.LDLOC0, OP.SYSCALL, ...SYSCALLS["System.Iterator.Next"]);
  const j2 = s.length; s.push(OP.JMPIFNOT, 0);                                // no more → end
  s.push(OP.LDLOC1, OP.LDLOC0, OP.SYSCALL, ...SYSCALLS["System.Iterator.Value"], OP.APPEND);
  const j3 = s.length; s.push(OP.JMP, (loop - j3) & 0xff);
  const end = s.length; s.push(OP.LDLOC1, OP.RET);
  s[j1 + 1] = end - j1; s[j2 + 1] = end - j2;
  return Uint8Array.from(s);
}

function stackValue(item) {
  if (!item) return null;
  if (item.type === "ByteString" || item.type === "Buffer") {
    const b = unb64(item.value ?? "");
    const t = new TextDecoder("utf-8", { fatal: true });
    try { return t.decode(b); } catch { return "0x" + hex(b); }
  }
  if (item.type === "Integer") return item.value;
  if (item.type === "Boolean") return item.value;
  if (item.type === "Any") return null;
  return JSON.stringify(item.value);
}

/** properties result (a Map) → plain object of strings. */
export function parseProperties(item) {
  const out = {};
  for (const kv of item?.type === "Map" ? item.value : []) out[stackValue(kv.key)] = stackValue(kv.value);
  return out;
}

/** An image URL the page may load: https, or neofs:<container>/<object> through the configured REST gateway.
 *  Anything else (javascript:, data:, http:, ipfs: without a gateway you chose) is not loaded. */
export function mediaUrl(image, neofsGateway) {
  if (typeof image !== "string") return null;
  const m = image.match(/^neofs:(?:\/\/)?([1-9A-HJ-NP-Za-km-z]{32,44})\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  if (m && neofsGateway) return `${neofsGateway.replace(/\/$/, "")}/v1/objects/${m[1]}/by_id/${m[2]}`;
  try { const u = new URL(image); return u.protocol === "https:" ? u.href : null; } catch { return null; }
}

/** rpc(method, params) → result. Returns { items: [{ tokenId (hex), props, image, error }], capped }. */
export async function listNfts(rpc, contractHash, owner, { max = 20, neofsGateway = null } = {}) {
  const script = tokensOfScript(contractHash, await accountBytes(owner), max);
  const r = await rpc("invokescript", [b64(script)]);
  if (r.state !== "HALT") throw new Error(`tokensOf FAULTed: ${r.exception}`);
  const ids = (r.stack?.[0]?.value ?? []).map((x) => unb64(x.value));
  const items = await Promise.all(ids.map(async (id) => {
    const item = { tokenId: hex(id), props: {}, image: null, error: null };
    try {
      const p = await rpc("invokefunction", [contractHash, "properties", [{ type: "ByteArray", value: b64(id) }]]);
      if (p.state !== "HALT") item.error = p.exception ?? "FAULT";
      else { item.props = parseProperties(p.stack?.[0]); item.image = mediaUrl(item.props.image, neofsGateway); }
    } catch (e) { item.error = e.message; }
    return item;
  }));
  return { items, capped: ids.length >= max };
}

/** Fail over between RPC nodes for reads (G181); a fresh JSON-RPC id per call (G70). */
export function rpcClient(urls, fetchImpl = fetch) {
  let current = 0;
  return async (method, params) => {
    let last;
    for (let k = 0; k < urls.length; k++) {
      const i = (current + k) % urls.length;
      let body;
      try {
        const res = await fetchImpl(urls[i], { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: Date.now() + Math.random(), method, params }), signal: AbortSignal.timeout(15000) });
        if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
        body = await res.json();
      } catch (e) { last = e; continue; }
      current = i;
      if (body.error) throw new Error(`${method}: ${body.error.message}`);
      return body.result;
    }
    throw new Error(`no RPC node answered: ${last?.message ?? last}`);
  };
}
