// Pure helpers for the NEP-17 dApp page. No dependencies; runs in the browser and in Node ≥ 20
// (uses globalThis.crypto.subtle for the address checksum). Unit-tested in ../test/nep17.test.mjs.

export const NETWORKS = { 860833102: "MainNet", 894710606: "TestNet T5" };
const ADDRESS_VERSION = 0x35; // N3 addresses start with "N"
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

// ---------- hashes and addresses (G12, G101) ----------

/** "0x"-prefixed lowercase display-order hash. Accepts NeoLine's unprefixed getAccounts().hash (G101). */
export function normHash(h) {
  const s = String(h ?? "").trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(s)) throw new Error(`not a 20-byte script hash: ${h}`);
  return "0x" + s;
}

const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
const bytesToHex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function sha256(bytes) {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
}

function b58encode(bytes) {
  let n = BigInt("0x" + (bytesToHex(bytes) || "0"));
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = "1" + out; }
  return out;
}

function b58decode(s) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error(`invalid base58 character '${c}'`);
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const lead = s.match(/^1*/)[0].length;
  return Uint8Array.from([...new Array(lead).fill(0), ...(n === 0n ? [] : hexToBytes(hex))]);
}

/** Display-order "0x…" hash → "N…" address. */
export async function hashToAddress(hash) {
  const le = hexToBytes(normHash(hash).slice(2)).reverse(); // stored order (G12)
  const body = Uint8Array.from([ADDRESS_VERSION, ...le]);
  const check = (await sha256(await sha256(body))).slice(0, 4);
  return b58encode(Uint8Array.from([...body, ...check]));
}

/** "N…" address → display-order "0x…" hash. Throws on a bad checksum or version. */
export async function addressToHash(address) {
  const raw = b58decode(String(address).trim());
  if (raw.length !== 25 || raw[0] !== ADDRESS_VERSION) throw new Error("not an N3 address");
  const body = raw.slice(0, 21);
  const check = (await sha256(await sha256(body))).slice(0, 4);
  if (bytesToHex(check) !== bytesToHex(raw.slice(21))) throw new Error("address checksum mismatch");
  return "0x" + bytesToHex(body.slice(1).reverse());
}

/** Accepts an "N…" address or a "0x…"/unprefixed hash; returns the display-order "0x…" hash. */
export async function toHash(input) {
  const s = String(input ?? "").trim();
  return s.startsWith("N") ? addressToHash(s) : normHash(s);
}

/** Base64 ByteString from an event/stack (stored order) → display-order "0x…" hash (G101). */
export function base64ToHash(b64) {
  const bin = atob(b64);
  if (bin.length !== 20) throw new Error(`expected 20 bytes, got ${bin.length}`);
  return "0x" + bytesToHex(Uint8Array.from(bin, (c) => c.charCodeAt(0)).reverse());
}

// ---------- amounts (G102) ----------

/** "1.5" with 8 decimals → "150000000" (string of raw units). Rejects too many decimals and negatives. */
export function parseAmount(text, decimals) {
  const s = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("amount must be a positive decimal number");
  const [int, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`at most ${decimals} decimal places`);
  return (BigInt(int) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0")).toString();
}

/** Raw units (string/number/bigint) → decimal string, trailing zeros trimmed. Never goes through Number. */
export function formatAmount(raw, decimals) {
  const n = BigInt(raw);
  const neg = n < 0n; const a = neg ? -n : n;
  const base = 10n ** BigInt(decimals);
  const frac = decimals ? (a % base).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return (neg ? "-" : "") + (a / base).toString() + (frac ? "." + frac : "");
}

// ---------- stack items ----------

/** Decode one RPC stack item to a JS value: Integer → bigint, ByteString → string (utf8), Boolean → bool. */
export function stackValue(item, as = "auto") {
  if (!item) return undefined;
  switch (item.type) {
    case "Integer": return BigInt(item.value);
    case "Boolean": return item.value === true || item.value === "true";
    case "Any": return null;
    case "ByteString": case "Buffer": {
      if (as === "base64") return item.value;
      const bin = atob(item.value);
      if (as === "hash") return base64ToHash(item.value);
      if (as === "int") return bin.length ? leBytesToBigInt(Uint8Array.from(bin, (c) => c.charCodeAt(0))) : 0n;
      return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    }
    default: return item.value;
  }
}

function leBytesToBigInt(b) { // NeoVM integers are little-endian two's complement
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]);
  if (b.length && b[b.length - 1] & 0x80) n -= 1n << BigInt(8 * b.length);
  return n;
}

