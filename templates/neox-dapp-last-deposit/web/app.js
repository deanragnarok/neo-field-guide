// "Last depositor wins" page: EIP-1193 wallet (MetaMask or any EIP-6963 wallet) + viem.
// Reads go through the page's own RPC list, so watching works without a wallet. Writes go through the wallet.
// The round's end is decided by block timestamps, never by this device's clock (G37): see phase() in neox.js.
// For phone wallets, add WalletConnect the way templates/neox-dapp-guestbook does.
import {
  createPublicClient, createWalletClient, custom, fallback, http, defineChain, parseAbi, parseEventLogs,
  getAddress, isAddress, BaseError, ContractFunctionRevertedError,
} from "viem";
import {
  resolveConfig, toHexChainId, parseChainId, addChainParams, isUnknownChain, isUserRejection, neoxFees,
  parseGas, formatGas, describeRevert, getLogsChunked, shortHex, explorerTx, explorerAddress, CHAINS,
  phase, formatLeft, outbidTip, NEOX_MIN_TIP, stuffingCost, withMargin,
} from "./neox.js";

export const ABI = parseAbi([
  "function minDeposit() view returns (uint256)",
  "function period() view returns (uint256)",
  "function round() view returns (uint256)",
  "function pot() view returns (uint256)",
  "function last() view returns (address)",
  "function deadline() view returns (uint64)",
  "function owed(address) view returns (uint256)",
  "function deposit(uint256 round) payable",
  "function settle()",
  "function withdraw(address to)",
  "event Deposited(uint256 indexed round, address indexed player, uint256 amount, uint256 pot, uint256 deadline)",
  "event Settled(uint256 indexed round, address indexed winner, uint256 pot, bool paid)",
  "event Withdrawn(address indexed winner, address indexed to, uint256 amount)",
  "error BadConfig()",
  "error DepositTooSmall(uint256 sent, uint256 min)",
  "error WrongRound(uint256 asked, uint256 current)",
  "error RoundOver(uint256 deadline, uint256 blockTime)",
  "error NotOver(uint256 deadline, uint256 blockTime)",
  "error NoDeposits()",
  "error NothingOwed()",
  "error TransferFailed()",
  "error ZeroAddress()",
]);
const EVENTS = ABI.filter((x) => x.type === "event" && x.name !== "Withdrawn");
const ZERO = "0x0000000000000000000000000000000000000000";

const $ = (id) => document.getElementById(id);
const S = { cfg: null, chain: null, viemChain: null, pub: null, rpc: "", wallet: null, account: null, walletChain: null, busy: false,
  g: null, period: 0, minDeposit: 0n, stuffing: null, seen: "", lost: null, ack: null };

function status(text, state = "idle") { const el = $("status"); el.textContent = text; el.dataset.state = state; }
const localTime = (s) => new Date(s * 1000).toLocaleTimeString();
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ---------- config + RPC with fallback ----------
async function loadConfig() {
  const name = new URLSearchParams(location.search).get("config") || "config.json";
  if (!/^[\w.-]+\.json$/.test(name)) throw new Error("bad config name");
  const r = await fetch(name, { cache: "no-store" });
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  const raw = await r.json();
  return { ...resolveConfig(raw), raw };
}

async function rpcChainId(url, ms = 5000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { method: "POST", signal: ctl.signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
    return parseChainId((await r.json()).result);
  } finally { clearTimeout(t); }
}

/** First RPC that answers with the right chain id; the others stay behind it as viem fallbacks. */
async function pickRpc() {
  const tried = [];
  for (const url of S.chain.rpcs) {
    try {
      const id = await rpcChainId(url);
      if (id === S.chain.id) {
        const rest = S.chain.rpcs.filter((u) => u !== url);
        S.rpc = url;
        S.pub = createPublicClient({ chain: S.viemChain,
          transport: fallback([url, ...rest].map((u) => http(u, { timeout: 10_000, retryCount: 0 })), { retryCount: 1 }) });
        $("rpcUsed").textContent = url + (tried.length ? `  (skipped: ${tried.join("; ")})` : "");
        return;
      }
      tried.push(`${url} is chain ${id}`);
    } catch (e) { tried.push(`${url} down`); }
  }
  throw new Error(`No RPC answered for chain ${S.chain.id}: ${tried.join("; ")}`);
}

