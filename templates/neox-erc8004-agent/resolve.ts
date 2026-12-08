// Resolve ERC-8004 agent URIs (tokenURI) to registration files, including neofs: URIs (template templates/neox-erc8004-agent).
// Added 2026-12-02: the first agents on Neo X T4 use neofs:<containerID>/<objectID>, and those objects live on
// NeoFS **MainNet** (rest.fs.neo.org), not on the NeoFS TestNet gateway, even though the agents are on T4 (G99).
// Usage: npx tsx resolve.ts <rpcUrl> [agentId ...]      (no ids: walks 0, 1, 2, ... until ownerOf reverts, max 50)
// Read-only. The fetched files are untrusted data: only JSON.parse, size-capped, https/data/ipfs/neofs only.
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { neoxT4, neoxMainnet } from "viem/chains";

export const NEOFS_GATEWAYS = ["https://rest.fs.neo.org", "https://rest.t5.fs.neo.org"]; // MainNet first (G99)
export const IPFS_GATEWAY = "https://ipfs.io/ipfs/";
const MAX_BYTES = 1_000_000;

export type Resolved = { url: string; file: any; via: string };

async function fetchJson(url: string): Promise<any> {
  const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error(`too large (${buf.length} bytes)`);
  return JSON.parse(buf.toString("utf8"));
}

export async function resolveAgentURI(uri: string, neofsGateways = NEOFS_GATEWAYS): Promise<Resolved> {
  if (uri.startsWith("data:")) {
    const comma = uri.indexOf(",");
    const meta = uri.slice(5, comma), body = uri.slice(comma + 1);
    const text = meta.endsWith(";base64") ? Buffer.from(body, "base64").toString("utf8") : decodeURIComponent(body);
    return { url: uri.slice(0, 40) + "…", file: JSON.parse(text), via: "data" };
  }
  if (uri.startsWith("https://")) return { url: uri, file: await fetchJson(uri), via: "https" };
  if (uri.startsWith("ipfs://")) { const u = IPFS_GATEWAY + uri.slice(7); return { url: u, file: await fetchJson(u), via: "ipfs" }; }
  const m = /^neofs:([1-9A-HJ-NP-Za-km-z]{32,50})\/([1-9A-HJ-NP-Za-km-z]{32,50})$/.exec(uri);
  if (m) {
    const errors: string[] = [];
    for (const gw of neofsGateways) {           // the URI doesn't say which NeoFS network: try each gateway
      const u = `${gw}/v1/objects/${m[1]}/by_id/${m[2]}`;
      try { return { url: u, file: await fetchJson(u), via: `neofs ${new URL(gw).host}` }; }
      catch (e: any) { errors.push(`${new URL(gw).host}: ${e.message}`); }
    }
    throw new Error(`neofs object not found on any gateway (${errors.join("; ")})`);
  }
  throw new Error(`unsupported URI scheme: ${uri.slice(0, 30)}`);
}

// Checks a registration file against where it was found. agentId may be a number or a numeric string (both seen on T4, G99).
export function checkRegistration(file: any, chainId: number, registry: Address, agentId: bigint): string[] {
  const problems: string[] = [];
  if (file?.type !== "https://eips.ethereum.org/EIPS/eip-8004#registration-v1") problems.push(`type ${JSON.stringify(file?.type)}`);
  if (typeof file?.name !== "string" || !file.name) problems.push("no name");
  const want = `eip155:${chainId}:${registry}`.toLowerCase();
  const regs: any[] = Array.isArray(file?.registrations) ? file.registrations : [];
  const hit = regs.find((r) => String(r?.agentRegistry).toLowerCase() === want && BigInt(String(r?.agentId)) === agentId);
  if (!hit) problems.push(`registrations[] has no entry for ${want} #${agentId}`);
  else if (typeof hit.agentId !== "number") problems.push(`agentId is a ${typeof hit.agentId} (spec examples use a number)`);
  return problems;
}

const isMain = process.argv[1]?.endsWith("resolve.ts");
if (isMain) {
  const [rpc, ...ids] = process.argv.slice(2);
  if (!rpc) { console.error("usage: resolve.ts <rpcUrl> [agentId ...]"); process.exit(2); }
  const pc = createPublicClient({ transport: http(rpc) });
  const chainId = await pc.getChainId();
  const registry = ({ [neoxT4.id]: "0x8004A818BFB912233c491871b3d84c89A494BD9e", [neoxMainnet.id]: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" } as Record<number, Address>)[chainId];
  if (!registry) { console.error(`chain ${chainId}: no ERC-8004 registry known`); process.exit(2); }
  const abi = parseAbi(["function ownerOf(uint256) view returns (address)", "function tokenURI(uint256) view returns (string)"]);
  const list = ids.length ? ids.map(BigInt) : Array.from({ length: 50 }, (_, i) => BigInt(i));
  let found = 0;
  for (const id of list) {
    let owner: Address, uri: string;
    try { owner = await pc.readContract({ address: registry, abi, functionName: "ownerOf", args: [id] }); }
    catch { if (!ids.length) break; console.log(`#${id}: not registered`); continue; }
    uri = await pc.readContract({ address: registry, abi, functionName: "tokenURI", args: [id] });
    found++;
    try {
      const r = await resolveAgentURI(uri);
      const p = checkRegistration(r.file, chainId, registry, id);
      console.log(`#${id} owner ${owner} | ${uri.slice(0, 20)}… via ${r.via} | name ${JSON.stringify(r.file.name)} | active ${r.file.active} | ${p.length ? "⚠️  " + p.join("; ") : "registration OK"}`);
    } catch (e: any) { console.log(`#${id} owner ${owner} | ${uri.slice(0, 60)} | ❌ ${e.message}`); }
  }
  console.log(`chain ${chainId}: ${found} agent(s) resolved from ${registry}`);
}
