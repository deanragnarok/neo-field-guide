// Shared N3 helpers, copied from templates/n3-dapp-nep17/web/nep17.js (2026-12-07): hashes/addresses (G12, G101),
// amounts (G102), stack items, NEP-21 error handling (G39), application logs. No dependencies.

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