// ---------- reads ----------
/** One consistent picture: every value is read at the same block. */
async function readGame() {
  const block = await S.pub.getBlock();
  const c = { address: S.cfg.contract, abi: ABI, blockNumber: block.number };
  const read = (functionName, args) => S.pub.readContract({ ...c, functionName, args });
  const [round, pot, last, deadline, owed, balance] = await Promise.all([
    read("round"), read("pot"), read("last"), read("deadline"),
    S.account ? read("owed", [S.account]) : 0n,
    S.account ? S.pub.getBalance({ address: S.account }) : null,
  ]);
  return { block, round, pot, last, deadline: Number(deadline), blockTime: Number(block.timestamp), owed, balance };
}

async function refresh() {
  try {
    const g = await readGame();
    if (S.g && g.block.number < S.g.block.number) return;     // a fallback RPC that is behind: keep the newer picture
    S.g = g;
    if (S.readFailed) { S.readFailed = false; status("Reading the chain again.", "idle"); }
    render();
    const seen = `${g.round}|${g.pot}|${g.last}`;
    if (seen !== S.seen) { await loadEvents(g.block.number); S.seen = seen; }
  } catch (e) { if (!S.busy) { S.readFailed = true; status(`Couldn't read the game: ${e.shortMessage ?? e.message}`, "error"); } }
}

function currentPhase() {
  const g = S.g; if (!g) return null;
  return phase({ hasLeader: g.last !== ZERO, deadline: g.deadline, blockTime: g.blockTime, now: Date.now() / 1000 });
}

function render() {
  const g = S.g; if (!g) return;
  const ph = currentPhase(); const mine = same(g.last, S.account); const you = mine ? "You are" : `${shortHex(g.last)} is`;
  document.body.dataset.phase = ph;
  $("round").textContent = g.round.toString();
  $("pot").textContent = `${formatGas(g.pot)} GAS`;
  $("left").textContent = { empty: "not started", over: "over", waiting: "0:00" }[ph] ?? formatLeft(g.deadline - Date.now() / 1000);
  $("phase").textContent = {
    empty: "No deposits yet. The first one starts the timer.",
    open: `${you} leading. The next deposit takes the lead and restarts the timer.`,
    closing: `${you} leading, and the round is about to end. A deposit sent now may arrive too late: it would be refused and only its fee lost.`,
    waiting: "Time is up by your clock. The round ends when a block with that time is made, usually within seconds; until then a deposit can still get in.",
    over: `Round over: ${mine ? "you won" : `${shortHex(g.last)} won`} ${formatGas(g.pot)} GAS. Anyone can now press "Pay the pot to the winner"; the next round starts with the first deposit after that.`,
  }[ph];
  $("leader").textContent = ph === "empty" ? "nobody yet" : g.last + (mine ? " (you)" : "");
  $("deadline").textContent = ph === "empty" ? "–" : `${localTime(g.deadline)} (your time, by block time)`;
  $("blockTime").textContent = `#${g.block.number}, stamped ${localTime(g.blockTime)}`;
  $("balance").textContent = g.balance === null ? "–" : `${formatGas(g.balance)} GAS`;
  const risky = S.stuffing !== null && g.pot * 10n > S.stuffing;
  $("potWarn").hidden = !risky;
  if (risky) $("potWarn").textContent = `Large pot: for about ${formatGas(S.stuffing, 1)} GAS somebody can fill every block for a whole period and keep all other deposits out. That can pay off even below this sum, because it works against other contracts at the same time.`;
  $("owedBox").hidden = !(g.owed > 0n);
  if (g.owed > 0n) $("owed").textContent = `${formatGas(g.owed, 18)} GAS`;
  buttons();
}

