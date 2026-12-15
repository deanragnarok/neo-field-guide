// A session wallet with onesig on Neo X: the owner signs one message in their wallet (MetaMask or any EIP-1193
// wallet), the page derives a pocket-change wallet from it and pays from it without more popups.
// Safety choices (see knowledge/concepts/neox-agents.md §1):
//   • the network is in the app string ("… T4"), so a T4 session wallet is never the owner's MainNet one (G167);
//   • first time on a device: assertDeterministic (two signatures) refuses smart-contract / non-RFC-6979 wallets;
//   • only the ADDRESS is cached (to check later derivations); the key lives in memory until the tab closes;
//   • payments from the session wallet are capped (MAX_PAY) and use Neo X fees (tip ≥ 20 gwei, G7);
//   • "Return what's left" empties the session wallet back to the owner with a legacy-type transaction: its fee is
//     exactly gas × gasPrice, so balance − fee leaves 0. An EIP-1559 send of balance − gas × maxFeePerGas leaves
//     gas × (maxFeePerGas − price paid) behind, too little to ever send (G192).
// Config by query string (defaults: Neo X T4): ?rpc=<url>&chainId=<id>&app=<name>
import {
  deriveSessionWallet, assertDeterministic, NonDeterministicWalletError,
  createPublicClient, createWalletClient, custom, http, defineChain, parseEther, formatEther, isAddress, getAddress,
} from "./vendor/onesig-viem.js";

const q = new URLSearchParams(location.search);
const CHAIN_ID = Number(q.get("chainId") ?? 12227332);
const RPC = q.get("rpc") ?? "https://neoxt4seed1.ngd.network";
const APP = q.get("app") ?? "onesig page demo T4";
const MAX_PAY = parseEther("0.01");   // pocket change: the page refuses bigger payments
const FUND = parseEther("0.01");
const MIN_TIP = 20_000_000_000n;      // Neo X minimum priority fee (G7)

const chain = defineChain({ id: CHAIN_ID, name: `chain ${CHAIN_ID}`, nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain, transport: http(RPC) });
const $ = (id) => document.getElementById(id);
const status = (text, err = false) => { $("status").textContent = text; $("status").className = err ? "err" : ""; };
let provider, owner, session = null;   // session: the onesig wallet, in memory only
const cacheKey = () => `onesig-address:${APP}:${owner.toLowerCase()}`;

async function fees() {
  const [block, tip] = await Promise.all([pub.getBlock(), pub.request({ method: "eth_maxPriorityFeePerGas" }).then(BigInt)]);
  const maxPriorityFeePerGas = tip > MIN_TIP ? tip : MIN_TIP;
  const base = block.baseFeePerGas > MIN_TIP ? block.baseFeePerGas : MIN_TIP;
  return { maxPriorityFeePerGas, maxFeePerGas: 2n * base + maxPriorityFeePerGas, base };
}
// One legacy gas price for a send that must empty the wallet: next block's highest possible base fee (+12.5 %)
// plus the tip. The whole price is charged, so the fee is known before sending.
async function sweepPrice() {
  const f = await fees();
  return f.base + f.base / 8n + f.maxPriorityFeePerGas;
}
function explain(e) {
  if (e instanceof NonDeterministicWalletError || e?.name === "NonDeterministicWalletError")
    return "This wallet doesn't sign deterministically (a smart-contract wallet?). It can't be used for a session wallet.";
  if (e?.code === 4001 || e?.cause?.code === 4001 || /rejected/i.test(e?.message ?? "")) return "Cancelled in the wallet.";
  return e?.shortMessage ?? e?.message ?? String(e);
}
async function showBalance() {
  $("session").textContent = session ? session.address : "–";
  $("balance").textContent = session ? `(${formatEther(await pub.getBalance({ address: session.address }))} GAS)` : "";
  for (const id of ["fund", "pay", "sweep", "forget"]) $(id).disabled = !session;
}

