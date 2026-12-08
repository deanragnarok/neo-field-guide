// Pure helpers for the Neo X guestbook page: no viem, no DOM, so `node --test` can load them directly.
// Network values checked 2026-12-03 (knowledge/concepts/neox-core.md; live RPCs, explorers).

export const GWEI = 1_000_000_000n;
export const NEOX_MIN_TIP = 20n * GWEI;        // policy minGasTipCap (G7)
export const NEOX_MIN_BASE_FEE = 20n * GWEI;   // Neo X base fee floor (G7)

// Built-in Neo X networks. RPCs are tried in this order (fallback); all four T4 and three MainNet
// endpoints answered with CORS `*` on 2026-12-03, so a page on any origin can read through them.
export const CHAINS = {
  12227332: {
    id: 12227332,
    name: "Neo X Testnet T4",
    rpcs: [
      "https://neoxt4seed1.ngd.network",
      "https://neoxt4seed2.ngd.network",
      "https://neoxt4seed3.ngd.network",
      "https://testnet.rpc.banelabs.org",
    ],
    explorer: "https://xt4scan.ngd.network",
  },
  47763: {
    id: 47763,
    name: "Neo X Mainnet",
    rpcs: [
      "https://mainnet-1.rpc.banelabs.org",
      "https://mainnet-2.rpc.banelabs.org",
      "https://mainnet-3.rpc.banelabs.org",
    ],
    explorer: "https://xexplorer.neo.org",
  },
};

/** Merge web/config.json with the built-in chain. `config.chain` describes a chain that isn't built in
 *  (a local Anvil); `config.rpcs` replaces the built-in RPC list. */
export function resolveConfig(cfg) {
  if (!cfg || typeof cfg !== "object") throw new Error("config missing");
  const chainId = Number(cfg.chainId);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("config.chainId must be a number");
  const base = CHAINS[chainId] ?? (cfg.chain ? { id: chainId, explorer: "", ...cfg.chain } : null);
  if (!base) throw new Error(`chain ${chainId} is not built in; add config.chain { name, rpcs }`);
  const rpcs = cfg.rpcs?.length ? cfg.rpcs : base.rpcs;
  if (!rpcs?.length) throw new Error("no RPC URLs");
  if (!/^0x[0-9a-fA-F]{40}$/.test(cfg.contract ?? "")) throw new Error("config.contract must be a 0x address");
  return {
    chain: { ...base, id: chainId, rpcs },
    contract: cfg.contract,
    deployBlock: BigInt(cfg.deployBlock ?? 0),
    logChunk: BigInt(cfg.logChunk ?? 100_000),
    maxEvents: Number(cfg.maxEvents ?? 50),
  };
}

export const toHexChainId = (id) => "0x" + Number(id).toString(16);

export function parseChainId(v) {
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") return v.startsWith("0x") ? parseInt(v, 16) : parseInt(v, 10);
  throw new Error(`bad chain id ${v}`);
}

/** Parameters for wallet_addEthereumChain (EIP-3085). */
export function addChainParams(chain) {
  const p = {
    chainId: toHexChainId(chain.id),
    chainName: chain.name,
    nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 },
    rpcUrls: chain.rpcs.slice(0, 2),
  };
  if (chain.explorer) p.blockExplorerUrls = [chain.explorer];
  return p;
}

// ---------- wallet errors (EIP-1193 codes; viem wraps them, so walk .cause) ----------
function codes(err) {
  const out = [];
  for (let e = err, i = 0; e && i < 8; e = e.cause, i++) {
    if (e.code !== undefined) out.push(e.code);
    if (e.data?.originalError?.code !== undefined) out.push(e.data.originalError.code);
  }
  return out;
}
/** wallet_switchEthereumChain failed because the wallet doesn't know the chain (4902; MetaMask mobile
 *  has reported it inside data.originalError). */
export const isUnknownChain = (err) => codes(err).includes(4902);
/** The user pressed Cancel/Reject in the wallet. */
// 4001 = EIP-1193 user rejected; 5000 = WalletConnect USER_REJECTED (a WalletConnect session proposal turned down).
export const isUserRejection = (err) =>
  codes(err).includes(4001) || codes(err).includes(5000) || /user (rejected|denied)/i.test(err?.shortMessage ?? err?.message ?? "");

