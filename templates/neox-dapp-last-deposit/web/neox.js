// Pure helpers for the "last depositor wins" page: no viem, no DOM, so `node --test` can load them directly.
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

// ---------- the game's clock ----------
/** Where the round stands. Only a block's time counts: `blockTime` is the latest block's timestamp, `now` this
 *  device's clock (both in seconds). A block made after the deadline may carry an earlier timestamp (G37), so when
 *  only the device's clock has passed it ("waiting"), a deposit can still get in and settle() still reverts.
 *  The contract closes at the deadline and timestamps never go back: one block stamped at it is enough ("over"). */
export function phase({ hasLeader, deadline, blockTime, now }) {
  if (!hasLeader) return "empty";
  if (blockTime >= deadline) return "over";
  if (now >= deadline) return "waiting";
  return deadline - now <= CLOSING_SECONDS ? "closing" : "open";
}
/** Below this a deposit may be mined too late (Neo X blocks: about 9 s apart on MainNet, gaps of 35 s seen). */
export const CLOSING_SECONDS = 40;

export function formatLeft(seconds) {
  const s = Math.max(0, Math.floor(seconds)); const p = (n) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
}

// ---------- full blocks (G215) ----------
export const MAX_AUTO_TIP = 500n * GWEI;
/** Tip per gas a transaction in this block pays above the base fee. */
export function paidTip(tx, base) {
  if (tx.maxFeePerGas === undefined || tx.maxFeePerGas === null) return tx.gasPrice - base;
  const room = tx.maxFeePerGas - base;
  return tx.maxPriorityFeePerGas < room ? tx.maxPriorityFeePerGas : room;
}
/** The tip a transaction with this gas limit needs to get into a block like `block`: go through its transactions from
 *  the best-paying down, and bid 25 % over the one after which it no longer fits. Not the lowest tip in the block: a
 *  tiny cheap transaction fits into the last gap where yours doesn't, and anyone can put one there.
 *  `block` is an eth_getBlock result with its transactions; `gasUsed` maps a transaction hash to the gas it used
 *  (eth_getBlockReceipts). Without it the gas limits are used, which may bid too much but not too little.
 *  short: true = even MAX_AUTO_TIP is below what the block's transactions paid. */
export function outbidTip(block, normalTip, gasLimit, gasUsed = new Map()) {
  const full = block.gasLimit > 0n ? Number((block.gasUsed * 100n) / block.gasLimit) : 0;
  const base = block.baseFeePerGas ?? 0n;
  const txs = (block.transactions ?? []).filter((t) => typeof t === "object")
    .map((t) => ({ tip: paidTip(t, base), gas: gasUsed.get(t.hash) ?? t.gas })).sort((a, b) => (a.tip < b.tip ? 1 : a.tip > b.tip ? -1 : 0));
  let room = block.gasLimit;
  for (const t of txs) {
    room -= t.gas;
    if (room >= gasLimit) continue;
    const want = (t.tip * 125n) / 100n;
    if (want <= normalTip) break;
    return { tip: want < MAX_AUTO_TIP ? want : MAX_AUTO_TIP, full, raised: true, short: t.tip >= MAX_AUTO_TIP };
  }
  return { tip: normalTip, full, raised: false, short: false };
}
/** What it costs to fill every block for one period at the lowest price Neo X accepts. The base fee doesn't rise with
 *  full blocks, so this is a straight multiplication. The page warns from a tenth of it: one payment shuts out the whole
 *  chain, so it can be shared by everyone who gains from any deadline in that time. */
export function stuffingCost({ gasLimit, baseFee, period, blockSeconds }) {
  const blocks = BigInt(Math.max(1, Math.floor(period / Math.max(1, blockSeconds))));
  return gasLimit * (baseFee + NEOX_MIN_TIP) * blocks;
}

/** Gas limit to send with. eth_estimateGas prices the call in the latest block: a deposit estimated in the same second
 *  as the last one comes back 2,800 gas short (G208). */
export const withMargin = (gas) => (gas * 12n) / 10n + 5_000n;

// ---------- reverts ----------
const clock = (s) => new Date(Number(s) * 1000).toLocaleTimeString();
/** Friendly text for the contract's custom errors (viem gives errorName + args after decoding). */
export function describeRevert(errorName, args = []) {
  switch (errorName) {
    case "DepositTooSmall": return `Deposit too small: ${formatGas(args[0])} GAS, the minimum is ${formatGas(args[1])} GAS.`;
    case "WrongRound": return `Round ${args[0]} is over and paid out; round ${args[1]} is on now. Nothing was deposited.`;
    case "RoundOver": return `Too late: this round closed at ${clock(args[0])}. Nothing was deposited. Pay out the pot to start the next round.`;
    case "NotOver": return `Not yet: the round runs until a block is stamped ${clock(args[0])} or later (the latest one says ${clock(args[1])}).`;
    case "NoDeposits": return "There is no pot to pay out: it was already paid, or nobody has deposited yet.";
    case "NothingOwed": return "Nothing is waiting for this account.";
    case "ZeroAddress": return "Recipient can't be the zero address.";
    case "TransferFailed": return "That address refused the GAS. Try another one.";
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