// ---------- invocations ----------

/** NEP-21 invocation for a NEP-17 transfer. abortOnFail turns a `false` result into a FAULT (G30). */
export function transferInvocation(contract, fromHash, toHash, rawAmount, data = null) {
  return {
    hash: normHash(contract),
    operation: "transfer",
    args: [
      { type: "Hash160", value: normHash(fromHash) },
      { type: "Hash160", value: normHash(toHash) },
      { type: "Integer", value: String(rawAmount) },    // big values as strings
      data === null ? { type: "Any", value: null } : { type: "String", value: String(data) },
    ],
    abortOnFail: true,
  };
}

/** Narrowest useful signer for a direct transfer: CalledByEntry, never Global. */
export function transferSigners(fromHash) {
  return [{ account: normHash(fromHash), scopes: "CalledByEntry" }];
}

/** User said no: NEP-21 code 10006, legacy NeoLine type CANCELED (G39), or a WalletConnect rejection. */
export function isCancel(e) {
  return e?.code === 10006 || e?.type === "CANCELED" || isWcCancel(e);
}

export function errorText(e) {
  if (isCancel(e)) return "Cancelled in the wallet.";
  const parts = [e?.message ?? String(e)];
  if (e?.code !== undefined) parts.push(`code ${e.code}`);
  if (e?.type) parts.push(e.type);
  if (e?.data?.exception && !parts[0].includes(e.data.exception)) parts.push(e.data.exception);
  return parts.join(" · ");
}

// ---------- application logs ----------

/** Pull the first execution out of an application log, whatever its casing. */
export function execution(appLog) {
  const ex = appLog?.executions?.[0] ?? appLog;
  return {
    vmstate: ex?.vmstate ?? ex?.vmState ?? ex?.state,
    exception: ex?.exception ?? null,
    gasconsumed: ex?.gasconsumed ?? ex?.gasConsumed,
    stack: ex?.stack ?? [],
    notifications: ex?.notifications ?? [],
  };
}

/** Transfer events of one contract from an application log, as { from, to, amount } with "0x…" hashes (null = mint/burn). */
export function transferEvents(appLog, contract) {
  const want = normHash(contract);
  return execution(appLog).notifications
    .filter((n) => n.eventname === "Transfer" && normHash(n.contract) === want)
    .map((n) => {
      const [from, to, amount] = n.state?.value ?? [];
      return {
        from: from?.type === "Any" ? null : base64ToHash(from.value),
        to: to?.type === "Any" ? null : base64ToHash(to.value),
        amount: BigInt(amount.value),
      };
    });
}

/** Did the transfer we asked for happen? HALT + a matching Transfer event (G30: VM state alone isn't enough). */
export function checkTransfer(appLog, contract, fromHash, toHash, rawAmount) {
  const ex = execution(appLog);
  if (ex.vmstate !== "HALT") return { ok: false, reason: `VM state ${ex.vmstate}${ex.exception ? ": " + ex.exception : ""}` };
  const hit = transferEvents(appLog, contract).find((t) =>
    t.from === normHash(fromHash) && t.to === normHash(toHash) && t.amount === BigInt(rawAmount));
  return hit ? { ok: true } : { ok: false, reason: "HALT but no matching Transfer event" };
}

// ---------- an earlier send whose outcome isn't known (G181, G177) ----------
// After a send whose answer was lost, the page must not invite a second payment. What the page keeps in browser
// storage is only a hint: on a shared origin (a NeoFS gateway, G177) any other site can delete or forge it. So before
// every send the page asks the chain: the hinted transactions on every node, the mempool for anything the account
// still has waiting, and the account's recent sent transfers on every node, merged (some nodes leave transfers out,
// G111). rpcAt(url, method, params) is the caller's single-node call; it throws { rpc: true } for a JSON-RPC error
// (the node answered) and anything else when the node didn't answer.

// Hardfork heights per network (neo-cli v3.11.3 configs). Add the next fork here when it gets a height.
export const FORKS = { 860833102: ["Huyao", 15990000], 894710606: ["Huyao", 21560000] };

// Blocks the state validators' latest signed root may trail the node's own (public nodes: 1-3).
export const MAX_UNCONFIRMED = 20;

