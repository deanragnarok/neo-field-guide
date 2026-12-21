// viem client for the GasPunks ERC-721 on Neo X.
// Usage: npx tsx nft.ts <rpcUrl> <nftAddress> [mintFrom]
//   mintFrom: an account the node signs for (Anvil --unlocked dev account). No private keys here.
import { createPublicClient, createWalletClient, http, parseAbi, formatEther, formatGwei, type Address } from "viem";
import { neoxT4 } from "viem/chains";

const [rpc, nft, from] = process.argv.slice(2) as [string, Address, Address | undefined];

// viem's Neo X chains don't list Multicall3 (checked viem 2.58.4), but the canonical one is deployed (G35).
const chain = {
  ...neoxT4,
  contracts: { ...neoxT4.contracts, multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" as Address } },
};

const abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function totalSupply() view returns (uint256)",
  "function maxSupply() view returns (uint256)",
  "function price() view returns (uint256)",
  "function ownerOf(uint256) view returns (address)",
  "function tokenURI(uint256) view returns (string)",
  "function balanceOf(address) view returns (uint256)",
  "function mint(uint256) payable",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

const pub = createPublicClient({ chain, transport: http(rpc) });

const NEOX_MIN_TIP = 20_000_000_000n; // G7
async function neoxFees() {
  const block = await pub.getBlock();
  const base = block.baseFeePerGas ?? 20_000_000_000n;
  const est = await pub.estimateMaxPriorityFeePerGas().catch(() => 0n);
  const tip = est > NEOX_MIN_TIP ? est : NEOX_MIN_TIP;
  const floorBase = base > 20_000_000_000n ? base : 20_000_000_000n; // Anvil lets base fee drift down (G60)
  return { maxPriorityFeePerGas: tip, maxFeePerGas: floorBase * 2n + tip };
}

const c = { address: nft, abi } as const;
const [name, symbol, supply, max, price] = await pub.multicall({
  allowFailure: false,
  contracts: [
    { ...c, functionName: "name" }, { ...c, functionName: "symbol" }, { ...c, functionName: "totalSupply" },
    { ...c, functionName: "maxSupply" }, { ...c, functionName: "price" },
  ],
});
console.log(`chain ${await pub.getChainId()} | ${name} (${symbol}) ${supply}/${max} minted, price ${formatEther(price)} GAS`);

if (from) {
  const wallet = createWalletClient({ account: from, chain, transport: http(rpc) });
  const qty = 2n;
  const fees = await neoxFees();
  const { request } = await pub.simulateContract({ ...c, functionName: "mint", args: [qty], value: price * qty, account: from });
  // Pass gas yourself: viem sends the bare estimate, which is short when the cost depends on the block's time (G208).
  const gas = (await pub.estimateContractGas({ ...c, functionName: "mint", args: [qty], value: price * qty, account: from })) * 12n / 10n;
  const hash = await wallet.writeContract({ ...request, ...fees, gas });
  const rc = await pub.waitForTransactionReceipt({ hash });
  const ids = rc.logs.filter((l) => l.address.toLowerCase() === nft.toLowerCase()).map((l) => BigInt(l.topics[3]!));
  console.log(`mint ${qty}: ${rc.status} block ${rc.blockNumber} gasUsed ${rc.gasUsed} effGasPrice ${formatGwei(rc.effectiveGasPrice)} gwei, tokenIds ${ids.join(",")}`);
  // try a wrong payment: expect the custom error decoded by simulate
  try {
    await pub.simulateContract({ ...c, functionName: "mint", args: [1n], value: price - 1n, account: from,
      abi: [...abi, ...parseAbi(["error WrongPayment(uint256 expected, uint256 sent)"])] });
    console.log("wrong payment: NOT reverted (bad)");
  } catch (e: any) { console.log("wrong payment reverted:", e.cause?.data?.errorName ?? e.shortMessage); }
}

const total = await pub.readContract({ ...c, functionName: "totalSupply" });
const ids = Array.from({ length: Number(total) }, (_, i) => BigInt(i + 1));
const owners = await pub.multicall({ allowFailure: false, contracts: ids.map((id) => ({ ...c, functionName: "ownerOf", args: [id] }) as const) });
const uris = await pub.multicall({ allowFailure: false, contracts: ids.map((id) => ({ ...c, functionName: "tokenURI", args: [id] }) as const) });
// Link a token to its Blockscout instance page: that page (and the contract's Inventory tab) shows the picture from
// tokenURI; the holder's address page doesn't (G196). Anvil has no explorer.
const EXPLORER: Record<number, string> = { 12227332: "https://xt4scan.ngd.network", 47763: "https://xexplorer.neo.org" };
const explorer = EXPLORER[await pub.getChainId()];
ids.forEach((id, i) => console.log(`  #${id} owner ${owners[i]} uri ${uris[i]}${explorer ? ` ${explorer}/token/${nft}/instance/${id}` : ""}`));