async function loadEvents(latest) {
  const { logs } = await getLogsChunked(
    (fromBlock, toBlock) => S.pub.getLogs({ address: S.cfg.contract, events: EVENTS, fromBlock, toBlock }),
    S.cfg.deployBlock, latest, { size: S.cfg.logChunk, minSize: 1n, limit: S.cfg.maxEvents });
  $("eventsNote").textContent = `(latest ${logs.length})`;
  $("events").replaceChildren(...logs.map((l) => {
    const tr = document.createElement("tr"); const dep = l.eventName === "Deposited";
    const cell = (text, cls) => { const td = document.createElement("td"); td.textContent = text; if (cls) td.className = cls; tr.append(td); return td; };
    const who = dep ? l.args.player : l.args.winner;
    cell(l.args.round.toString()); cell(l.blockNumber.toString());
    cell(dep ? "deposit" : l.args.paid ? "won, paid" : "won, waiting for the winner to withdraw");
    cell(shortHex(who), "mono").title = who;
    cell(dep ? formatGas(l.args.amount) : ""); cell(formatGas(l.args.pot));
    const td = cell("", "mono"); const url = explorerTx(S.chain, l.transactionHash);
    if (url) td.append(Object.assign(document.createElement("a"), { href: url, target: "_blank", rel: "noopener", textContent: shortHex(l.transactionHash) }));
    else td.textContent = shortHex(l.transactionHash);
    return tr;
  }));
}

/** Values that don't change, plus what filling every block for one period would cost right now (G215). */
async function readConstants() {
  const c = { address: S.cfg.contract, abi: ABI };
  const [min, period, block] = await Promise.all([
    S.pub.readContract({ ...c, functionName: "minDeposit" }), S.pub.readContract({ ...c, functionName: "period" }), S.pub.getBlock()]);
  S.minDeposit = min; S.period = Number(period);
  $("minDeposit").textContent = `${formatGas(min)} GAS`; $("period").textContent = `${formatLeft(S.period)} (min:s)`;
  if (!$("amount").value) $("amount").value = formatGas(min, 18);
  const back = block.number > 100n ? 100n : block.number;
  if (back > 0n) {
    const old = await S.pub.getBlock({ blockNumber: block.number - back });
    S.stuffing = stuffingCost({ gasLimit: block.gasLimit, baseFee: block.baseFeePerGas ?? 0n, period: S.period,
      blockSeconds: Number(block.timestamp - old.timestamp) / Number(back) });
  }
}

// ---------- wallet ----------
function walletList() {
  const list = [...(window.__wallets ?? [])];
  if (!list.length && window.ethereum) list.push({ info: { name: "Browser wallet (window.ethereum)", uuid: "window.ethereum" }, provider: window.ethereum });
  return list;
}
function renderWallets() {
  const sel = $("walletSel"); const list = walletList(); const prev = sel.value;
  sel.replaceChildren(...list.map((w) => Object.assign(document.createElement("option"), { value: w.info?.uuid ?? w.info?.name, textContent: w.info?.name ?? "Wallet" })));
  if (!list.length) sel.append(Object.assign(document.createElement("option"), { textContent: "No wallet found (install MetaMask)" }));
  if (list.some((w) => (w.info?.uuid ?? w.info?.name) === prev)) sel.value = prev;
  $("connect").disabled = !list.length;
}

function buttons() {
  const can = !!S.account && S.walletChain === S.chain.id && !S.busy; const ph = currentPhase();
  $("send").disabled = !can || ph === null || ph === "over";
  $("settle").disabled = !can || ph !== "over";
  $("withdraw").disabled = !can;
}
function onNetwork() {
  const ok = S.walletChain === S.chain.id;
  $("netWarn").hidden = !S.wallet || ok;
  if (S.wallet && !ok) {
    const known = CHAINS[S.walletChain]?.name;
    $("netWarnText").textContent = `Your wallet is on chain ${S.walletChain}${known ? ` (${known})` : ""}; this page uses ${S.chain.name} (${S.chain.id}).`;
    if (S.account) status("Switch the wallet to the right network to play.", "idle");
  }
  buttons();
}

