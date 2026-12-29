// A signed claim to a contract that accepts tokens only in a test run (G214), sent without the relayer's guard: the test run
// HALTs, the transaction FAULTs, the sender has paid, the claim is still open, so it can be repeated. With the guard the
// relayer refuses it. Usage: node two-faced.mjs <local rpc> <wallet config> <address> <claim contract> <recipient contract>
import { mnemonicToAccount, publicKeyToAddress } from "viem/accounts";
import { recoverPublicKey, hashMessage } from "viem";
import { createRelayer, jsonRpc, neoGoSign, signingContext } from "../relayer/relayer.mjs";
import { addressToHash, feeProbeTx, stackValue } from "../web/n3.js";
import { checkSignature, claimInvocation, claimSigners, evmHex, textArgs } from "../web/claim.js";

const [RPC, WALLET_CONFIG, SENDER, CONTRACT, RECIPIENT] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+/.test(RPC ?? "") || !RECIPIENT) { console.error("local chains only; see the header"); process.exit(2); }
let failed = 0;
const check = (cond, m, extra = "") => { console.log(`  ${cond ? "✅" : "❌"} ${m}${extra ? ` (${extra})` : ""}`); if (!cond) failed = 1; };
const rpc = jsonRpc(RPC), relayer = await addressToHash(SENDER);
const dev = mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 4 });   // Anvil's public dev phrase
const c = { evm: evmHex(dev.address), recipient: RECIPIENT, validUntil: Date.now() + 3600_000 };
const text = stackValue((await rpc("invokefunction", [CONTRACT, "claimMessage", textArgs(c)])).stack[0], "string");
Object.assign(c, await checkSignature({ text, evm: c.evm, signature: await dev.signMessage({ message: text }) }, { recoverPublicKey, hashMessage, publicKeyToAddress }));
const sign = neoGoSign({ rpcUrl: RPC, address: SENDER, walletConfig: WALLET_CONFIG });

const inv = claimInvocation(CONTRACT, c);
const run = await rpc("invokefunction", [inv.hash, inv.operation, inv.args, claimSigners(relayer)]);
check(run.state === "HALT", "test run of a claim to the contract: HALT");
const nf = await rpc("calculatenetworkfee", [feeProbeTx(run.script)]), v = await rpc("getversion", []);
const ctx = signingContext({ script: run.script, relayer, network: v.protocol.network, sysfee: run.gasconsumed, netfee: nf.networkfee, vub: (await rpc("getblockcount", [])) + 20 });
await sign(ctx);
const txid = ctx.hash;
let log;
for (let i = 0; i < 30 && !log; i++) { await new Promise((r) => setTimeout(r, 1000)); log = await rpc("getapplicationlog", [txid]).catch(() => null); }
const ex = log?.executions[0], tx = await rpc("getrawtransaction", [txid, true]);
check(ex?.vmstate === "FAULT" && /only in a test run/.test(ex.exception), "the same call sent: FAULT", `sender paid ${(Number(tx.sysfee) + Number(tx.netfee)) / 1e8} GAS`);
const claimed = await rpc("invokefunction", [CONTRACT, "claimedTo", [inv.args[0]]]);
check(claimed.stack[0].type === "Any", "the claim is still open: it could be repeated until the relayer is empty");
await createRelayer({ contract: CONTRACT, relayer, rpc, sign })(c).then(() => check(false, "relayer refuses it"), (e) => check(/contracts/.test(e.message), "relayer refuses it"));
process.exit(failed);
