// Points an existing ERC-8004 agent (Neo X) at its registration file with setAgentURI, signed by the key in
// PRIVATE_KEY_FILE (the agent's owner). For Agentory CLI projects in `metadataStorage: "uri"` mode: the CLI sends
// setAgentURI right after minting, before you can publish a file that names the new agentId, and it refuses to
// update a finished registration. Publish the file first, then run this (recipes/neox-agentory-register.md §11, G202).
//
//   cd <agent project> && node <this file> <rpc> <agentId> <https-url> [--data] [--send]
//     checks: chain is Neo X (T4 12227332 / MainNet 47763, or 31337 for a local Anvil fork), the key owns the agent,
//             the URL answers 200 application/json and its registrations[] has this agentId on this registry.
//     --data: put the same JSON, minified, on chain as a data:application/json;base64 URI (public forever, ~690 gas
//             a byte) instead of the URL.
//     --send: send it. Without it: simulate and print the gas estimate only.
// Uses the project's viem. Reads the key file, never prints the key. Fees: tip 20 gwei, cap 2 × base + tip (G7).
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e"; // ERC-8004 IdentityRegistry, T4 and MainNet
const CHAINS = { 12227332: "Neo X T4", 47763: "Neo X MainNet", 31337: "local fork" };
const [rpc, idArg, url, ...flags] = process.argv.slice(2);
if (!rpc || !idArg || !url) { console.error("usage: set-agent-uri.mjs <rpc> <agentId> <https-url> [--data] [--send]"); process.exit(2); }
const require = createRequire(join(process.cwd(), "package.json"));
const { createPublicClient, createWalletClient, http, defineChain, parseAbi, formatEther } = require("viem");
const { privateKeyToAccount } = require("viem/accounts");

const keyFile = process.env.PRIVATE_KEY_FILE;
if (!keyFile) { console.error("Set PRIVATE_KEY_FILE to the owner's key file (mode 600)."); process.exit(2); }
const account = privateKeyToAccount(readFileSync(resolve(keyFile), "utf8").trim());
const agentId = BigInt(idArg);
const abi = parseAbi([
  "function ownerOf(uint256) view returns (address)",
  "function tokenURI(uint256) view returns (string)",
  "function setAgentURI(uint256 agentId, string newURI)",
]);

const probe = createPublicClient({ transport: http(rpc) });
const chainId = await probe.getChainId();
if (!CHAINS[chainId]) throw new Error(`chain ${chainId} is not Neo X`);
if (chainId === 47763 && process.env.NEOX_MAINNET_WRITES !== "yes" && flags.includes("--send")) throw new Error("MainNet: set NEOX_MAINNET_WRITES=yes");
const chain = defineChain({ id: chainId, name: CHAINS[chainId], nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const pub = createPublicClient({ chain, transport: http(rpc) });

const owner = await pub.readContract({ address: REGISTRY, abi, functionName: "ownerOf", args: [agentId] });
if (owner.toLowerCase() !== account.address.toLowerCase()) throw new Error(`agent ${agentId} is owned by ${owner}, not by the key in PRIVATE_KEY_FILE (${account.address})`);

// The file must be there before the URI update: Agentory reads it once, when it indexes the update.
if (!url.startsWith("https://")) throw new Error("give the https URL of the published file");
const r = await fetch(url, { cache: "no-store", redirect: "follow" });
const type = r.headers.get("content-type") ?? "";
if (!r.ok || !type.startsWith("application/json")) throw new Error(`${url}: ${r.status} ${type}: publish the file first`);
const doc = JSON.parse(await r.text());
const ref = `eip155:${chainId === 31337 ? "12227332" : chainId}:${REGISTRY}`.toLowerCase();
if (!doc.registrations?.some((x) => BigInt(x.agentId) === agentId && String(x.agentRegistry).toLowerCase() === ref))
  throw new Error(`${url} has no registrations[] entry {agentId: ${agentId}, agentRegistry: ${ref}}`);
if (/rest\.t5\.fs\.neo\.org/.test(url) && !flags.includes("--data"))
  console.warn("warning: Agentory staging didn't read a file on the NeoFS TestNet gateway (G202); --data or another host avoids it");

const uri = flags.includes("--data") ? `data:application/json;base64,${Buffer.from(JSON.stringify(doc)).toString("base64")}` : url;
const block = await pub.getBlock();
const tip = 20_000_000_000n;
const maxFeePerGas = 2n * (block.baseFeePerGas ?? 0n) + tip;
const { request } = await pub.simulateContract({ account, address: REGISTRY, abi, functionName: "setAgentURI", args: [agentId, uri] });   // no fee fields: with them the node wants ≈ 3 GAS in the wallet (G79)
const gas = await pub.estimateContractGas({ account, address: REGISTRY, abi, functionName: "setAgentURI", args: [agentId, uri] });
console.log(`agent ${agentId} on ${CHAINS[chainId]}: setAgentURI → ${uri.startsWith("data:") ? `data: URI, ${uri.length} characters` : uri}`);
console.log(`  gas ≈ ${gas} (≈ ${formatEther(gas * ((block.baseFeePerGas ?? 0n) + tip))} GAS at the current base fee + 20 gwei)`);
if (!flags.includes("--send")) { console.log("  simulated only; add --send to send"); process.exit(0); }
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
const hash = await wallet.writeContract({ ...request, maxFeePerGas, maxPriorityFeePerGas: tip });
console.log(`  sent ${hash}`);
const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
if (rc.status !== "success") throw new Error(`setAgentURI reverted (${hash})`);
const now = await pub.readContract({ address: REGISTRY, abi, functionName: "tokenURI", args: [agentId] });
if (now !== uri) throw new Error("tokenURI after the update is not the URI sent");
console.log(`  done: tokenURI updated, gas used ${rc.gasUsed}`);