async function connect() {
  const w = walletList().find((x) => (x.info?.uuid ?? x.info?.name) === $("walletSel").value) ?? walletList()[0];
  if (!w) return;
  const p = w.provider;
  try {
    const accounts = await p.request({ method: "eth_requestAccounts" });
    if (!accounts?.length) throw new Error("the wallet returned no account");
    if (S.wallet) { S.wallet.removeListener?.("accountsChanged", onAccounts); S.wallet.removeListener?.("chainChanged", onChain); }
    S.wallet = p; S.account = getAddress(accounts[0]);
    S.walletChain = parseChainId(await p.request({ method: "eth_chainId" }));
    p.on?.("accountsChanged", onAccounts); p.on?.("chainChanged", onChain);
    $("account").textContent = S.account; $("connect").textContent = "Reconnect"; $("owedTo").value = "";
    status("Connected.", "ok");
    onNetwork(); await refresh();
  } catch (e) {
    status(isUserRejection(e) ? "Connection cancelled in the wallet." : `Connect failed: ${e.message ?? e}`, isUserRejection(e) ? "idle" : "error");
  }
}
async function onAccounts(accs) {
  S.account = accs?.length ? getAddress(accs[0]) : null; S.ack = null; $("owedTo").value = "";
  $("account").textContent = S.account ?? "(no account; reconnect)";
  onNetwork(); await refresh();
}
function onChain(id) { S.walletChain = parseChainId(id); onNetwork(); }

async function switchNetwork() {
  const p = S.wallet; if (!p) return;
  const chainId = toHexChainId(S.chain.id);
  try {
    try { await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] }); }
    catch (e) {
      if (!isUnknownChain(e)) throw e;
      await p.request({ method: "wallet_addEthereumChain", params: [addChainParams(S.chain)] });
      await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    }
    S.walletChain = parseChainId(await p.request({ method: "eth_chainId" }));   // don't rely on the event alone
    onNetwork();
    if (S.walletChain === S.chain.id) status(`Wallet switched to ${S.chain.name}.`, "ok");
  } catch (e) {
    status(isUserRejection(e) ? "Network switch cancelled in the wallet." : `Switch failed: ${e.message ?? e}`, isUserRejection(e) ? "idle" : "error");
  }
}

// ---------- writes: check → simulate → fees → send → receipt ----------
function revertText(e) {
  const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
  if (rev?.data?.errorName) return describeRevert(rev.data.errorName, rev.data.args ?? []);
  const m = e.shortMessage ?? e.message ?? String(e);
  if (/insufficient funds/i.test(e.details ?? m)) return "Not enough GAS in your account for the deposit plus the fee.";
  return m;
}
const notSent = (e) => isUserRejection(e) || e?.name === "ChainMismatchError"
  || (e instanceof BaseError && !!e.walk((x) => x?.name === "ChainMismatchError"))
  || /insufficient funds|another chain|chain mismatch|does not match the target chain/i.test(`${e?.shortMessage ?? ""} ${e?.message ?? ""} ${e?.details ?? ""}`);


/** The tip a transaction with this gas limit needs right now, judged by the latest block (G215). */
async function currentBid(gas) {
  const [block, suggestedTip] = await Promise.all([S.pub.getBlock({ includeTransactions: true }),
    S.pub.request({ method: "eth_maxPriorityFeePerGas" }).then(BigInt).catch(() => 0n)]);
  const normal = neoxFees({ baseFeePerGas: block.baseFeePerGas, suggestedTip }).maxPriorityFeePerGas;
  const used = new Map();
  if (block.gasUsed + gas > block.gasLimit) {       // only a full block needs the exact figures
    const rcs = await S.pub.request({ method: "eth_getBlockReceipts", params: [toHexChainId(block.number)] }).catch(() => null);
    for (const r of rcs ?? []) used.set(r.transactionHash, BigInt(r.gasUsed));
  }
  return { ...outbidTip(block, normal, gas, used), base: block.baseFeePerGas ?? 0n };
}
const gwei = (v) => formatGas(v, 2, 9);
/** What to tell somebody whose transaction is stuck behind better-paying ones. Replacing it (same nonce) is safe;
 *  a second transaction could be mined as well. geth-based nodes want at least 10 % more on both fee fields. */
const speedUp = (bid, sentTip) => {
  const need = (sentTip * 110n) / 100n + 1n; const tip = bid.tip > need ? bid.tip : need;
  return `use "Speed up" in your wallet with a priority fee of at least ${gwei(tip)} gwei and a max fee of at least ${gwei(tip + 2n * bid.base)} gwei. That replaces it; don't send a second deposit, you could pay twice.`;
};

/** Reasons to stop, or to ask once more, before a deposit. Asks the chain, not browser storage: a reload forgets a
 *  lost answer, the chain doesn't (G181). */
