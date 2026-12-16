// Neo X guestbook page: EIP-1193 wallet (MetaMask or any EIP-6963 wallet, or WalletConnect for phone
// wallets) + viem.
// Reads go through the page's own RPC list (first one that answers with the right chain id), so the page
// works before a wallet is connected and while the wallet is on another network. Writes go through the wallet.
import {
  createPublicClient, createWalletClient, custom, fallback, http, defineChain, parseAbi, parseEventLogs,
  getAddress, isAddress, BaseError, ContractFunctionRevertedError,
} from "viem";
import {
  resolveConfig, toHexChainId, parseChainId, addChainParams, isUnknownChain, isUserRejection, neoxFees,
  parseGas, formatGas, checkMessage, utf8Length, MAX_MESSAGE_BYTES, describeRevert, getLogsChunked,
  shortHex, explorerTx, explorerAddress, CHAINS,
} from "./neox.js";
import { wcProjectId, hadSession, setSession, qrSvg, createWcProvider } from "./walletconnect.js";

export const ABI = parseAbi([
  "function owner() view returns (address)",
  "function minTip() view returns (uint256)",
  "function count() view returns (uint256)",
  "function sign(string message) payable returns (uint256 id)",
  "function setMinTip(uint256 newMinTip)",
  "function withdraw(address to)",
  "event Signed(uint256 indexed id, address indexed author, uint256 tip, string message)",
  "event MinTipChanged(uint256 oldMinTip, uint256 newMinTip)",
  "event Withdrawn(address indexed to, uint256 amount)",
  "error EmptyMessage()",
  "error MessageTooLong(uint256 length, uint256 max)",
  "error TipTooSmall(uint256 sent, uint256 min)",
  "error NotOwner(address caller)",
  "error NothingToWithdraw()",
  "error TransferFailed()",
  "error ZeroAddress()",
]);
const SIGNED = ABI.find((x) => x.type === "event" && x.name === "Signed");

const $ = (id) => document.getElementById(id);
const S = { wcProjectId: null, wc: null, pairing: 0, picked: false, cfg: null, chain: null, viemChain: null, pub: null, rpc: "", wallet: null, account: null, walletChain: null, owner: null, minTip: null, busy: false };

function status(text, state = "idle") { const el = $("status"); el.textContent = text; el.dataset.state = state; }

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
async function refresh() {
  try {
    const c = { address: S.cfg.contract, abi: ABI };
    const [owner, minTip, count, held] = await Promise.all([
      S.pub.readContract({ ...c, functionName: "owner" }),
      S.pub.readContract({ ...c, functionName: "minTip" }),
      S.pub.readContract({ ...c, functionName: "count" }),
      S.pub.getBalance({ address: S.cfg.contract }),
    ]);
    S.owner = owner; S.minTip = minTip;
    $("owner").textContent = owner; $("minTip").textContent = `${formatGas(minTip)} GAS`;
    $("count").textContent = count.toString(); $("held").textContent = `${formatGas(held)} GAS`;
    if (!$("tip").value) $("tip").value = formatGas(minTip, 18);
    $("balance").textContent = S.account ? `${formatGas(await S.pub.getBalance({ address: S.account }))} GAS` : "–";
    $("ownerBox").hidden = !(S.account && owner.toLowerCase() === S.account.toLowerCase());
    await loadEvents();
  } catch (e) {
    status(`Couldn't read the contract: ${e.shortMessage ?? e.message}`, "error");
  }
}

