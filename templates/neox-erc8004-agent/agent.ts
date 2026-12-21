// ERC-8004 on Neo X (template templates/neox-erc8004-agent): register an AI agent in the IdentityRegistry, give it feedback in the
// ReputationRegistry, read both back. Built as a practice task 2026-12-01; traps in G97.
// Usage: npx tsx agent.ts <rpcUrl> <ownerAccount> <clientAccount>
//   On a live network (any RPC that isn't 127.0.0.1/localhost) the agent is registered with active: false and
//   services: [] unless AGENT_MCP_ENDPOINT gives its real public MCP endpoint (and AGENT_IMAGE an image URL):
//   whatever is registered is published (G173). On a local Anvil fork example URLs stand in.
//   Each account is either
//   - an address the node signs for (Anvil --unlocked dev accounts on a T4 fork), or
//   - keystore:<name>, a Foundry keystore (cast wallet import <name> --interactive). Transactions are then signed
//     and sent by `cast send --account <name>`, with `--password-file $NEOX_PASSWORD_DIR/<name>` (default
//     ~/.foundry/password-files/<name>) if that file exists, else cast prompts. This script never sees a key or password.
//   Owner and client must differ (self-feedback is refused, G97).
import {
  createPublicClient, createWalletClient, http, parseAbi, toHex, keccak256, stringToHex, encodeFunctionData,
  decodeEventLog, BaseError, ContractFunctionRevertedError, type Address, type Hash,
} from "viem";
import { neoxT4, neoxMainnet } from "viem/chains";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

const [rpc, ownerSpec, clientSpec] = process.argv.slice(2) as [string, string, string];
if (!rpc || !ownerSpec || !clientSpec) { console.error("usage: agent.ts <rpcUrl> <ownerAccount|keystore:name> <clientAccount|keystore:name>"); process.exit(2); }

// Foundry keystore accounts: address -> flags for cast. Only the password file's *path* is passed on.
const keystores = new Map<string, string[]>();
function ksFlags(name: string) {
  const f = `${process.env.NEOX_PASSWORD_DIR ?? `${homedir()}/.foundry/password-files`}/${name}`;
  return ["--account", name, ...(existsSync(f) ? ["--password-file", f] : [])];
}
const cast = (args: string[]) => execFileSync("cast", args, { stdio: ["inherit", "pipe", "inherit"] }).toString().trim();
function resolveAccount(spec: string): Address {
  if (!spec.startsWith("keystore:")) return spec as Address;
  const flags = ksFlags(spec.slice("keystore:".length));
  const addr = cast(["wallet", "address", ...flags]) as Address;
  keystores.set(addr.toLowerCase(), flags);
  return addr;
}
const owner = resolveAccount(ownerSpec), client = resolveAccount(clientSpec);

// Addresses: canonical ERC-8004 deployment (same as Ethereum/Base/...; neox-core.md §8, on chain 2026-12-01).
const REG = {
  [neoxMainnet.id]: { identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", reputation: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63" },
  [neoxT4.id]: { identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e", reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713" },
} as const;

const identityAbi = parseAbi([
  "struct MetadataEntry { string metadataKey; bytes metadataValue; }",
  "function register(string agentURI, MetadataEntry[] metadata) returns (uint256 agentId)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function getMetadata(uint256 agentId, string metadataKey) view returns (bytes)",
  "function getVersion() pure returns (string)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
  "error ERC721NonexistentToken(uint256 tokenId)",
]);
const reputationAbi = parseAbi([
  "error ERC721NonexistentToken(uint256 tokenId)", // bubbles up from the IdentityRegistry
  "function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
  "function revokeFeedback(uint256 agentId, uint64 feedbackIndex)",
  "function appendResponse(uint256 agentId, address clientAddress, uint64 feedbackIndex, string responseURI, bytes32 responseHash)",
  "function getLastIndex(uint256 agentId, address clientAddress) view returns (uint64)",
  "function readFeedback(uint256 agentId, address clientAddress, uint64 feedbackIndex) view returns (int128 value, uint8 valueDecimals, string tag1, string tag2, bool isRevoked)",
  "function getSummary(uint256 agentId, address[] clientAddresses, string tag1, string tag2) view returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)",
  "function getClients(uint256 agentId) view returns (address[])",
  "function getResponseCount(uint256 agentId, address clientAddress, uint64 feedbackIndex, address[] responders) view returns (uint64)",
  "function getIdentityRegistry() view returns (address)",
]);

