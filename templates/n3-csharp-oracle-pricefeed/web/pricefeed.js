// Pure helpers for the price feed page (no DOM, no wallet): decode state(), explain oracle codes, decide what
// the owner may do. Unit-tested in ../test/pricefeed.test.mjs.
import { formatAmount, normHash } from "./n3.js";

export const RETRY_AFTER_BLOCKS = 5;   // PriceFeed.RetryAfterBlocks
export const BAD_RESULT = 256;         // PriceFeed.BadResult: the answer wasn't a usable number

// OracleResponseCode (neo src/Neo/Network/P2P/Payloads/OracleResponseCode.cs) + the contract's own 256.
export const ORACLE_CODES = {
  0x00: "Success", 0x10: "ProtocolNotSupported", 0x12: "ConsensusUnreachable", 0x14: "NotFound", 0x16: "Timeout",
  0x18: "Forbidden", 0x1a: "ResponseTooLarge", 0x1c: "InsufficientFunds", 0x1f: "ContentTypeNotSupported", 0xff: "Error",
  [BAD_RESULT]: "unusable result (not one positive number)",
};
export const codeText = (code) => `${ORACLE_CODES[Number(code)] ?? "unknown code"} (${Number(code)})`;

/** One stack item → bigint. Storage misses come back as 0 from the contract, but accept Any/ByteString too. */
export function intOf(item) {
  if (!item || item.type === "Any") return 0n;
  if (item.type === "Integer") return BigInt(item.value);
  if (item.type === "Boolean") return item.value ? 1n : 0n;
  if (item.type === "ByteString" || item.type === "Buffer") {
    const b = Uint8Array.from(atob(item.value), (c) => c.charCodeAt(0));
    let n = 0n;
    for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]);
    if (b.length && b[b.length - 1] & 0x80) n -= 1n << BigInt(8 * b.length);
    return n;
  }
  throw new Error(`unexpected stack item ${item.type}`);
}

/** state() → { price, updated, decimals, lastCode, pendingNonce, pendingAt } (bigints, numbers for blocks). */
export function decodeState(item) {
  if (item?.type !== "Array" || item.value.length < 6) throw new Error("state(): expected an array of 6");
  const [price, updated, decimals, lastCode, pendingNonce, pendingAt] = item.value.map(intOf);
  return { price, updated: Number(updated), decimals: Number(decimals), lastCode: Number(lastCode), pendingNonce, pendingAt: Number(pendingAt) };
}

/**
 * What to show and whether a request is allowed, at chain height `height` (= getblockcount = index of the
 * next block). A transaction in block B runs with Ledger.CurrentIndex = B − 1 (the last persisted block), so
 * requestPrice stores pendingAt = B − 1, and a retry needs CurrentIndex ≥ pendingAt + RETRY_AFTER_BLOCKS,
 * i.e. the retry has to land in block pendingAt + RETRY_AFTER_BLOCKS + 1 or later. A tx sent now lands in
 * block `height` at the earliest.
 */
export function feedStatus(s, height) {
  const price = s.updated ? formatAmount(s.price, s.decimals) : null;
  if (s.pendingNonce > 0n) {
    const retryAt = s.pendingAt + RETRY_AFTER_BLOCKS + 1;   // first block a retry can land in
    const canRetry = height >= retryAt;
    return { kind: "pending", price, canRequest: canRetry, retryAt,
      text: canRetry ? `Request #${s.pendingNonce} still unanswered since block ${s.pendingAt}; you can retry.`
                     : `Waiting for the oracle (request #${s.pendingNonce}, block ${s.pendingAt}). A retry can go into block ${retryAt} or later.` };
  }
  if (s.lastCode !== 0) return { kind: "failed", price, canRequest: true, text: `The last request failed: ${codeText(s.lastCode)}.` };
  if (!s.updated) return { kind: "none", price, canRequest: true, text: "No price yet." };
  return { kind: "ok", price, canRequest: true, text: `Updated in block ${s.updated}.` };
}

/** NEP-21 invocation for requestPrice. No abortOnFail: the method returns nothing (void), and the ASSERT the
 *  wallet appends would always FAULT it (G129). Success = HALT + a Requested event in the app log. */
export function requestInvocation(contract) {
  return { hash: normHash(contract), operation: "requestPrice", args: [] };
}

/** CalledByEntry is enough: CheckWitness(owner) runs in the contract the tx calls; the oracle fee
 *  (0.5 GAS + 1 GAS gasForResponse) is added to the system fee the sender pays. */
export const requestSigners = (account) => [{ account: normHash(account), scopes: "CalledByEntry" }];

/** Events of this contract in an app log, as { name, values } with Integer values as bigints. */
export function feedEvents(appLog, contract) {
  const want = normHash(contract);
  const ex = appLog?.executions?.[0] ?? appLog;
  return (ex?.notifications ?? []).filter((n) => normHash(n.contract) === want)
    .map((n) => ({ name: n.eventname, values: (n.state?.value ?? []).map(intOf) }));
}