async function loadEvents() {
  // cacheTime 0: viem caches the block number (4 s for chains without blockTime, like Neo X), so a refresh
  // right after a receipt would stop one block short and miss the new event (G119).
  const latest = await S.pub.getBlockNumber({ cacheTime: 0 });
  const { logs, calls, chunk } = await getLogsChunked(
    (fromBlock, toBlock) => S.pub.getLogs({ address: S.cfg.contract, event: SIGNED, fromBlock, toBlock }),
    S.cfg.deployBlock, latest, { size: S.cfg.logChunk, minSize: 1n, limit: S.cfg.maxEvents });
  $("eventsNote").textContent = `(latest ${logs.length}; blocks ${S.cfg.deployBlock}–${latest}, ${calls} eth_getLogs call${calls === 1 ? "" : "s"}, chunk ${chunk})`;
  const tbody = $("events"); tbody.replaceChildren();
  for (const l of logs) {
    const tr = document.createElement("tr");
    const cell = (text, cls) => { const td = document.createElement("td"); td.textContent = text; if (cls) td.className = cls; tr.append(td); return td; };
    cell(l.args.id.toString()); cell(l.blockNumber.toString());
    cell(shortHex(l.args.author), "mono").title = l.args.author;
    cell(formatGas(l.args.tip)); cell(l.args.message, "msg");
    const td = cell("", "mono"); const url = explorerTx(S.chain, l.transactionHash);
    if (url) { const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener"; a.textContent = shortHex(l.transactionHash); td.append(a); }
    else td.textContent = shortHex(l.transactionHash);
    tr.dataset.tx = l.transactionHash; tbody.append(tr);
  }
}

// ---------- wallet ----------
const WC_ENTRY = { info: { name: "WalletConnect (MetaMask mobile, other phone wallets)", uuid: "walletconnect" }, wc: true };
function walletList() {
  const list = [...(window.__wallets ?? [])];
  if (!list.length && window.ethereum) list.push({ info: { name: "Browser wallet (window.ethereum)", uuid: "window.ethereum" }, provider: window.ethereum });
  if (S.wcProjectId) list.push(WC_ENTRY);       // last: a browser wallet stays the default
  return list;
}
function renderWallets() {
  const sel = $("walletSel"); const list = walletList(); const prev = sel.value;
  sel.replaceChildren(...list.map((w) => Object.assign(document.createElement("option"), { value: w.info?.uuid ?? w.info?.name, textContent: w.info?.name ?? "Wallet" })));
  if (!list.length) sel.append(Object.assign(document.createElement("option"), { textContent: "No wallet found (install MetaMask)" }));
  if (S.picked && list.some((w) => (w.info?.uuid ?? w.info?.name) === prev)) sel.value = prev;   // keep the user's pick
  $("connect").disabled = !list.length;
}

function onNetwork() {
  const ok = S.walletChain === S.chain.id;
  $("netWarn").hidden = !S.wallet || ok;
  if (S.wallet && !ok) {
    const known = CHAINS[S.walletChain]?.name;
    $("netWarnText").textContent = `Your wallet is on chain ${S.walletChain}${known ? ` (${known})` : ""}; this page uses ${S.chain.name} (${S.chain.id}).`;
  }
  $("send").disabled = !(S.account && ok) || S.busy;
  $("withdraw").disabled = !(S.account && ok) || S.busy;
  if (S.account && !ok) status("Switch the wallet to the right network to sign.", "idle");
}

async function connect() {
  const w = walletList().find((x) => (x.info?.uuid ?? x.info?.name) === $("walletSel").value) ?? walletList()[0];
  if (!w) return;
  try {
    if (w.wc) return await connectWc();
    if (S.wallet === S.wc && S.wc) await disconnectWc();
    await useProvider(w.provider);
  } catch (e) {
    status(isUserRejection(e) ? "Connection cancelled in the wallet." : `Connect failed: ${e.message ?? e}`, isUserRejection(e) ? "idle" : "error");
  }
}

async function useProvider(p) {
  {
    const accounts = await p.request({ method: "eth_requestAccounts" });
    if (!accounts?.length) throw new Error("the wallet returned no account");
    if (S.wallet && S.wallet !== p) detach(S.wallet);
    S.wallet = p; S.account = getAddress(accounts[0]);
    S.walletChain = parseChainId(await p.request({ method: "eth_chainId" }));
    p.on?.("accountsChanged", onAccounts); p.on?.("chainChanged", onChain);
    $("account").textContent = S.account + (p === S.wc ? ` · ${wcPeerName()} via WalletConnect` : "");
    $("connect").textContent = "Reconnect";
    $("disconnect").hidden = p !== S.wc;
    status("Connected.", "ok");
    onNetwork(); await refresh();
  }
}

// ---------- WalletConnect ----------
const wcPeerName = () => S.wc?.session?.peer?.metadata?.name ?? "wallet";

async function wcClient() {
  if (!S.wc) {
    S.wc = await createWcProvider({ projectId: S.wcProjectId, chain: S.chain });
    S.wc.on("display_uri", async (uri) => {
      $("wcUri").value = uri; $("wcCopy").textContent = "Copy link";
      $("wcQr").innerHTML = await qrSvg(uri);   // SVG made by the bundled QR library from the URI only
      $("wcBox").hidden = false;
    });
    S.wc.on("disconnect", () => {                // the wallet ended the session (or it expired)
      setSession(false);
      if (S.wallet !== S.wc) return;
      dropWallet();
      status("The wallet ended the WalletConnect session.", "idle");
    });
  }
  return S.wc;
}

async function connectWc() {
  const p = await wcClient();
  if (S.wallet && S.wallet !== p) detach(S.wallet);
  if (!p.session) {
    const mine = ++S.pairing;
    status("Scan the QR code with MetaMask mobile (or another WalletConnect wallet) and approve.", "pending");
    try { await p.connect(); }
    catch (e) { if (mine !== S.pairing) return; throw e; }
    finally { if (mine === S.pairing) $("wcBox").hidden = true; }
    if (mine !== S.pairing) { await p.disconnect().catch(() => {}); return; }   // approved after Cancel
  }
  setSession(true);
  await useProvider(p);
}

function dropWallet() {
  if (S.wallet) detach(S.wallet);
  S.wallet = null; S.account = null; S.walletChain = null;
  $("account").textContent = ""; $("connect").textContent = "Connect wallet"; $("disconnect").hidden = true;
  $("ownerBox").hidden = true; $("balance").textContent = "–";
  onNetwork();
}

async function disconnectWc() {
  const p = S.wc;
  dropWallet();
  setSession(false);
  if (p?.session) await p.disconnect().catch(() => {});
}
function detach(p) { p.removeListener?.("accountsChanged", onAccounts); p.removeListener?.("chainChanged", onChain); }
async function onAccounts(accs) {
  S.account = accs?.length ? getAddress(accs[0]) : null;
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
  if (/insufficient funds/i.test(e.details ?? m)) return "Not enough GAS in your account for the tip plus the fee.";
  return m;
}

// ---------- an earlier signing whose answer was lost (G181) ----------
// If the wallet's answer or the receipt never arrives, the transaction may still land, and signing again pays the tip
// twice. The page keeps nothing in browser storage (on a shared origin any other site could delete or forge it,
// G177): before each signing it asks the chain. A pending nonce above the mined one means a transaction from this
// account is still waiting; a Signed event by this author with the same message in recent blocks means it went
// through. S.lost (memory only) remembers a lost answer for this session.
const NO_HASH_GRACE_MS = 5 * 60 * 1000;   // a lost answer without a hash: time for the tx to reach a node
const RECENT_BLOCKS = 20_000n;            // how far back to look for the same entry (Neo X: about 3 days at 15 s)
async function priorSign(message) {
  const lost = S.lost && S.lost.account === S.account && S.lost.message === message ? S.lost : null;
  try {
    const [pendingNonce, minedNonce, latest] = await Promise.all([
      S.pub.getTransactionCount({ address: S.account, blockTag: "pending" }),
      S.pub.getTransactionCount({ address: S.account, blockTag: "latest" }),
      S.pub.getBlockNumber({ cacheTime: 0 }),
    ]);
    if (pendingNonce > minedNonce)
      return { kind: "pending", text: `A transaction from your account is still waiting for a block (nonce ${minedNonce}). Outcome unknown: don't sign again. Wait, then press Sign to check again.` };
    const from = latest > RECENT_BLOCKS && latest - RECENT_BLOCKS > S.cfg.deployBlock ? latest - RECENT_BLOCKS : S.cfg.deployBlock;
    const { logs } = await getLogsChunked(
      (fromBlock, toBlock) => S.pub.getLogs({ address: S.cfg.contract, event: SIGNED, args: { author: S.account }, fromBlock, toBlock }),
      from, latest, { size: S.cfg.logChunk, minSize: 1n, limit: 200 });
    const hit = logs.find((l) => l.args.message === message);
    if (hit) {
      S.lost = null;
      return { kind: "sent", tx: hit.transactionHash,
        text: `Already signed: entry #${hit.args.id} with this message from your account is on chain (block ${hit.blockNumber}, tx ${hit.transactionHash}). To sign it again, press Sign again.` };
    }
    if (lost?.hash) {
      const rc = await S.pub.getTransactionReceipt({ hash: lost.hash }).catch(() => null);
      if (rc) { S.lost = null; if (rc.status !== "success") return { kind: "clear", note: `Your earlier transaction ${lost.hash} reverted; nothing was signed.` }; }
      else if (await S.pub.getTransaction({ hash: lost.hash }).catch(() => null))
        return { kind: "unknown", text: `Outcome unknown: ${lost.hash} is known to the node but not in a block yet. Don't sign again; press Sign later to check again.` };
    }
    if (lost && Date.now() - lost.time < NO_HASH_GRACE_MS)
      return { kind: "unknown", text: `Outcome unknown: the earlier signing of this message gave no answer${lost.hash ? ` (tx ${lost.hash})` : ""} and isn't on chain yet; it may still land. Don't sign again; press Sign in a minute to check again.` };
    return { kind: "clear" };
  } catch (e) {
    return { kind: "unchecked", text: `Couldn't check the chain for an earlier entry (${e.shortMessage ?? e.message}). If an earlier signing gave no answer, don't sign again. Press Sign again to go ahead.` };
  }
}
// Errors that come before the wallet could have sent anything.
const notSent = (e) => isUserRejection(e) || e?.name === "ChainMismatchError"
  || (e instanceof BaseError && !!e.walk((x) => x?.name === "ChainMismatchError"))
  || /insufficient funds|another chain|chain mismatch|does not match the target chain/i.test(`${e?.shortMessage ?? ""} ${e?.message ?? ""} ${e?.details ?? ""}`);

async function send(functionName, args, value, doneText) {
  if (S.busy) return;
  S.busy = true; onNetwork();
  const c = { address: S.cfg.contract, abi: ABI, functionName, args, value, account: S.account };
  try {
    if (functionName === "sign") {   // withdraw needs no guard: a second one reverts NothingToWithdraw
      status("Checking the chain for an earlier entry like this…");
      const prior = await priorSign(args[0]);
      const key = `${S.account}|${args[0]}|${prior.kind}|${prior.tx ?? ""}`;
      if (prior.kind === "pending" || prior.kind === "unknown") { S.ack = null; return status(prior.text, "unknown"); }
      if ((prior.kind === "sent" || prior.kind === "unchecked") && S.ack !== key) { S.ack = key; return status(prior.text, "prior"); }
      S.ack = null;
    }
    status("Checking with a simulation…");
    await S.pub.simulateContract(c);                      // decodes custom errors before the wallet opens
    const [gas, block, suggestedTip] = await Promise.all([
      S.pub.estimateContractGas(c),
      S.pub.getBlock(),
      S.pub.request({ method: "eth_maxPriorityFeePerGas" }).then(BigInt).catch(() => 0n),
    ]);
    const fees = neoxFees({ baseFeePerGas: block.baseFeePerGas, suggestedTip });
    status("Confirm in your wallet…");
    const wc = createWalletClient({ account: S.account, chain: S.viemChain, transport: custom(S.wallet) });
    const message = functionName === "sign" ? args[0] : null;
    let hash;
    try { hash = await wc.writeContract({ ...c, gas: (gas * 12n) / 10n, ...fees }); }  // viem checks the wallet's chain id first
    catch (e) {
      if (notSent(e) || functionName !== "sign") throw e;
      S.lost = { account: S.account, message, hash: null, time: Date.now() };
      return status(`Outcome unknown: the wallet gave no transaction hash (${e.shortMessage ?? e.message}). It may have sent it anyway. Don't sign again: press Sign to check the chain first.`, "unknown");
    }
    if (message !== null) S.lost = { account: S.account, message, hash, time: Date.now() };
    status(`Sent ${shortHex(hash)}; waiting for the block…`);
    const waitMs = Number(S.cfg.receiptSeconds ?? 120) * 1000;
    let rc;
    try { rc = await S.pub.waitForTransactionReceipt({ hash, timeout: waitMs }); }
    catch (e) {
      if (!/timed out|timeout/i.test(`${e?.name} ${e?.message}`)) throw e;
      return status(`Outcome unknown: ${hash} isn't in a block after ${waitMs / 1000} s. Don't sign again: it may still land. Press Sign to check the chain.`, "unknown");
    }
    S.lost = null;
    if (rc.status !== "success") throw new Error(`Transaction ${hash} reverted on chain.`);
    const signed = parseEventLogs({ abi: ABI, logs: rc.logs, eventName: "Signed" })[0];
    const cost = rc.gasUsed * rc.effectiveGasPrice;
    status(`Done: ${doneText(signed)}. Tx ${hash}, block ${rc.blockNumber}, fee ${formatGas(cost, 8)} GAS.`, "ok");
    await refresh();
    return hash;
  } catch (e) {
    if (isUserRejection(e)) status("Cancelled in the wallet.", "idle");
    else status(revertText(e), "error");
  } finally { S.busy = false; onNetwork(); }
}

async function onSign(ev) {
  ev.preventDefault();
  const message = $("message").value;
  const bad = checkMessage(message); if (bad) return status(bad, "error");
  let tip; try { tip = parseGas($("tip").value); } catch (e) { return status(e.message, "error"); }
  if (S.minTip !== null && tip < S.minTip) return status(`The minimum tip is ${formatGas(S.minTip)} GAS.`, "error");
  const hash = await send("sign", [message], tip, (ev) => `entry #${ev?.args.id ?? "?"} signed`);
  if (hash) { $("message").value = ""; updateLen(); }
}

async function onWithdraw() {
  await send("withdraw", [S.account], undefined, () => "tips withdrawn to your account");
}

function updateLen() {
  const n = utf8Length($("message").value);
  $("msgLen").textContent = `${n} / ${MAX_MESSAGE_BYTES} bytes`;
}

// ---------- start ----------
async function main() {
  renderWallets();
  window.addEventListener("wallets-changed", renderWallets);
  $("connect").onclick = connect; $("switchNet").onclick = switchNetwork; $("refresh").onclick = refresh;
  $("walletSel").onchange = () => { S.picked = true; };
  $("disconnect").onclick = async () => { await disconnectWc(); status("Disconnected.", "idle"); };
  $("wcCopy").onclick = () => navigator.clipboard?.writeText($("wcUri").value).then(() => { $("wcCopy").textContent = "Copied"; }, () => $("wcUri").select());
  $("wcCancel").onclick = () => { S.pairing++; $("wcBox").hidden = true; status("Pairing cancelled.", "idle"); };
  $("signForm").onsubmit = onSign; $("withdraw").onclick = onWithdraw; $("message").oninput = updateLen;
  try {
    S.cfg = await loadConfig(); S.chain = S.cfg.chain;
    S.viemChain = defineChain({ id: S.chain.id, name: S.chain.name, nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 },
      rpcUrls: { default: { http: S.chain.rpcs } } });
    $("netLabel").textContent = `· ${S.chain.name}`;
    const a = explorerAddress(S.chain, S.cfg.contract);
    $("contract").textContent = S.cfg.contract;
    if (a) $("contract").replaceChildren(Object.assign(document.createElement("a"), { href: a, target: "_blank", rel: "noopener", textContent: S.cfg.contract }));
    if (!isAddress(S.cfg.contract)) throw new Error("config.contract is not a valid address");
    await pickRpc();
    S.wcProjectId = await wcProjectId(S.cfg.raw);
    renderWallets();
    // A WalletConnect session from an earlier visit: restore it without a new QR code.
    if (S.wcProjectId && hadSession()) {
      try {
        const p = await wcClient();
        if (p.session) { $("walletSel").value = WC_ENTRY.info.uuid; S.picked = true; await useProvider(p); }
        else setSession(false);
      } catch (e) { status(`WalletConnect: ${e.message ?? e}`, "error"); }
    }
    await refresh();
    document.body.dataset.ready = "1";
  } catch (e) {
    status(`Page setup failed: ${e.message}`, "error");
    document.body.dataset.ready = "error";
  }
}
main();
