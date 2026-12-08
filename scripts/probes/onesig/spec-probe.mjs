// Checks the onesig derivation (SPEC.md v1 §3–§4, CityOfZion/onesig v0.2.0) with viem alone, to confirm the
// properties a Neo X app has to plan for. It re-implements the ~10 lines of the spec; it does NOT run onesig.
// Throwaway keys are generated in memory and never printed. Optional: a read-only fee check against an RPC.
//   node spec-probe.mjs [rpcUrl]
import { keccak256, toHex, hexToBytes, bytesToHex, verifyMessage, createPublicClient, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1";
import { hashMessage } from "viem";

let failed = 0;
const check = (ok, m) => { console.log(`  ${ok ? "✅" : "❌"} ${m}`); if (!ok) failed = 1; };

// SPEC §3: the message. Default consent line, U+00B7 separator, owner lower-cased, " #i" only when i > 0.
function buildMessage({ app, owner, version = "1", index = 0 }) {
  const head = `${app} session wallet v${version} · ${owner.toLowerCase()}${index > 0 ? ` #${index}` : ""}`;
  return `${head}\n\nThis signature creates a self-custodied session wallet for ${app} — free, no transaction. Only ever sign this on ${app}; the signature controls the wallet.`;
}
// SPEC §4: key = keccak256(signature bytes), re-hashed until it is a valid secp256k1 key.
function derive(sig) {
  let pk = keccak256(sig);
  for (let i = 0; i < 8; i++) { try { return privateKeyToAccount(pk).address; } catch { pk = keccak256(pk); } }
  throw new Error("no key");
}

const owner = privateKeyToAccount(generatePrivateKey());   // stands in for a MetaMask account (RFC-6979 signer)
const other = privateKeyToAccount(generatePrivateKey());
const msg = buildMessage({ app: "NeoXDemo", owner: owner.address });

console.log("1. Deterministic signer (viem local account = RFC-6979, like MetaMask/Ledger)");
const s1 = await owner.signMessage({ message: msg });
const s2 = await owner.signMessage({ message: msg });
check(s1 === s2, "same owner + message → byte-identical signature");
check(derive(s1) === derive(s2), "→ same session wallet on re-derive");
check(derive(s1) !== owner.address, "session wallet is a different address from the owner");

console.log("2. Domain separation");
const sApp2 = await owner.signMessage({ message: buildMessage({ app: "OtherApp", owner: owner.address }) });
const sIdx1 = await owner.signMessage({ message: buildMessage({ app: "NeoXDemo", owner: owner.address, index: 1 }) });
const sV2 = await owner.signMessage({ message: buildMessage({ app: "NeoXDemo", owner: owner.address, version: 2 }) });
check(new Set([derive(s1), derive(sApp2), derive(sIdx1), derive(sV2)]).size === 4, "app, index and version each give a different wallet");

console.log("3. No chain in the message: one session key for every EVM chain");
// personal_sign (EIP-191) has no chain id, so the wallet's network never enters the signature.
check(!/chain|12227332|47763/i.test(msg), "message names no chain → T4, Neo X MainNet and any other chain share the session key");

console.log("4. Signature encoding changes the wallet (SPEC §8)");
const v = parseInt(s1.slice(130, 132), 16);
const s1v01 = s1.slice(0, 130) + (v - 27).toString(16).padStart(2, "0");
check(v === 27 || v === 28, `viem/MetaMask-style v = ${v} (27/28)`);
check(await verifyMessage({ address: owner.address, message: msg, signature: s1v01 }), "same signature with v = 0/1 still verifies for the owner");
check(derive(s1v01) !== derive(s1), "… but derives a DIFFERENT session wallet");
// high-s twin: (r, n − s, flipped v) is an equally valid ECDSA signature
const n = secp256k1.CURVE.n;
const r = s1.slice(2, 66), s = BigInt("0x" + s1.slice(66, 130));
const hiS = "0x" + r + (n - s).toString(16).padStart(64, "0") + (v === 27 ? "1c" : "1b");
check(await verifyMessage({ address: owner.address, message: msg, signature: hiS }), "high-s twin verifies for the owner");
check(derive(hiS) !== derive(s1), "… and derives a different session wallet");

console.log("5. Non-deterministic signer (random ECDSA nonce, like a non-RFC-6979 or contract wallet)");
const h = hexToBytes(hashMessage(msg));
const ownerKey = generatePrivateKey(); const ownerR = privateKeyToAccount(ownerKey);
const msgR = buildMessage({ app: "NeoXDemo", owner: ownerR.address });
const hR = hexToBytes(hashMessage(msgR));
const randSign = () => { const sig = secp256k1.sign(hR, hexToBytes(ownerKey), { extraEntropy: true, lowS: true });
  return bytesToHex(sig.toCompactRawBytes()) + (sig.recovery + 27).toString(16); };
const a = randSign(), b = randSign();
check(await verifyMessage({ address: ownerR.address, message: msgR, signature: a }) && await verifyMessage({ address: ownerR.address, message: msgR, signature: b }), "both random-nonce signatures are valid for the owner");
check(derive(a) !== derive(b), "… but derive two different wallets: a sign-twice check (assertDeterministic) must catch this");

console.log("6. Wrong signer: the derivation never checks who signed");
const sOther = await other.signMessage({ message: msg });   // a wallet that signed with another account
check(!(await verifyMessage({ address: owner.address, message: msg, signature: sOther })), "verifyMessage(owner) refuses a signature from another account");
check(/^0x[0-9a-f]{130}$/.test(sOther), "… but it is a well-formed 65-byte signature, so keccak-derivation alone would accept it");

if (process.argv[2]) {
  console.log("7. viem's default fees for a session wallet (read-only)");
  const pub = createPublicClient({ transport: http(process.argv[2]) });
  const f = await pub.estimateFeesPerGas();
  const block = await pub.getBlock();
  console.log(`  chain ${await pub.getChainId()}, base ${block.baseFeePerGas} wei; viem tip ${f.maxPriorityFeePerGas}, cap ${f.maxFeePerGas}`);
  check(f.maxPriorityFeePerGas >= 20_000_000_000n && f.maxFeePerGas >= 40_000_000_000n, "viem default estimate meets Neo X tip ≥ 20 / cap ≥ 40 gwei (G7)");
}
console.log(failed ? "RESULT FAIL" : "RESULT PASS");
process.exit(failed);