/** Wraps rpcAt so a node whose results can't be trusted past a hardfork counts as "didn't answer": one that wasn't
 *  upgraded keeps following with the right block hashes but can report FAULT for a transaction that succeeded, and
 *  wrong balances (G207); one on a build that computes differently goes wrong at some later block (G209). So past the
 *  fork the node must list it, and the state validators must have confirmed its state up to about now: a node stores
 *  their signed root only when it equals its own (getstateheight). Asked once a minute per node at most, so a node that
 *  goes wrong is dropped within about two minutes, not at once. Networks not in FORKS (private chains) always pass. */
export function guardForks(rpcAt, { ttlMs = 60000, now = Date.now } = {}) {
  const seen = new Map();
  const problem = async (url) => {
    let v;
    try { v = await rpcAt(url, "getversion", []); } catch (e) { if (e?.rpc) return null; throw e; }   // no getversion: can't tell
    const [name, at] = FORKS[v?.protocol?.network] ?? [];
    if (!name || (await rpcAt(url, "getblockcount", [])) <= at) return null;
    if (!(v.protocol.hardforks ?? []).some((h) => h.name.replace(/^HF_/, "") === name)) return `node not upgraded for ${name} (${v.useragent})`;
    let s;
    try { s = await rpcAt(url, "getstateheight", []); }
    catch (e) { if (e?.rpc) return `node can't show that its state is confirmed (${v.useragent}, no getstateheight)`; throw e; }
    const ok = s?.validatedrootindex, own = s?.localrootindex;
    return Number.isInteger(ok) && Number.isInteger(own) && own - ok <= MAX_UNCONFIRMED ? null
      : `node's state not confirmed by the state validators after block ${ok ?? "?"} (${v.useragent}, own state at ${own ?? "?"})`;
  };
  return async (url, method, params) => {
    let c = seen.get(url);
    if (!c || now() - c.at >= ttlMs) {
      c = { at: now(), why: problem(url) }; seen.set(url, c);
      c.why.catch(() => { if (seen.get(url) === c) seen.delete(url); });      // down: ask again next time
    }
    const why = await c.why;
    if (why) throw new Error(why);
    return rpcAt(url, method, params);
  };
}

/** One call on every node (no failover: all are asked). → [{ url, result } | { url, error, answered }] */
export async function rpcAll(urls, method, params, rpcAt) {
  return Promise.all(urls.map((url) => rpcAt(url, method, params).then(
    (result) => ({ url, result }), (error) => ({ url, error, answered: !!error?.rpc }))));
}

/** Where is this transaction? "halt"/"fault" (with its log), "inblock" (a node has it in a block but no log),
 *  "pending" (in a mempool), "absent" (every node that answered doesn't know it) or "noanswer" (no node answered). */
export async function txStatus(urls, txid, rpcAt) {
  const logs = await rpcAll(urls, "getapplicationlog", [txid], rpcAt);
  const log = logs.find((r) => r.result)?.result;
  if (log) return { state: execution(log).vmstate === "HALT" ? "halt" : "fault", log };
  const raws = await rpcAll(urls, "getrawtransaction", [txid, true], rpcAt);
  const raw = (raws.find((r) => r.result?.blockhash) ?? raws.find((r) => r.result))?.result;
  if (raw) return { state: raw.blockhash ? "inblock" : "pending", validuntilblock: raw.validuntilblock };
  return { state: [...logs, ...raws].some((r) => r.answered) ? "absent" : "noanswer" };
}

/** Blocks a transaction sent from the page stays valid: about 2 minutes at 3 s a block. Long enough to read the
 *  wallet's window, short enough that a send that never lands is soon settled (G216). NEP-21 only: WalletConnect has no
 *  such option, and a wallet may ignore it, so never unlock by this number, only by the transaction's own. */
export const VALID_BLOCKS = 40;

/** Can this transaction never be mined any more? Only when its last valid block `vub` exists and the transaction is in
 *  none. Each node is asked for its height first and then for the transaction, and its "unknown transaction" (-103)
 *  counts only if it already has block `vub`: a node that is behind, down or answers anything else proves nothing.
 *  Takes two such nodes (one if the page has only one), and none that knows the transaction (G195, G216). */