const pub0 = createPublicClient({ transport: http(rpc) });
const chainId = await pub0.getChainId();
const base = chainId === neoxMainnet.id ? neoxMainnet : neoxT4;
const chain = { ...base, contracts: { ...base.contracts, multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" as Address } } }; // G75
const pub = createPublicClient({ chain, transport: http(rpc) });
const addrs = REG[chain.id as keyof typeof REG];
if (!addrs) throw new Error(`unknown chain ${chainId}`);
const id = { address: addrs.identity as Address, abi: identityAbi } as const;
const rep = { address: addrs.reputation as Address, abi: reputationAbi } as const;

const MIN_TIP = 20_000_000_000n; // G7
async function fees() {
  const b = await pub.getBlock();
  const baseFee = b.baseFeePerGas && b.baseFeePerGas > MIN_TIP ? b.baseFeePerGas : MIN_TIP; // Anvil lets it drift (G60)
  return { maxPriorityFeePerGas: MIN_TIP, maxFeePerGas: baseFee * 2n + MIN_TIP };
}
async function send(from: Address, req: any, label: string) {
  const { request } = await pub.simulateContract({ ...req, account: from }); // reverts here, before anything is sent
  const f = await fees();
  const gas = (await pub.estimateContractGas({ ...req, account: from })) * 12n / 10n; // viem and cast send the bare estimate (G208)
  let hash: Hash;
  const ks = keystores.get(from.toLowerCase());
  if (ks) { // Foundry keystore: cast signs and sends the same calldata
    const data = encodeFunctionData({ abi: request.abi, functionName: request.functionName, args: request.args });
    hash = cast(["send", request.address, "--data", data, "--rpc-url", rpc, ...ks, "--async",
      "--priority-gas-price", f.maxPriorityFeePerGas.toString(), "--gas-price", f.maxFeePerGas.toString(), "--gas-limit", gas.toString()]) as Hash;
  } else {
    const w = createWalletClient({ account: from, chain, transport: http(rpc) });
    hash = await w.writeContract({ ...request, ...f, gas });
  }
  const rc = await pub.waitForTransactionReceipt({ hash });
  console.log(`  ${label}: ${rc.status}, gasUsed ${rc.gasUsed}${ks ? `, tx ${hash}` : ""}`);
  if (rc.status !== "success") throw new Error(`${label} failed`);
  return rc;
}
async function expectRevert(from: Address, req: any, label: string) {
  try { await pub.simulateContract({ ...req, account: from }); console.log(`  ❌ ${label}: did NOT revert`); process.exitCode = 1; }
  catch (e) {
    const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    const why = r instanceof ContractFunctionRevertedError ? (r.data?.errorName ? `${r.data.errorName}(${r.data.args?.join(",")})` : r.reason) : (e as Error).message.split("\n")[0];
    console.log(`  ✅ ${label}: reverted: ${why}`);
  }
}

console.log(`chain ${chainId} | IdentityRegistry ${id.address} v${await pub.readContract({ ...id, functionName: "getVersion" })}`);
const linked = await pub.readContract({ ...rep, functionName: "getIdentityRegistry" });
console.log(`ReputationRegistry ${rep.address} -> identity ${linked} ${linked.toLowerCase() === id.address.toLowerCase() ? "✅" : "❌"}`);

// 1. Registration file (spec "registration-v1"), stored on chain as a base64 data: URI. Everything in it is public.
// G173: never publish a placeholder endpoint. Example URLs only on a local fork; on a live network the user's real
// endpoint (AGENT_MCP_ENDPOINT, AGENT_IMAGE) or none: services [] and active false until the agent is served.
const local = /^https?:\/\/(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?(?:\/|$)/.test(rpc);
const PLACEHOLDER = /^https?:\/\/(?:YOUR_PUBLIC_HOST\b|(?:[\w-]+\.)*example(?:\.(?:com|org|net))?(?:[/:?#]|$))/i;
function userUrl(name: string): string | undefined {
  const v = process.env[name]?.trim();
  if (!v) return undefined;
  if (!/^https:\/\//.test(v) || PLACEHOLDER.test(v)) { console.error(`${name} must be a real public https URL, not ${v} (G173)`); process.exit(2); }
  return v;
}
const exampleHost = local ? "https://agent.example" : null; // review-ok: AGENT-PLACEHOLDER-ENDPOINT stand-in on a local Anvil fork only; live networks get the user's URL or none
const mcpEndpoint = userUrl("AGENT_MCP_ENDPOINT") ?? (exampleHost ? `${exampleHost}/mcp` : undefined);
const image = userUrl("AGENT_IMAGE") ?? (exampleHost ? `${exampleHost}/agent.png` : undefined);
const regFile = {
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  name: "neo-price-agent",
  description: "Example agent: answers GAS/NEO price questions. Paid with x402 on Neo X.",
  ...(image ? { image } : {}),
  services: mcpEndpoint ? [{ name: "MCP", endpoint: mcpEndpoint, version: "2025-06-18" }] : [],
  x402Support: Boolean(mcpEndpoint),
  active: Boolean(mcpEndpoint),
  registrations: [] as { agentId: number; agentRegistry: string }[], // filled in after we know the id (step 3)
  supportedTrust: ["reputation"],
};
const toDataUri = (o: object) => "data:application/json;base64," + Buffer.from(JSON.stringify(o)).toString("base64");

console.log(`1. register (owner) | ${local ? "local node" : "live network"}: active ${regFile.active}, services ${regFile.services.length}${local || mcpEndpoint ? "" : " (set AGENT_MCP_ENDPOINT to publish one, G173)"}`);
const rc = await send(owner, { ...id, functionName: "register", args: [toDataUri(regFile), [{ metadataKey: "category", metadataValue: stringToHex("pricing") }]] }, "register(uri, metadata)");
const ev = rc.logs.filter((l) => l.address.toLowerCase() === id.address.toLowerCase())
  .map((l) => { try { return decodeEventLog({ abi: identityAbi, ...l }); } catch { return null; } })
  .find((x) => x?.eventName === "Registered");
const agentId = (ev!.args as any).agentId as bigint;
console.log(`  agentId ${agentId}`);

// 2. Read back
const [ownerOf, wallet, cat, uri] = await pub.multicall({ allowFailure: false, contracts: [
  { ...id, functionName: "ownerOf", args: [agentId] }, { ...id, functionName: "getAgentWallet", args: [agentId] },
  { ...id, functionName: "getMetadata", args: [agentId, "category"] }, { ...id, functionName: "tokenURI", args: [agentId] }] });
const decoded = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
console.log(`2. ownerOf ${ownerOf} | agentWallet ${wallet} | category ${Buffer.from(cat.slice(2), "hex")} | file name ${decoded.name}`);

// 3. Spec: registrations[] points back at the on-chain id; agentRegistry = eip155:<chainId>:<identity>
regFile.registrations = [{ agentId: Number(agentId), agentRegistry: `eip155:${chainId}:${id.address}` }];
console.log("3. setAgentURI with registrations[]");
await send(owner, { ...id, abi: parseAbi(["function setAgentURI(uint256 agentId, string newURI)"]), functionName: "setAgentURI", args: [agentId, toDataUri(regFile)] }, "setAgentURI");

// 4. Feedback rules
console.log("4. feedback");
const fb = (v: bigint, d: number, t1: string) => ({ ...rep, functionName: "giveFeedback", args: [agentId, v, d, t1, "", mcpEndpoint ?? "", "", toHex(0, { size: 32 })] });
await expectRevert(owner, fb(100n, 0, "starred"), "owner rates own agent");
await expectRevert(client, { ...rep, functionName: "giveFeedback", args: [999_999_999n, 1n, 0, "", "", "", "", toHex(0, { size: 32 })] }, "feedback for a non-existent agent");
await expectRevert(client, fb(1n, 19, "starred"), "valueDecimals 19");
await send(client, fb(95n, 0, "starred"), "client: 95 'starred'");
await send(client, fb(9875n, 2, "uptime"), "client: 98.75 'uptime'");
const last = await pub.readContract({ ...rep, functionName: "getLastIndex", args: [agentId, client] });
const f1 = await pub.readContract({ ...rep, functionName: "readFeedback", args: [agentId, client, 1n] });
console.log(`  lastIndex ${last} | feedback #1 ${f1[0]} (dec ${f1[1]}) tag1 '${f1[2]}' revoked ${f1[4]}`);
await expectRevert(client, { ...rep, functionName: "readFeedback", args: [agentId, client, 0n] }, "readFeedback index 0 (indexes start at 1)");

// 5. Summaries
const clients = await pub.readContract({ ...rep, functionName: "getClients", args: [agentId] });
const all = await pub.readContract({ ...rep, functionName: "getSummary", args: [agentId, clients, "", ""] });
const starred = await pub.readContract({ ...rep, functionName: "getSummary", args: [agentId, clients, "starred", ""] });
console.log(`5. clients ${clients.join(",")} | summary all: count ${all[0]} value ${all[1]} dec ${all[2]} | 'starred': count ${starred[0]} value ${starred[1]} dec ${starred[2]}`);
await expectRevert(client, { ...rep, functionName: "getSummary", args: [agentId, [], "", ""] }, "getSummary with no client list");

// 6. Owner responds, client revokes
console.log("6. respond + revoke");
await send(owner, { ...rep, functionName: "appendResponse", args: [agentId, client, 1n, "data:text/plain,Thanks%20for%20the%20feedback", toHex(0, { size: 32 })] }, "owner appendResponse to #1");
const rcount = await pub.readContract({ ...rep, functionName: "getResponseCount", args: [agentId, client, 1n, [owner]] });
await send(client, { ...rep, functionName: "revokeFeedback", args: [agentId, 1n] }, "client revokeFeedback #1");
const f1b = await pub.readContract({ ...rep, functionName: "readFeedback", args: [agentId, client, 1n] });
const after = await pub.readContract({ ...rep, functionName: "getSummary", args: [agentId, clients, "", ""] });
console.log(`  responses to #1 from owner: ${rcount} | #1 revoked ${f1b[4]} | summary after revoke: count ${after[0]} value ${after[1]} dec ${after[2]}`);
await expectRevert(client, { ...rep, functionName: "revokeFeedback", args: [agentId, 1n] }, "revoke twice");
