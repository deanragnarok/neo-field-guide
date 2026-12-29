// The claim itself: the text to sign, the call, and what the contract says. No DOM and no network, so
// `node --test` loads it. viem (keccak, public key recovery) is passed in.
import { hashToAddress, normHash } from "./n3.js";

const hexBytes = (h) => Uint8Array.from((h.replace(/^0x/, "").match(/../g) ?? []).map((b) => parseInt(b, 16)));
const b64 = (h) => btoa(String.fromCharCode(...hexBytes(h)));

export function evmHex(a) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(a ?? "")) throw new Error("not a 0x… address of 40 hex digits");
  return a.toLowerCase();
}

/** All decimals, like the contract writes it: 1050000000 with 8 → "10.50000000". */
export function fullAmount(raw, decimals) {
  const s = BigInt(raw).toString();
  if (!decimals) return s;
  const p = s.padStart(decimals + 1, "0");
  return `${p.slice(0, -decimals)}.${p.slice(-decimals)}`;
}

/** The text the contract checks (AllowClaim.ClaimMessage), built here from what the page knows itself: the contract
 *  and network from its own config, the site from the address bar, the recipient the user typed. The page signs this one, and only if the
 *  contract returns the same: an RPC node must not be able to choose what the user signs. */
export async function claimText({ amount, decimals, symbol, site, recipient, token, contract, network, evm, validUntil }) {
  return `Claim ${fullAmount(amount, decimals)} ${symbol} on Neo N3\nOnly sign this on ${site} and only if the address after "To:" is yours.\n\n`
    + `To: ${await hashToAddress(recipient)}\n`
    + `Token: ${await hashToAddress(token)}\n`
    + `Claim contract: ${await hashToAddress(contract)}\n`
    + `Neo N3 network: ${network}\n`
    + `For: ${evmHex(evm)}\n`
    + `Valid until (ms since 1970, UTC): ${validUntil}`;
}

/** personal_sign result → { publicKey: "0x" + 128 hex, signature }, or an error a person can act on. */
export async function checkSignature({ text, signature, evm }, { recoverPublicKey, hashMessage, publicKeyToAddress }) {
  const no = () => new Error("This wallet's signature can't be checked on N3: it isn't a plain signature of the connected account. "
    + "Smart contract wallets (a Safe, for example) can't claim; use an account with its own key.");
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature ?? "")) throw no();
  let full;
  try { full = await recoverPublicKey({ hash: hashMessage(text), signature }); } catch { throw no(); }   // 0x04 ‖ X ‖ Y
  if (publicKeyToAddress(full).toLowerCase() !== evmHex(evm)) throw no();
  return { publicKey: "0x" + full.slice(4), signature: signature.toLowerCase() };
}

/** Contract arguments in RPC form. Byte arrays are base64 there; the Ethereum address is one too, in the order
 *  Ethereum writes it. As a Hash160 it would arrive reversed (G12). */
export const textArgs = ({ evm, recipient, validUntil }) => [
  { type: "ByteArray", value: b64(evmHex(evm)) },
  { type: "Hash160", value: normHash(recipient) },
  { type: "Integer", value: String(validUntil) },
];
export const claimInvocation = (contract, c) => ({
  hash: normHash(contract), operation: "claim",
  args: [...textArgs(c), { type: "ByteArray", value: b64(c.publicKey) }, { type: "ByteArray", value: b64(c.signature) }],
});
/** The sender only pays the fee: scope None gives no contract any right to act for them. */
export const claimSigners = (account) => [{ account: normHash(account), scopes: "None" }];

const REASONS = [
  [/already claimed/, "This address has already claimed."],
  [/not on the list/, "This address isn't on the list."],
  [/signature expired/, "The signature has expired. Sign again."],
  [/wrong signature/, "The contract doesn't accept this signature. The amount may have changed since you signed; sign again."],
  [/not enough tokens/, "The claim contract has run out of tokens. Your claim stays open; ask the project to top it up."],
];
export function reason(exception) {
  return REASONS.find(([re]) => re.test(exception ?? ""))?.[1] ?? `The contract refused: ${exception ?? "no reason given"}`;
}