export async function goneForGood(urls, txid, vub, rpcAt) {
  if (!txid || !Number.isInteger(vub)) return false;
  const answers = await Promise.all(urls.map(async (url) => {
    try {
      const count = await rpcAt(url, "getblockcount", []);      // = index of the next block
      try { await rpcAt(url, "getrawtransaction", [txid, true]); return "seen"; }
      catch (e) { return e?.rpc && e.code === -103 && count > vub ? "past" : "can't tell"; }
    } catch { return "can't tell"; }
  }));
  return !answers.includes("seen") && answers.filter((a) => a === "past").length >= Math.min(2, urls.length);
}

/** Transactions from this account still in a mempool of any node → { txids, complete }. At most `cap` are looked at;
 *  complete = two nodes answered (one if there is only one) and nothing was left out. When blocks are full the pool is longer than that, and the
 *  account's own transaction may be among the rest. */
export async function pendingFrom(urls, address, rpcAt, cap = 50) {
  const pools = (await rpcAll(urls, "getrawmempool", [], rpcAt)).filter((p) => Array.isArray(p.result));
  const hashes = [...new Set(pools.flatMap((p) => p.result))];
  const txids = [];
  for (const h of hashes.slice(0, cap)) {
    const t = (await rpcAll(urls, "getrawtransaction", [h, true], rpcAt)).find((r) => r.result)?.result;
    if (t && !t.blockhash && t.sender === address) txids.push(h);
  }
  return { txids, complete: pools.length >= Math.min(2, urls.length) && hashes.length <= cap };
}

/** Sent transfers of this token to this address for this amount since sinceMs, from getnep17transfers on every
 *  node, merged. answered = how many nodes gave a history at all (0 = the page can't tell). */
export async function recentSends(urls, address, contract, toAddress, rawAmount, sinceMs, rpcAt, nowMs = Date.now()) {
  const res = await rpcAll(urls, "getnep17transfers", [address, sinceMs, nowMs], rpcAt);
  const want = normHash(contract), seen = new Map();
  let answered = 0;
  for (const r of res) {
    if (!r.result) continue;
    answered++;
    for (const t of r.result.sent ?? []) {
      if (normHash(t.assethash) !== want || t.transferaddress !== toAddress || String(t.amount) !== String(rawAmount)) continue;
      if (t.timestamp < sinceMs) continue;
      seen.set(t.txhash, { txid: t.txhash, time: new Date(t.timestamp), block: t.blockindex });
    }
  }
  return { sends: [...seen.values()].sort((a, b) => b.time - a.time), answered };
}

/** Is a stored hint about this very send? */
export const sameSend = (h, to, rawAmount) => !!h && normHash(h.to ?? "0x") === normHash(to) && String(h.amount) === String(rawAmount);

/** The last block a hinted send can be in: the transaction's own validuntilblock if a node showed it (h.vub), else the
 *  network's maximum counted from the send, because the wallet may have ignored the lifetime the page asked for.
 *  null = can't be counted (no node). */
export function hintLimit(h, height, maxIncrement) {
  if (!Number.isInteger(height) || !maxIncrement) return null;
  if (Number.isInteger(h.vub) && h.vub <= height + maxIncrement) return h.vub;
  return Number.isInteger(h.height) ? Math.min(h.height, height) + maxIncrement : null;
}

/** Could a hinted send still land, by height alone (by time, 24 h, without one)? `height` = getblockcount. Past it, a
 *  hint with a txid is settled only by goneForGood: it may have been mined in its last valid block. Hints are
 *  untrusted: a forged one does no more harm than a deleted one, and the chain is asked either way. */
export function hintLive(h, to, rawAmount, height, maxIncrement, nowMs = Date.now()) {
  if (!sameSend(h, to, rawAmount)) return false;
  const limit = hintLimit(h, height, maxIncrement);
  return limit !== null ? height <= limit : nowMs - Number(h.time ?? nowMs) < 24 * 3600 * 1000;
}

/** Decide before a send. Inputs come from the functions above; `hints` are those not settled yet, each with its
 *  txStatus (`st`) when it has a txid, and `known` = the matching transfers already on chain before that send;
 *  poolsRead = pendingFrom's `complete`.
 *  → { kind: "pending" | "unknown" | "traceless" | "sent" | "unchecked" | "busy" | "clear", … }, in this order: an earlier
 *  send that is still open wins over "sent", because the one found may be an older, identical payment.
 *  pending/unknown: don't send (no way round it but time). The others need a second press, except clear. traceless: the
 *  wallet gave no txid and after NO_TXID_GRACE_MS no node shows a trace of it, which isn't proof: the user looks in the
 *  wallet's own list. sent: it went through: show it (poolsRead false: a newer one may still be waiting, say so). unchecked: no node gave a history. busy: the waiting transactions
 *  couldn't all be looked at (full blocks, nodes down), so an earlier send may be among them. */
