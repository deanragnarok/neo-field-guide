// The whole claim on live N3 nodes, free: one test run that deploys the contract, puts an address on the list, funds it with
// GAS and claims. Nothing is signed with an N3 key or sent; the N3 sender is only named, and must hold GAS on that network.
// The claim is signed with Anvil's published dev account 0. Build the contract first.
//   node dryrun-live.mjs <N… address holding ≥ 1 GAS> <rpc> [rpc …]
import fs from "node:fs";
import { mnemonicToAccount, publicKeyToAddress } from "viem/accounts";
import { recoverPublicKey, hashMessage } from "viem";
import { experimental, sc, u, wallet } from "@cityofzion/neon-js";
import { jsonRpc } from "../relayer/relayer.mjs";
import { stackValue } from "../web/n3.js";
import { checkSignature, claimInvocation, claimText, evmHex } from "../web/claim.js";

const [SENDER, ...NODES] = process.argv.slice(2);
if (!NODES.length) { console.error("usage: node dryrun-live.mjs <address> <rpc> [rpc …]"); process.exit(2); }
const bin = new URL("../contract/AllowClaim/bin/sc/AllowClaim", import.meta.url);
const nef = sc.NEF.fromBuffer(fs.readFileSync(bin.pathname + ".nef")), manifest = JSON.parse(fs.readFileSync(bin.pathname + ".manifest.json", "utf8"));
const GAS = "d2a4cff31913016155e38e474a2c06d08be276cf", CM = "fffdc93764dbaddd97c48f252a53ea4643faa3fd";
const sender = wallet.getScriptHashFromAddress(SENDER), P = sc.ContractParam;
const hash = experimental.getContractHash(u.HexString.fromHex(sender), nef.checksum, manifest.name);
const dev = mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 0 });   // Anvil's public dev phrase
const evm = evmHex(dev.address), recipient = "0x" + "21".repeat(20), amount = 50000000n;
const bytes = (h) => P.byteArray(u.HexString.fromHex(h.replace("0x", ""), false).toBase64(false));
const DROP = "45";

let failed = 0;
for (const url of NODES) {
  const rpc = jsonRpc(url), v = await rpc("getversion", []);
  const run = (calls) => rpc("invokescript", [Buffer.from(calls.map((c, i) => sc.createScript(c) + (i < calls.length - 1 && c.drops ? DROP : "")).join(""), "hex").toString("base64"),
    [{ account: "0x" + sender, scopes: "CalledByEntry" }]]);
  const setup = [
    { scriptHash: CM, operation: "deploy", drops: true, args: [P.byteArray(Buffer.from(nef.serialize(), "hex").toString("base64")), P.string(JSON.stringify(manifest)), P.array(P.hash160(sender), P.hash160(GAS), P.string("claim.example.org"))] },
    { scriptHash: hash, operation: "allow", drops: true, args: [P.array(bytes(evm)), P.integer(amount.toString())] },
    { scriptHash: GAS, operation: "transfer", drops: true, args: [P.hash160(sender), P.hash160(hash), P.integer(amount.toString()), P.any(null)] },   // review-ok: N3-ABORTONFAIL a test run, nothing is sent
  ];
  const tip = await rpc("getblockheader", [(await rpc("getblockcount", [])) - 1, true]);
  const c = { evm, recipient, validUntil: tip.time + 3600_000 };
  const text = await claimText({ ...c, amount, decimals: 8, symbol: "GAS", site: "claim.example.org", token: GAS, contract: hash, network: v.protocol.network });
  Object.assign(c, await checkSignature({ text, evm, signature: await dev.signMessage({ message: text }) }, { recoverPublicKey, hashMessage, publicKeyToAddress }));
  const inv = claimInvocation(hash, c);
  const claim = { scriptHash: hash, operation: "claim", drops: true, args: [bytes(c.evm), P.hash160(recipient), P.integer(String(c.validUntil)), bytes(c.publicKey), bytes(c.signature)] };
  const paid = { scriptHash: GAS, operation: "balanceOf", args: [P.hash160(recipient)] };
  const before = await run([...setup, paid]), after = await run([...setup, claim, paid]), twice = await run([...setup, claim, claim]);
  const val = (r) => r.stack.length ? stackValue(r.stack.at(-1)) : null;
  const ok = after.state === "HALT" && val(after) - val(before) === amount && twice.state === "FAULT" && /already claimed/.test(twice.exception) && inv.args.length === 5;
  if (!ok) failed = 1;
  console.log(`${ok ? "✅" : "❌"} ${v.useragent} network ${v.protocol.network}: claim ${after.state}${after.exception ? " " + after.exception : ""}, paid ${after.state === "HALT" ? Number(val(after) - val(before)) / 1e8 : 0} GAS, `
    + `claim gas ${(Number(after.gasconsumed) - Number(before.gasconsumed)) / 1e8}; second claim ${twice.state} ${twice.exception ?? ""}`);
}
process.exit(failed);