$("connect").onclick = async () => {
  try {
    provider = window.ethereum;
    if (!provider) return status("No wallet found. Install MetaMask (or open this page in a wallet browser).", true);
    [owner] = await provider.request({ method: "eth_requestAccounts" });
    owner = getAddress(owner);
    if (parseInt(await provider.request({ method: "eth_chainId" }), 16) !== CHAIN_ID)
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + CHAIN_ID.toString(16) }] });
    $("owner").textContent = owner; $("create").disabled = false; status("Connected.");
  } catch (e) { status(explain(e), true); }
};

$("create").onclick = async () => {
  session = null; await showBalance();
  try {
    const params = { app: APP, owner, provider };
    const cached = localStorage.getItem(cacheKey());
    status(cached ? "Sign once in your wallet…" : "First time on this device: sign twice in your wallet (determinism check)…");
    const w = cached ? await deriveSessionWallet(params) : await assertDeterministic(params);
    if (cached && w.address !== cached) throw new NonDeterministicWalletError(owner);
    localStorage.setItem(cacheKey(), w.address);   // the address only, never the key
    session = w; await showBalance(); status("Session wallet ready.");
  } catch (e) { status(explain(e), true); }
};

$("forget").onclick = async () => { localStorage.removeItem(cacheKey()); session = null; await showBalance(); status("Forgotten on this device (funds stay in the wallet; the same signature re-creates it)."); };

$("fund").onclick = async () => {
  try {
    const wallet = createWalletClient({ account: owner, chain, transport: custom(provider) });
    status("Confirm the transfer in your wallet…");
    const { base, ...f } = await fees();
    const hash = await wallet.sendTransaction({ to: session.address, value: FUND, ...f });
    await pub.waitForTransactionReceipt({ hash });
    await showBalance(); status(`Funded: ${hash}`);
  } catch (e) { status(explain(e), true); }
};

$("pay").onclick = async () => {
  try {
    const to = $("to").value.trim(), amount = parseEther($("amount").value.trim() || "0");
    if (!isAddress(to)) return status("Enter an address to pay.", true);
    if (amount <= 0n || amount > MAX_PAY) return status(`Pay between 0 and ${formatEther(MAX_PAY)} GAS from the session wallet.`, true);
    const wallet = createWalletClient({ account: session.account, chain, transport: http(RPC) });   // no popup
    const { base, ...f } = await fees();
    const hash = await wallet.sendTransaction({ to, value: amount, ...f });
    const rc = await pub.waitForTransactionReceipt({ hash });
    await showBalance(); status(rc.status === "success" ? `Paid: ${hash}` : `Failed: ${hash}`, rc.status !== "success");
  } catch (e) { status(explain(e), true); }
};

$("sweep").onclick = async () => {
  try {
    const balance = await pub.getBalance({ address: session.address });
    if (balance === 0n) return status("Nothing to return: the session wallet is empty.");
    const [gas, gasPrice] = await Promise.all([
      pub.estimateGas({ account: session.address, to: owner, value: 0n }),   // 21000 to a plain account
      sweepPrice(),
    ]);
    const fee = gas * gasPrice;
    if (balance <= fee) return status(`Nothing to return: ${formatEther(balance)} GAS is less than the ${formatEther(fee)} GAS fee.`);
    const wallet = createWalletClient({ account: session.account, chain, transport: http(RPC) });   // no popup
    status(`Returning ${formatEther(balance - fee)} GAS to ${owner} (fee ${formatEther(fee)} GAS)…`);
    const hash = await wallet.sendTransaction({ to: owner, value: balance - fee, gas, gasPrice, type: "legacy" });
    const rc = await pub.waitForTransactionReceipt({ hash });
    await showBalance();
    status(rc.status === "success" ? `Returned ${formatEther(balance - fee)} GAS: ${hash}` : `Failed: ${hash}`, rc.status !== "success");
  } catch (e) { status(explain(e), true); }
};