export const NO_TXID_GRACE_MS = 5 * 60 * 1000;
export function priorSendVerdict({ hints = [], pending = [], poolsRead = false, sends = [], answered = 0, contract, from, to, rawAmount, nowMs = Date.now() }) {
  if (pending.length) return { kind: "pending", txids: pending };
  const settled = [], open = [], traceless = [];
  for (const h of hints) {
    const st = h.st?.state;
    if (h.txid) {
      // Only its own transaction settles it, never another transfer that looks the same.
      const inHistory = sends.find((s) => s.txid === h.txid);
      if (inHistory || (st === "halt" && checkTransfer(h.st.log, contract, from, to, rawAmount).ok)) settled.push(inHistory ?? { txid: h.txid, time: null });
      else if (st !== "halt" && st !== "fault") open.push(h);      // pending, in a block without log, absent
      continue;                                                    // halt/fault: another tx (forged hint) or failed
    }
    // Not there before, and not older than the send: `known` can lack an old transfer when a node with the full history was down.
    const mine = sends.find((s) => !(Array.isArray(h.known) && h.known.includes(s.txid)) && Number(s.time) >= Number(h.time ?? 0) - 60000);
    if (mine) settled.push(mine);
    else if (answered && poolsRead && nowMs - Number(h.time ?? 0) > NO_TXID_GRACE_MS) traceless.push(h);
    else open.push(h);
  }
  if (open.length) return { kind: "unknown", hint: open[0] };
  if (traceless.length) return { kind: "traceless", hint: traceless[0] };
  const sent = settled[0] ?? sends[0];
  if (sent) return { kind: "sent", txid: sent.txid, time: sent.time, poolsRead };
  if (!answered) return { kind: "unchecked" };
  return { kind: poolsRead ? "clear" : "busy" };
}

// ---------- transfer history (getnep17transfers, G111) ----------

export const GAS_HASH = "0xd2a4cff31913016155e38e474a2c06d08be276cf";

/**
 * getnep17transfers result → entries { asset, from, to, amount, txid, block, notify, time, blockLevel: null }
 * for one account. Node differences (G111): NeoGo also lists block-level GAS movements (fees burned in
 * OnPersist, block rewards) with the BLOCK hash in `txhash` and no `transferaddress`; C# TokensTracker
 * doesn't. Self-transfers come back in both `sent` and `received` (or, for 0 amounts on NeoGo, twice in
 * `sent`), so entries are de-duplicated (dedupeTransfers).
 * `toHashFn` converts an N-address to a "0x…" hash (async). `blockLevel` is filled in later by the caller.
 */
export async function historyEntries(result, account, toHashFn) {
  const me = normHash(account);
  const out = [];
  for (const [dir, list] of [["out", result?.sent], ["in", result?.received]]) {
    for (const t of list ?? []) {
      const other = t.transferaddress ? await toHashFn(t.transferaddress) : null;
      out.push({
        asset: normHash(t.assethash),
        from: dir === "in" ? other : me,
        to: dir === "in" ? me : other,
        amount: BigInt(t.amount),
        txid: t.txhash,
        block: t.blockindex,
        notify: t.transfernotifyindex ?? null,
        time: new Date(t.timestamp),
        blockLevel: null,
      });
    }
  }
  return dedupeTransfers(out);
}

/**
 * Same transfer seen twice (sent + received for a self-transfer, NeoGo's double 0-amount entry, or the
 * session list + history): keep the first. Key = tx hash, from, to, amount; notify indexes aren't used
 * because session entries (from an app log) don't have the node's numbering. Cost: two identical
 * Transfer events in one transaction show as one row.
 */