async function beforeDeposit(g) {
  const [pending, mined] = await Promise.all(["pending", "latest"].map((blockTag) => S.pub.getTransactionCount({ address: S.account, blockTag })));
  if (pending > mined) {
    const bid = await currentBid(120_000n);
    return { stop: true, text: `A transaction from your account is still waiting for a block (nonce ${mined}), so the page doesn't send another: you could pay twice. `
      + (bid.raised ? `Blocks are full. To get it in, ${speedUp(bid, S.sentTip ?? NEOX_MIN_TIP)}` : "Blocks have room, so it should be through soon.") };
  }
  if (same(g.last, S.account)) return { key: `lead|${g.round}|${g.deadline}`, text: "You are already leading this round. Another deposit only adds to the pot and restarts the timer. Press Deposit again to do it anyway." };
  if (S.lost && same(S.lost.account, S.account) && S.lost.round === g.round) return { key: `lost|${S.lost.time}`, text: "Your last deposit gave no answer and isn't on chain so far; it may still land. Press Deposit again only if you accept paying twice." };
  return null;
}

async function send(functionName, args, value, done) {
  if (S.busy) return;
  S.busy = true; buttons();
  const c = { address: S.cfg.contract, abi: ABI, functionName, args, value, account: S.account };
  const isDeposit = functionName === "deposit";
  try {
    if (isDeposit) {
      status("Checking the chain…");
      const w = await beforeDeposit(S.g);
      if (w && (w.stop || S.ack !== w.key)) { S.ack = w.stop ? null : w.key; return status(w.text, "prior"); }
      S.ack = null;
    }
    status("Checking with a simulation…");
    await S.pub.simulateContract(c);                      // decodes custom errors before the wallet opens; no fee fields (G79)
    const gas = withMargin(await S.pub.estimateContractGas(c));
    const bid = await currentBid(gas);
    const fees = neoxFees({ baseFeePerGas: bid.base, suggestedTip: bid.tip });
    const most = gas * (bid.base + fees.maxPriorityFeePerGas);
    status(`Confirm in your wallet. Fee: at most about ${formatGas(most)} GAS.` + (bid.raised
      ? ` The last block was ${bid.full} % full, so the page offers a tip of ${gwei(bid.tip)} gwei${bid.short ? ", its upper limit. Others paid more, so this may not get in." : " to get in ahead of the others."}` : ""));
    const wc = createWalletClient({ account: S.account, chain: S.viemChain, transport: custom(S.wallet) });
    let hash;
    try { hash = await wc.writeContract({ ...c, gas, ...fees }); }   // viem checks the wallet's chain id first
    catch (e) {
      if (notSent(e)) throw e;
      if (isDeposit) S.lost = { account: S.account, round: args[0], time: Date.now() };
      return status(`Outcome unknown: the wallet gave no transaction hash (${e.shortMessage ?? e.message}). It may have sent it anyway. Watch the history below before you try again.`, "unknown");
    }
    if (isDeposit) S.lost = { account: S.account, round: args[0], time: Date.now() };
    status(`Sent ${shortHex(hash)}; waiting for the block…`);
    S.sentTip = fees.maxPriorityFeePerGas;
    const waitMs = Number(S.cfg.receiptSeconds ?? 120) * 1000;
    let rc, replaced = null;
    // Blocks may fill up after sending. Waiting is then how a player loses, so say what gets it in.
    const watch = setInterval(async () => {
      const b = await currentBid(gas).catch(() => null);
      if (b?.raised && b.tip > S.sentTip && !rc) status(`Sent ${shortHex(hash)}, but blocks are full and others pay more. To get it in, ${speedUp(b, S.sentTip)}`, "unknown");
    }, S.cfg.raw.pollMs ?? 4000);
    try { rc = await S.pub.waitForTransactionReceipt({ hash, timeout: waitMs, onReplaced: (r) => { replaced = r.reason; } }); }
    catch (e) {
      if (!/timed out|timeout/i.test(`${e?.name} ${e?.message}`)) throw e;
      return status(`Outcome unknown: ${hash} isn't in a block after ${waitMs / 1000} s. It may still land. Watch the history below before you try again; if blocks are full, use "Speed up" in your wallet rather than a second deposit.`, "unknown");
    } finally { clearInterval(watch); }
    S.lost = null;
    const event = parseEventLogs({ abi: ABI, logs: rc.logs.filter((l) => same(l.address, S.cfg.contract)) })[0];
    const fee = `Tx ${rc.transactionHash}, fee ${formatGas(rc.gasUsed * rc.effectiveGasPrice, 8)} GAS.`;
    if (rc.status !== "success") {
      status((isDeposit ? "Your deposit arrived too late or the round changed: it was refused and the GAS stayed with you, except the fee. "
        : "It was refused; most likely somebody else was first. ") + fee, "error");
    } else if (!event) {      // "Cancel" in the wallet, or another transaction with the same nonce, took its place
      status(`${replaced === "cancelled" ? "You cancelled it in the wallet" : "Another transaction from your account took its place"}: ${isDeposit ? "nothing was deposited" : "nothing was paid out"}. ${fee}`, "idle");
    } else status(`${done(event)} ${fee}`, "ok");
    await refresh();
  } catch (e) {
    if (isUserRejection(e)) status("Cancelled in the wallet.", "idle");
    else status(revertText(e), "error");
  } finally { S.busy = false; buttons(); }
}