// ---------- fees ----------
/** Neo X fees (G7, G66): tip >= 20 gwei, fee cap >= base + tip with base >= 20 gwei. Uses 2 × base + tip
 *  so a rising base fee doesn't strand the tx. `suggestedTip` = eth_maxPriorityFeePerGas (Neo X returns
 *  20 gwei; never derive the tip from eth_feeHistory, which reports 0 on Neo X). */
export function neoxFees({ baseFeePerGas, suggestedTip }) {
  const tip = suggestedTip && suggestedTip > NEOX_MIN_TIP ? suggestedTip : NEOX_MIN_TIP;
  const base = baseFeePerGas && baseFeePerGas > NEOX_MIN_BASE_FEE ? baseFeePerGas : NEOX_MIN_BASE_FEE;
  return { maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip };
}

// ---------- amounts (GAS has 18 decimals on Neo X) ----------
export function parseGas(text, decimals = 18) {
  const s = String(text ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("Enter an amount like 0.01");
  const [i, f = ""] = s.split(".");
  if (f.length > decimals) throw new Error(`At most ${decimals} decimals`);
  return BigInt(i) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals));
}

export function formatGas(wei, maxFraction = 6, decimals = 18) {
  const neg = wei < 0n; let v = neg ? -wei : wei;
  const unit = 10n ** BigInt(decimals);
  const i = v / unit; let f = (v % unit).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  if (!f && v % unit !== 0n) f = "0".repeat(maxFraction - 1) + "1";  // show dust as 0.000001 rather than 0
  return (neg ? "-" : "") + i.toString() + (f ? "." + f : "");
}

// ---------- message rules (mirror the contract) ----------
export const MAX_MESSAGE_BYTES = 280;
export const utf8Length = (s) => new TextEncoder().encode(s).length;
export function checkMessage(msg) {
  if (!msg || !msg.length) return "Write a message.";
  const n = utf8Length(msg);
  if (n > MAX_MESSAGE_BYTES) return `Message is ${n} bytes; the limit is ${MAX_MESSAGE_BYTES} bytes (emoji count as 4).`;
  return null;
}

// ---------- reverts ----------
/** Friendly text for the Guestbook's custom errors (viem gives errorName + args after decoding). */
export function describeRevert(errorName, args = []) {
  switch (errorName) {
    case "EmptyMessage": return "The contract refused an empty message.";
    case "MessageTooLong": return `The message is ${args[0]} bytes; the contract allows ${args[1]}.`;
    case "TipTooSmall": return `Tip too small: sent ${formatGas(args[0])} GAS, the minimum is now ${formatGas(args[1])} GAS.`;
    case "NotOwner": return `Only the owner can do that (you are ${args[0]}).`;
    case "NothingToWithdraw": return "There is nothing to withdraw.";
    case "ZeroAddress": return "Recipient can't be the zero address.";
    case "TransferFailed": return "The recipient refused the GAS.";
    default: return errorName ? `Reverted: ${errorName}(${args.join(", ")})` : "Reverted.";
  }
}

// ---------- logs in chunks ----------
/** Read logs from `from` to `to` (inclusive, bigint) in chunks of `size`, newest chunk first, stopping once
 *  `limit` logs are found. If a node refuses a range (many providers cap eth_getLogs at 1k–10k blocks;
 *  the public Neo X nodes had no cap on 2026-12-03), the chunk is halved down to `minSize`.
 *  `fetchRange(a, b)` returns an array of logs in ascending order. Returns logs newest first. */
export async function getLogsChunked(fetchRange, from, to, { size = 100_000n, minSize = 100n, limit = Infinity } = {}) {
  const out = [];
  let hi = to, chunk = size, calls = 0;
  while (hi >= from && out.length < limit) {
    const lo = hi - chunk + 1n > from ? hi - chunk + 1n : from;
    let logs;
    try { logs = await fetchRange(lo, hi); calls++; }
    catch (e) {
      if (chunk > minSize) { chunk = chunk / 2n > minSize ? chunk / 2n : minSize; continue; }
      throw e;
    }
    for (let i = logs.length - 1; i >= 0 && out.length < limit; i--) out.push(logs[i]);
    hi = lo - 1n;
  }
  return { logs: out, calls, chunk };
}

export const shortHex = (h, n = 6) => (h && h.length > 2 * n + 2 ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : h ?? "");
export const explorerTx = (chain, hash) => (chain.explorer ? `${chain.explorer}/tx/${hash}` : "");
export const explorerAddress = (chain, a) => (chain.explorer ? `${chain.explorer}/address/${a}` : "");