export function dedupeTransfers(list) {
  const seen = new Set();
  return list.filter((e) => {
    const key = [e.txid, e.from ?? "-", e.to ?? "-", String(e.amount)].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * What a history row is, for labelling: "self", "transfer", "mint", "burn", "fee" (GAS burned for a
 * transaction's fees, block-level), "reward" (GAS minted to the account at block level: block reward or
 * fee share), "block" (other block-level movement).
 */
export function transferKind(e, account) {
  const me = normHash(account);
  if (e.blockLevel) {
    if (normHash(e.asset ?? GAS_HASH) === GAS_HASH && e.from === me && e.to === null) return "fee";
    if (normHash(e.asset ?? GAS_HASH) === GAS_HASH && e.from === null && e.to === me) return "reward";
    return "block";
  }
  if (e.from === null) return "mint";
  if (e.to === null) return "burn";
  if (e.from === me && e.to === me) return "self";
  return "transfer";
}

/**
 * The transaction a block-level GAS fee burn belongs to: GAS.OnPersist burns systemFee + networkFee of
 * each transaction from its sender, one Transfer per transaction. `block` is a verbose getblock result;
 * `taken` is a Set of tx hashes already matched (two equal fees from the same sender in one block).
 */
export function feeTransaction(block, senderAddress, amount, taken = new Set()) {
  const tx = (block?.tx ?? []).find((t) => t.sender === senderAddress && !taken.has(t.hash)
    && BigInt(t.sysfee) + BigInt(t.netfee) === BigInt(amount));
  if (tx) taken.add(tx.hash);
  return tx?.hash ?? null;
}

/** "2026-12-03 08:53:46 UTC+01:00" in the viewer's time zone (offsetMinutes = -Date#getTimezoneOffset()). */
export function formatTime(date, offsetMinutes = -date.getTimezoneOffset()) {
  const local = new Date(date.getTime() + offsetMinutes * 60000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const off = offsetMinutes === 0 ? "UTC" : `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  return `${local.toISOString().replace("T", " ").slice(0, 19)} ${off}`;
}

// ---------- WalletConnect (pure parts; the session code is in walletconnect.js) ----------

/** WalletConnect chain id for a network magic. Anything but MainNet/TestNet T5 is "neo3:private". */
export function wcChainFor(magic) {
  return { 860833102: "neo3:mainnet", 894710606: "neo3:testnet" }[Number(magic)] ?? "neo3:private";
}

/** Methods this page asks for at connect time. Wallets refuse methods that weren't asked for. */
export const WC_METHODS = ["invokeFunction", "getNetworkVersion"];

/** "neo3:testnet:N…" (a session account) → { chain: "neo3:testnet", address: "N…" }. */
export function parseWcAccount(s) {
  const m = /^(neo3:[a-z]+):(N[1-9A-HJ-NP-Za-km-z]{33})$/.exec(String(s ?? ""));
  if (!m) throw new Error(`not a neo3 WalletConnect account: ${s}`);
  return { chain: m[1], address: m[2] };
}

/**
 * NEP-21 invoke arguments → the WalletConnect SDK's ContractInvocationMulti (neon-dappkit shape):
 * `hash` → `scriptHash`; signer `account` as a script hash without 0x (G40: not an address);
 * "WitnessRules" → "Rules" (G40). Fee fields are datoshi (1 GAS = 100 000 000), never GAS (G38);
 * pass e.g. { extraNetworkFee: 100000 } for +0.001 GAS. Left out, the wallet calculates the fees.
 */
export function wcInvocationMulti(invocations, signers, fees = {}) {
  const out = {
    invocations: invocations.map((i) => ({
      scriptHash: normHash(i.hash), operation: i.operation, args: i.args ?? [], abortOnFail: !!i.abortOnFail,
    })),
    signers: signers.map((s) => {
      const r = { account: normHash(s.account).slice(2), scopes: String(s.scopes).replace(/\bWitnessRules\b/g, "Rules") };
      if (s.allowedContracts) r.allowedContracts = s.allowedContracts.map(normHash);
      if (s.allowedGroups) r.allowedGroups = s.allowedGroups;
      if (s.rules) r.rules = s.rules;
      return r;
    }),
  };
  for (const k of ["systemFeeOverride", "extraSystemFee", "networkFeeOverride", "extraNetworkFee"]) {
    if (fees[k] === undefined) continue;
    if (!/^\d+$/.test(String(fees[k]))) throw new Error(`${k} must be a whole number of datoshi (1 GAS = 100000000)`);
    out[k] = Number(fees[k]);
  }
  return out;
}

/**
 * The user said no in a WalletConnect wallet: CoZ's wallet SDK (Neon) answers { code: 1, message:
 * "rejected by the user" } (seen 2026-12-07); WalletConnect's standard USER_REJECTED is 5000.
 */
export function isWcCancel(e) {
  return e?.code === 1 || e?.code === 5000 || /rejected by the user/i.test(e?.message ?? "");
}

// ---------- NNS (Neo Name Service) ----------
// NameService (neo-project/non-native-contracts) has the SAME hash on MainNet and TestNet (checked on chain 2026-12-07).
// It has no "address" record: wallets put the N3 address in a TXT record (type 16), so a name → address lookup is
// resolve(name, 16) and the result must be checked to be an address. resolve() follows a CNAME up to 2 hops.
export const NNS_HASH = "0x50ac1c37690cc2cfc594472833cf57505d5f46de";
export const NNS_TXT = 16;
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const NAME_RE = new RegExp(`^(?:${LABEL}\\.){1,7}[a-z](?:[a-z0-9-]{0,14}[a-z0-9])?$`);

/** The NNS contract for a network: config.nns, else the public one on MainNet/TestNet, else null. */
export function nnsFor(cfg) {
  if (cfg?.nns) return normHash(cfg.nns);
  return [860833102, 894710606].includes(Number(cfg?.network)) ? NNS_HASH : null;
}

/** "Alice.Neo." → "alice.neo"; null when the input isn't a name (no dot: an address or hash). Throws on a bad name.
 *  The contract only accepts lower case (upper case FAULTs "The format of the name is incorrect."). */
export function nnsName(input) {
  const s = String(input ?? "").trim();
  if (!s.includes(".")) return null;
  const n = s.toLowerCase().replace(/\.$/, "");
  if (n.length < 3 || n.length > 255 || !NAME_RE.test(n)) throw new Error(`"${s}" isn't a valid NNS name (like alice.neo)`);
  return n;
}

/** Before sending to an NNS name (G145): the address must be exactly the one shown to the user under the To field.
 *  `shown` = { name, address } from the last preview (or null), `rcpt` = { name, address } resolved just now.
 *  Returns null when it may go ahead, else the message to show; the page then shows the new address and the user
 *  presses Send again. Before 2026-12-08 the page only compared when a preview existed, so a name sent before its
 *  preview finished (or with no preview at all) went to whatever it resolved to, unseen (found by a security review). */
export function nameSendCheck(shown, rcpt) {
  if (!rcpt?.name) return null;
  if (!shown || shown.name !== rcpt.name)
    return `${rcpt.name} is ${rcpt.address} (its NNS address record). Check that this is who you mean, then press Send again.`;
  if (shown.address !== rcpt.address)
    return `The address for ${rcpt.name} changed since it was shown: it was ${shown.address}, now ${rcpt.address}. Check it, then press Send again.`;
  return null;
}

/** Test-invocation (NEP-21 call / RPC invokefunction) for resolve(name, TXT). */
export const nnsResolveInvocation = (nns, name) =>
  ({ hash: normHash(nns), operation: "resolve", args: [{ type: "String", value: name }, { type: "Integer", value: String(NNS_TXT) }] });

/** resolve() result → { hash, address }, or a readable error. An unregistered name FAULTs (null deserialised:
 *  "invalid conversion: Null/ByteString" on NeoGo nodes), an expired one FAULTs "…expired…", a name without a TXT
 *  record HALTs with null. */
export async function nnsAddressFrom(result, name) {
  if (result?.state !== "HALT") {
    const ex = String(result?.exception ?? "");
    if (/expired/i.test(ex)) throw new Error(`${name} has expired`);
    if (/format/i.test(ex)) throw new Error(`"${name}" isn't a valid NNS name`);
    throw new Error(`${name} isn't registered`);
  }
  const item = result.stack?.[0];
  if (!item || item.type === "Any") throw new Error(`${name} has no address (TXT) record`);
  const txt = String(stackValue(item)).trim();
  try { return { hash: await addressToHash(txt), address: txt }; }
  catch { throw new Error(`${name}'s TXT record isn't an N3 address ("${txt.slice(0, 60)}")`); }
}

// ---------- paying contracts (SKILL.md rule, G141 addendum) ----------
// A NEP-17 transfer to a plain account always HALTs, so HALT doesn't prove a contract was paid. Before sending,
// ask the chain (getcontractstate) whether the recipient is a contract; refuse an account whose byte-reversed hash
// is a contract (the 2026-12-07 mistake: 0.9 GAS sent to the reversed NeoFS address). After sending, look for the
// contract's own event (NeoFS: Deposit, an auction: Bid).

/** "0x3c3f…5891" → "0x9158…3f3c" (the same 20 bytes in the other order). */
export const reverseHash = (h) => "0x" + normHash(h).slice(2).match(/../g).reverse().join("");

/** getcontractstate results for the hash and its reverse (null = "Unknown contract") → what the recipient is. */
export function recipientKind(hash, state, reversedState) {
  if (state) return { kind: "contract", name: state.manifest?.name ?? "?", hash: normHash(state.hash) };
  if (reversedState) return { kind: "reversed", name: reversedState.manifest?.name ?? "?", hash: normHash(reversedState.hash) };
  return { kind: "account", hash: normHash(hash) };
}

/** Event names a contract emitted in a tx's app log (its own notifications only). */
export function contractEvents(appLog, hash) {
  const h = normHash(hash);
  return (execution(appLog).notifications ?? []).filter((n) => normHash(n.contract) === h).map((n) => n.eventname);
}

// ---------- fee preview before the wallet opens (G182) ----------
// calculatenetworkfee needs the transaction with the sender's verification script, and a NEP-21 wallet gives the page
// only the account's hash. For a standard single-signature account the network fee doesn't depend on which key it is
// (FeePerByte × size + the cost of one CheckSig), so the page asks the node to price the same script with a stand-in
// signer whose verification script is known. Exact for a single-signature account (checked 2026-12-09 on NeoGo and C#
// nodes, TestNet and MainNet); a multi-signature or contract account pays more, and the wallet shows the real amount.

/** PUSHDATA1 <the secp256r1 generator point> SYSCALL System.Crypto.CheckSig. Nobody can sign for it; it is only priced. */
export const FEE_PROBE_VERIFICATION = "DCEDaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZBVuezJw==";
export const FEE_PROBE_ACCOUNT = "0x7efe7ee0d3e349e085388c351955e5172605de66";   // its script hash (display order)

const b64ToBytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
const bytesToB64 = (u) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(""));
const varint = (n) => (n < 0xfd ? [n] : [0xfd, n & 0xff, n >> 8]);   // scripts < 64 KiB

/** The script a NEP-21 wallet sends: each call's script (the node's invokefunction `script`) in order, plus ASSERT
 *  (0x39) after a call with abortOnFail. Returns base64. */
export function walletScript(callScriptsB64, invocations) {
  const out = [];
  callScriptsB64.forEach((s, i) => { out.push(...b64ToBytes(s)); if (invocations[i]?.abortOnFail) out.push(0x39); });
  return bytesToB64(Uint8Array.from(out));
}

/** Unsigned tx (version 0, zero fees, one CalledByEntry signer = the stand-in, no attributes) with the stand-in's
 *  witness (empty invocation, FEE_PROBE_VERIFICATION), base64, for calculatenetworkfee. Same size as the wallet's
 *  transaction for one CalledByEntry signer, minus the 66-byte signature, which the node adds when it prices it. */
export function feeProbeTx(scriptB64) {
  const script = b64ToBytes(scriptB64), verif = b64ToBytes(FEE_PROBE_VERIFICATION);
  const signer = [...hexToBytes(FEE_PROBE_ACCOUNT.slice(2))].reverse();
  return bytesToB64(Uint8Array.from([
    0, 1, 0, 0, 0,                          // version, nonce
    ...new Array(16).fill(0), 0, 0, 0, 0,  // system fee, network fee, validUntilBlock
    1, ...signer, 0x01, 0,                  // 1 signer, CalledByEntry; 0 attributes
    ...varint(script.length), ...script,
    1, 0, ...varint(verif.length), ...verif,
  ]));
}

/** Test run (invokescript with the real signer) + networkfee from the probe → what to show before signing.
 *  Amounts in datoshi (BigInt). */
export function feeSummary(testRun, networkFee) {
  const system = BigInt(testRun.gasconsumed ?? 0), network = BigInt(networkFee);
  const total = system + network;
  const gas = (v) => formatAmount(v, 8);
  if (testRun.state !== "HALT") {
    return { ok: false, system, network, total,
      text: `The test run fails (${testRun.exception ?? testRun.state}): the transaction would FAULT and still cost its fees. Not sending.` };
  }
  return { ok: true, system, network, total,
    text: `Fee about ${gas(total)} GAS (system ${gas(system)} + network ${gas(network)}). Your wallet shows the exact amount before you sign.` };
}