async function onDeposit(ev) {
  ev.preventDefault();
  let amount; try { amount = parseGas($("amount").value); } catch (e) { return status(e.message, "error"); }
  if (amount < S.minDeposit) return status(`The minimum deposit is ${formatGas(S.minDeposit)} GAS.`, "error");
  await refresh();                                        // the round and the leader as of now
  if (currentPhase() === "over") return status("This round is over. Pay out the pot first; then the next round can start.", "error");
  await send("deposit", [S.g.round], amount, (l) =>
    `You lead round ${l.args.round} with ${formatGas(l.args.pot)} GAS in the pot. If nobody deposits before ${localTime(Number(l.args.deadline))} (your time), the pot is yours; then you or anyone else presses "Pay the pot to the winner".`);
}
const onSettle = () => send("settle", [], undefined, (l) => l.args.paid
  ? `Round ${l.args.round}: ${formatGas(l.args.pot)} GAS paid to ${shortHex(l.args.winner)}. The next deposit starts round ${l.args.round + 1n}.`
  : `Round ${l.args.round}: the winner's account refused the transfer, so ${formatGas(l.args.pot)} GAS waits there for ${shortHex(l.args.winner)} to withdraw. The next deposit starts round ${l.args.round + 1n}.`);
function onWithdraw() {
  const to = $("owedTo").value.trim();
  if (!isAddress(to)) return status("Enter the address that should receive the GAS.", "error");
  return send("withdraw", [getAddress(to)], undefined, (l) => `${formatGas(l.args.amount)} GAS sent to ${shortHex(l.args.to)}.`);
}

// ---------- start ----------
async function main() {
  renderWallets();
  window.addEventListener("wallets-changed", renderWallets);
  $("connect").onclick = connect; $("switchNet").onclick = switchNetwork;
  $("depositForm").onsubmit = onDeposit; $("settle").onclick = onSettle; $("withdraw").onclick = onWithdraw;
  try {
    S.cfg = await loadConfig(); S.chain = S.cfg.chain;
    S.cfg.receiptSeconds = S.cfg.raw.receiptSeconds;
    S.viemChain = defineChain({ id: S.chain.id, name: S.chain.name, nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 },
      rpcUrls: { default: { http: S.chain.rpcs } } });
    $("netLabel").textContent = `· ${S.chain.name}`;
    const a = explorerAddress(S.chain, S.cfg.contract);
    $("contract").textContent = S.cfg.contract;
    if (a) $("contract").replaceChildren(Object.assign(document.createElement("a"), { href: a, target: "_blank", rel: "noopener", textContent: S.cfg.contract }));
    await pickRpc();
    await readConstants();
    await refresh();
    document.body.dataset.ready = "1";
    setInterval(render, 1000);                                                     // the countdown
    (async function poll() { for (;;) { await new Promise((r) => setTimeout(r, S.cfg.raw.pollMs ?? 4000)); await refresh(); } })();
  } catch (e) {
    status(`Page setup failed: ${e.message}`, "error");
    document.body.dataset.ready = "error";
  }
}
main();
