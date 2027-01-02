// NEP-17 token page: NEP-21 wallet (NeoLine, OneGate, …) or WalletConnect (Neon Wallet on a phone or a
// desktop), token info, balance, transfer with abortOnFail, confirmation from the application log, transfer
// list. Settings come from config.json (or ?config=<file>).
import { WcWallet, wcProjectId, hadSession, qrSvg } from "./walletconnect.js";
import { guardForks,
  NETWORKS, normHash, hashToAddress, toHash, parseAmount, formatAmount, stackValue,
  transferInvocation, transferSigners, isCancel, errorText, transferEvents, checkTransfer,
  GAS_HASH, historyEntries, dedupeTransfers, transferKind, feeTransaction, formatTime,
  nnsFor, nnsName, nnsResolveInvocation, nnsAddressFrom, nameSendCheck, reverseHash, recipientKind, contractEvents,
  walletScript, feeProbeTx, feeSummary,
  txStatus, pendingFrom, recentSends, hintLive, hintLimit, sameSend, goneForGood, priorSendVerdict, VALID_BLOCKS,
} from "./nep17.js";

const $ = (id) => document.getElementById(id);
// state.wallet: { kind: "nep21" | "walletconnect", name, call(inv), invoke(invocations, signers, options), appLog(txid) }
const state = { pairing: 0, picked: false, cfg: null, wallet: null, wc: null, wcProjectId: null, account: null, decimals: null, symbol: null, events: [] };

function setStatus(text, kind = "idle") {
  $("status").textContent = text;
  $("status").dataset.state = kind;
}

// ---------- config ----------
async function loadConfig() {
  const file = new URLSearchParams(location.search).get("config") || "config.json";
  if (!/^[\w.-]+\.json$/.test(file)) throw new Error("config must be a local .json file name");
  const cfg = await (await fetch(file, { cache: "no-store" })).json();
  cfg.contract = normHash(cfg.contract);
  cfg.network = Number(cfg.network);
  cfg.rpcs = [cfg.rpc].flat().filter(Boolean);   // "rpc": one URL or a list; the page fails over between them (G181)
  cfg.rpc = cfg.rpcs[0] ?? null;
  return cfg;
}

// ---------- wallet ----------
function refreshProviderList() {
  const sel = $("providerSel");
  const prev = sel.value;
  sel.innerHTML = "";
  window.__neoProviders.forEach((p, i) => {
    const opt = document.createElement("option");
    opt.value = `nep21:${i}`;
    opt.textContent = `${p.name ?? "wallet"} ${p.version ?? ""}`.trim();
    sel.appendChild(opt);
  });
  if (state.wcProjectId) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: "wc", textContent: "WalletConnect (Neon Wallet, phone or desktop)" }));
  }
  // Keep the user's pick; otherwise a browser wallet that announces late goes first, WalletConnect last.
  if (state.picked && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
}
window.addEventListener("neo-providers-changed", refreshProviderList);

async function discover() {
  // Ask wallets that loaded before our listener to announce themselves, then give them a moment.
  window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
  for (let i = 0; i < 10 && !window.__neoProviders.length; i++) await new Promise((r) => setTimeout(r, 150));
  return window.__neoProviders;
}

async function connect() {
  try {
    if ($("providerSel").value === "wc") return await connectWc();
    const list = await discover();
    if (!list.length) {
      if (state.wcProjectId) { refreshProviderList(); $("providerSel").value = "wc"; return await connectWc(); }
      return setStatus("No NEP-21 wallet found. Install NeoLine (≥ 5.8.1) or OneGate and reload.", "error");
    }
    refreshProviderList();
    const i = Number(($("providerSel").value.match(/^nep21:(\d+)$/) ?? [, 0])[1]);
    const p = list[i] ?? list[0];
    if (!(p.compatibility ?? []).includes("NEP-21")) return setStatus(`${p.name} doesn't say it supports NEP-21.`, "error");
    await dropWallet();
    state.wallet = nep21Wallet(p);
    p.on?.("networkchanged", () => state.wallet?.provider === p && onWalletChange());
    p.on?.("accountchanged", () => state.wallet?.provider === p && onWalletChange());
    await onWalletChange();
  } catch (e) {
    setStatus(errorText(e), isCancel(e) ? "idle" : "error");
  }
}

function nep21Wallet(p) {
  return {
    kind: "nep21", provider: p, name: p.name ?? "wallet",
    async account() {
      const accounts = await p.getAccounts();
      if (!accounts?.length) throw new Error("The wallet shared no account.");
      const hash = normHash(accounts[0].hash);   // NeoLine gives it without 0x (G101)
      return { hash, address: accounts[0].address ?? (await hashToAddress(hash)), label: accounts[0].label };
    },
    async checkNetwork(magic) {
      return Number(p.network) === Number(magic) ? { ok: true }
        : { ok: false, text: `Wallet is on ${NETWORKS[p.network] ?? "network " + p.network}; switch it to ${NETWORKS[magic] ?? "network " + magic}.` };
    },
    call: (inv) => p.call(inv),
    invoke: (invocations, signers, options) => (options ? p.invoke(invocations, signers, options) : p.invoke(invocations, signers)),
    appLog: (txid) => p.getApplicationLog(txid),
  };
}

// ---------- WalletConnect ----------
// Reads and app logs go through config.rpc (the wallet only signs); the wallet's own node may differ.
function wcWallet(wc) {
  return {
    kind: "walletconnect", wc, get name() { return wc.name; },
    account: () => wc.account(),
    checkNetwork: (magic) => wc.checkNetwork(magic),
    call: (inv) => rpcCall("invokefunction", [inv.hash, inv.operation, inv.args ?? []]),
    invoke: (invocations, signers) => wc.invoke(invocations, signers),   // no lifetime option: the wallet picks it (G216)
    appLog: (txid) => rpcCall("getapplicationlog", [txid]),
  };
}

async function wcClient() {
  if (!state.cfg.rpc) throw new Error("WalletConnect needs an rpc in config.json (reads go through it).");
  if (!state.wc) {
    state.wc = await WcWallet.create({ projectId: state.wcProjectId, cfg: state.cfg });
    state.wc.onDisconnect(() => {
      if (state.wallet?.kind !== "walletconnect") return;
      resetWallet();
      setStatus("The wallet ended the WalletConnect session.", "idle");
    });
  }
  return state.wc;
}

async function connectWc() {
  const wc = await wcClient();
  await dropWallet();
  if (!(await wc.restore())) {
    const mine = ++state.pairing;
    setStatus("Scan the QR code with Neon Wallet (or another WalletConnect N3 wallet) and approve.", "pending");
    try {
      await wc.pair(async (uri) => {
        $("wcUri").value = uri;
        $("wcCopy").textContent = "Copy link";
        $("wcQr").innerHTML = await qrSvg(uri);   // SVG made by the bundled QR library from the URI only
        $("wcBox").hidden = false;
      });
    } catch (e) {
      if (mine !== state.pairing) return;      // cancelled or replaced: ignore the old proposal's error
      throw e;
    } finally {
      if (mine === state.pairing) $("wcBox").hidden = true;
    }
    if (mine !== state.pairing) { await wc.disconnect().catch(() => {}); return; }   // approved after Cancel
  }
  state.wallet = wcWallet(wc);
  await onWalletChange();
}

async function dropWallet() {
  if (state.wallet?.kind === "walletconnect") await state.wallet.wc.disconnect().catch(() => {});
  resetWallet();
}

function resetWallet() {
  state.wallet = null; state.account = null;
  $("account").textContent = "";
  $("send").disabled = true; $("refresh").disabled = true;
  $("disconnect").hidden = true;
  $("account").dataset.kind = "";
}

async function disconnect() {
  await dropWallet();
  setStatus("Disconnected.", "idle");
}

async function onWalletChange() {
  const w = state.wallet;
  if (!w) return;
  let acc;
  try { acc = await w.account(); } catch (e) { return setStatus(e.message, "error"); }
  state.account = acc.hash;
  $("account").textContent = `${acc.label ? acc.label + " · " : ""}${acc.address}${w.kind === "walletconnect" ? ` · ${w.name} via WalletConnect` : ""}`;
  $("account").dataset.kind = w.kind;
  $("disconnect").hidden = w.kind !== "walletconnect";
  // Network guard: refuse to act on another network than the contract's.
  const net = await w.checkNetwork(state.cfg.network);
  if (!net.ok) {
    $("send").disabled = true;
    return setStatus(net.text, "error");
  }
  $("send").disabled = false;
  $("refresh").disabled = false;
  setStatus("Connected.", "ok");
  await refreshToken();
  await loadHistory();
}

// ---------- reads (provider.call = test invoke, no signers) ----------
async function read(operation, args = []) {
  const r = await state.wallet.call({ hash: state.cfg.contract, operation, args });
  if (r?.state !== "HALT") throw new Error(`${operation}: ${r?.state} ${r?.exception ?? ""}`);
  return r.stack?.[0];
}

const asInt = (item) => (item?.type === "ByteString" ? stackValue(item, "int") : stackValue(item)); // older devpacks: G67

async function refreshToken() {
  try {
    state.symbol = stackValue(await read("symbol"));
    state.decimals = Number(stackValue(await read("decimals")));
    const supply = asInt(await read("totalSupply"));
    const bal = asInt(await read("balanceOf", [{ type: "Hash160", value: state.account }]));
    $("tokenName").textContent = state.symbol;
    $("symbol").textContent = state.symbol;
    $("decimals").textContent = state.decimals;
    $("supply").textContent = formatAmount(supply, state.decimals);
    $("balance").textContent = `${formatAmount(bal, state.decimals)} ${state.symbol}`;
    $("balance").dataset.raw = bal.toString();
  } catch (e) {
    setStatus(`Reading the token failed: ${errorText(e)}`, "error");
  }
}

// ---------- NNS names in the To field ----------
// resolve(name, TXT) is read through config.rpc when set, else through the wallet's test invoke.
async function resolveName(name) {
  const nns = nnsFor(state.cfg);
  if (!nns) throw new Error("Names (NNS) work on MainNet/TestNet; set config.nns for another network.");
  const inv = nnsResolveInvocation(nns, name);
  if (!state.cfg.rpc && !state.wallet) throw new Error("Connect a wallet to look up names.");
  const r = state.cfg.rpc ? await rpcCall("invokefunction", [inv.hash, inv.operation, inv.args])
                          : await state.wallet.call(inv);
  return nnsAddressFrom(r, name);
}

/** Address/hash/name in the To field → display-order hash. Names are resolved now, every time (records change). */
async function recipient(input) {
  const name = nnsName(input);
  if (!name) return { hash: await toHash(input) };
  const r = await resolveName(name);
  return { hash: r.hash, name, address: r.address };
}

/** Is the recipient a contract? Asks the chain (getcontractstate) for the hash and its byte-reversed form.
 *  null when the page has no RPC to ask (config.rpc unset). */
async function inspectRecipient(hash) {
  if (!state.cfg.rpc) return null;
  const st = (h) => rpcCall("getcontractstate", [h]).catch((e) => { if (/unknown contract/i.test(e.message)) return null; throw e; });
  const [a, b] = await Promise.all([st(hash), st(reverseHash(hash))]);
  return recipientKind(hash, a, b);
}

const kindText = (k) => !k ? "" : k.kind === "contract"
  ? `Contract ${k.name} (${k.hash}): after sending, the page checks that it emitted an event of its own.`
  : k.kind === "account" ? "Plain account (no contract deployed there)."
  : `No contract here, but the byte-reversed hash is the contract ${k.name} (${k.hash}). This looks like the wrong byte order: not sending.`;

async function previewTo() {
  const out = $("toResolved");
  out.textContent = ""; out.dataset.state = "";
  state.shown = null; state.toHash = null;
  const input = $("to").value;
  if (!input.trim()) return;
  let name;
  try { name = nnsName(input); } catch (e) { out.textContent = e.message; out.dataset.state = "error"; return; }
  out.textContent = name ? `Looking up ${name}…` : "Checking the recipient…";
  try {
    const r = await recipient(input);
    const k = await inspectRecipient(r.hash);
    if ($("to").value !== input) return;          // the field changed meanwhile
    out.textContent = [name ? `${name} → ${r.address} (its NNS address record)` : "", kindText(k)].filter(Boolean).join(" ");
    out.dataset.state = k?.kind === "reversed" ? "error" : "ok";
    out.dataset.kind = k?.kind ?? "";
    if (name) state.shown = { name, address: r.address };   // what the user saw; send() compares (G145)
    state.toHash = k?.kind === "reversed" ? null : r.hash;
    previewFee();
  } catch (e) { out.textContent = e.message; out.dataset.state = "error"; state.toHash = null; }
}

// ---------- fee preview (G182) ----------
// System fee: a test run of the wallet's exact script with the real signer (invokescript; CheckWitness passes in a
// test run). Network fee: calculatenetworkfee on the same script with a stand-in single-signature signer, because
// NEP-21 doesn't give the page the account's verification script. Needs config.rpc.
async function feeFor(invocations, signers) {
  const scripts = [];
  const rpcArgs = (args) => (args ?? []).map((a) => (a.type === "Any" ? { type: "Any" } : a));
  for (const inv of invocations) scripts.push((await rpcCall("invokefunction", [inv.hash, inv.operation, rpcArgs(inv.args)])).script);
  const script = walletScript(scripts, invocations);
  const [test, nf] = await Promise.all([rpcCall("invokescript", [script, signers]), rpcCall("calculatenetworkfee", [feeProbeTx(script)])]);
  return feeSummary(test, nf.networkfee);
}

let feeSeq = 0;
async function previewFee() {
  const out = $("fee"), seq = ++feeSeq;
  out.textContent = ""; out.dataset.state = ""; delete out.dataset.system; delete out.dataset.network;
  if (!state.wallet || state.decimals === null || !state.toHash) return;
  if (!state.cfg.rpc) { out.textContent = "Your wallet shows the fee before you sign (set config.rpc to preview it here)."; return; }
  let raw;
  try { raw = parseAmount($("amount").value, state.decimals); if (BigInt(raw) <= 0n) return; } catch (_) { return; }
  try {
    const f = await feeFor([transferInvocation(state.cfg.contract, state.account, state.toHash, raw)], transferSigners(state.account));
    if (seq !== feeSeq) return;                      // the form changed meanwhile
    out.textContent = f.text; out.dataset.state = f.ok ? "ok" : "error";
    out.dataset.system = String(f.system); out.dataset.network = String(f.network);
  } catch (e) { if (seq === feeSeq) out.textContent = `No fee preview (${errorText(e)}); your wallet shows the fee.`; }
}

// ---------- transfer ----------
async function send(ev) {
  ev.preventDefault();
  if (!state.wallet || state.decimals === null) return;
  let to, raw, rcpt;
  try {
    rcpt = await recipient($("to").value);
    to = rcpt.hash;
    // Names are resolved again here. Send only to the address the user was shown: if there was no preview yet, or
    // the record changed since, show the address now and stop; pressing Send again goes ahead (G145, nameSendCheck).
    const stop = nameSendCheck(state.shown, rcpt);
    if (stop) {
      const was = state.shown?.name === rcpt.name ? state.shown.address : null;
      state.shown = { name: rcpt.name, address: rcpt.address };
      $("toResolved").textContent = `${rcpt.name} → ${rcpt.address} (its NNS address record${was ? `, changed: it was ${was}` : ""})`;
      $("toResolved").dataset.state = "ok";
      throw new Error(stop);
    }
    raw = parseAmount($("amount").value, state.decimals);
    if (BigInt(raw) <= 0n) throw new Error("amount must be more than 0");
    rcpt.kind = await inspectRecipient(to);
    if (rcpt.kind?.kind === "reversed") throw new Error(kindText(rcpt.kind));
  } catch (e) { return setStatus(e.message, "error"); }

  $("send").disabled = true;
  let txid = null, sentAt = null;
  try {
    // Ask the chain whether this exact transfer was already sent (an earlier answer may have been lost) before the
    // wallet opens; storage is only a hint (G181, G177).
    setStatus("Checking the chain for an earlier send of this…", "pending");
    const prior = await priorCheck(to, raw);
    const ackKey = `${to}|${raw}|${prior.kind}|${prior.txid ?? ""}`;
    if (prior.kind === "pending" || prior.kind === "unknown") { state.ack = null; return setStatus(prior.text, "unknown"); }
    if (["sent", "unchecked", "traceless", "busy"].includes(prior.kind)) {
      if (state.ack !== ackKey) { state.ack = ackKey; return setStatus(prior.text, "prior"); }
    }
    state.ack = null;
    sentAt = await chainHeight();
    const validBlocks = Number(state.cfg.validBlocks ?? VALID_BLOCKS);   // config.validBlocks: more for slow signers
    const limit = state.wallet.kind === "nep21" && sentAt !== null ? ` Approve within about ${Math.max(1, Math.floor(validBlocks * 3 / 60))} min, or it is refused.` : "";
    const gone = prior.gone ? `Your earlier send (tx ${prior.gone}) ran out of time and can't go through any more. ` : "";
    setStatus(gone + (rcpt.name ? `Waiting for the wallet… (to ${rcpt.name} = ${rcpt.address}; check the wallet shows this address)` : "Waiting for the wallet…") + limit, "pending");
    // NEP-21 call() takes no signers, so a witness-checking transfer can't be test-invoked here;
    // abortOnFail makes the tx FAULT instead of HALTing with `false` (G30). Same arguments for both wallet
    // kinds; walletconnect.js maps them (scriptHash, signer account as a hash, "Rules", G40).
    try {
      txid = await state.wallet.invoke(
        [transferInvocation(state.cfg.contract, state.account, to, raw)],
        transferSigners(state.account),
        sentAt === null ? undefined : { validUntilBlock: sentAt + validBlocks },   // a short lifetime (G216)
      );
    } catch (e) {
      // Cancelled, or refused after a failing test run: nothing was sent. Anything else (a timeout, a dropped
      // WalletConnect session, no code at all) may have come after the wallet sent it: outcome unknown.
      if (isCancel(e) || /FAULT/i.test(`${e?.message} ${e?.data?.exception ?? ""}`)) throw e;
      addHint({ txid: null, to, amount: String(raw), height: sentAt, time: Date.now(), known: prior.known });
      return setStatus(`Outcome unknown: the wallet gave no transaction id (${errorText(e)}). It may have sent the transfer anyway. Don't send again: press Send to check the chain for it first.`, "unknown");
    }
    addHint({ txid, to, amount: String(raw), height: sentAt, time: Date.now(), known: prior.known });
    setStatus(`Sent ${txid}. Waiting for a block…`, "pending");
    const appLog = await waitForAppLog(txid);
    if (!appLog) {
      const vub = allHints().find((h) => h.txid === txid)?.vub;
      return setStatus(`Outcome unknown: no node has the application log for ${txid} after ${waitSeconds()} s. Don't send again: it may still be included${vub ? `, until block ${vub}` : ""}. Press Send later to check the chain again; the page lets you send again once that can't happen any more.`, "unknown");
    }
    dropHint(txid);
    const res = checkTransfer(appLog, state.cfg.contract, state.account, to, raw);
    if (!res.ok) return setStatus(`Transfer failed: ${res.reason}`, "error");
    for (const t of transferEvents(appLog, state.cfg.contract)) addEvent({ ...t, asset: state.cfg.contract, txid, time: new Date() });
    rememberSent(txid);
    const done = `Done: sent ${formatAmount(raw, state.decimals)} ${state.symbol}${rcpt.name ? ` to ${rcpt.name} (${rcpt.address})` : ""}. Tx ${txid}`;
    if (rcpt.kind?.kind === "contract") {
      // a token's own Transfer doesn't count when you send the token to its own contract
      const evs = contractEvents(appLog, to).filter((e) => !(e === "Transfer" && normHash(to) === normHash(state.cfg.contract)));
      setStatus(evs.length ? `${done}. ${rcpt.kind.name} emitted ${evs.join(", ")}.`
        : `${done}. Warning: ${rcpt.kind.name} emitted no event of its own; check it accepted the payment.`, evs.length ? "ok" : "error");
    } else setStatus(done, "ok");
    $("amount").value = "";
    previewFee();
    await refreshToken();
  } catch (e) {
    setStatus(errorText(e), isCancel(e) ? "idle" : "error");
  } finally {
    $("send").disabled = false;
  }
}

// config.waitSeconds (default 60): how long to wait for the app log before saying "outcome unknown". Asks the
// wallet and, with config.rpc, every node in the list (G181).
const waitSeconds = () => Number(state.cfg.waitSeconds ?? 60);
async function waitForAppLog(txid) {
  for (let i = 0; i < Math.ceil(waitSeconds() / 3); i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try { const log = await state.wallet.appLog(txid); if (log) return log; } catch (_) { /* not in a block yet */ }
    if (state.cfg.rpcs.length) {
      const st = await txStatus(state.cfg.rpcs, txid, rpcAt);
      if (st.log) return st.log;
      if (st.validuntilblock) noteLifetime(txid, st.validuntilblock);
    }
  }
  return null;
}

// ---------- an earlier send whose outcome isn't known (G181, G177) ----------
// Hints: sends whose answer was lost, kept in memory and in localStorage (so a reload still knows). Storage is shared
// with every other site on the same origin (a NeoFS gateway serves many sites from one origin, G177), so it may have
// been deleted or forged: priorCheck asks the chain every time, and a hint can only make the page more careful.
const hintKey = () => `n3-dapp-nep17:unknown:${state.cfg.network}:${state.cfg.contract}:${state.account}`;
function storedHints() {
  try { const v = JSON.parse(localStorage.getItem(hintKey()) ?? "[]"); return Array.isArray(v) ? v.filter((h) => h && typeof h === "object") : []; }
  catch { return []; }
}
function saveHints(list) { try { localStorage.setItem(hintKey(), JSON.stringify(list.slice(0, 20))); } catch { /* private mode */ } }
function allHints() {
  const seen = new Set(), out = [];
  for (const h of [...(state.hints ?? []), ...storedHints()]) {
    const k = `${h.txid}|${h.to}|${h.amount}|${h.height}`;
    if (!seen.has(k)) { seen.add(k); out.push(h); }
  }
  return out;
}
function addHint(h) { state.hints = [h, ...(state.hints ?? [])]; saveHints([h, ...storedHints()]); }
const sameHint = (a, b) => a.txid === b.txid && a.to === b.to && String(a.amount) === String(b.amount) && a.height === b.height;
function dropHint(match) {   // a txid, or a hint object
  const keep = (h) => (typeof match === "string" ? h.txid !== match : !sameHint(h, match));
  state.hints = (state.hints ?? []).filter(keep); saveHints(storedHints().filter(keep));
}
/** Keep the transaction's real last valid block, read from a node, with its hint. */
function noteLifetime(txid, vub) {
  const set = (h) => (h.txid === txid ? { ...h, vub } : h);
  state.hints = (state.hints ?? []).map(set); saveHints(storedHints().map(set));
}
async function chainHeight() {
  if (!state.cfg.rpcs.length) return null;
  try { return await rpcCall("getblockcount", []); } catch { return null; }
}

async function priorCheck(to, raw) {
  const cfg = state.cfg, address = await hashToAddress(state.account), toAddress = await hashToAddress(to);
  const amount = `${formatAmount(raw, state.decimals)} ${state.symbol}`;
  let height = null, maxIncrement = null, msPerBlock = 3000, window = 24 * 3600 * 1000;
  if (cfg.rpcs.length) {
    try {
      const v = await rpcCall("getversion", []);
      height = await rpcCall("getblockcount", []);
      maxIncrement = v.protocol.maxvaliduntilblockincrement;
      msPerBlock = v.protocol.msperblock;
      window = Math.max(window, maxIncrement * msPerBlock);
    } catch { /* no node: handled below */ }
  }
  let hints = allHints().filter((h) => sameSend(h, to, raw));
  if (!cfg.rpcs.length) {   // no node to ask: only the hints (set config.rpc for the chain check)
    return hints.some((h) => hintLive(h, to, raw, null, null)) ? { kind: "unknown", text: `Outcome unknown: an earlier send of ${amount} to ${toAddress} gave no answer. Don't send again; check your account in an explorer.` } : { kind: "clear" };
  }
  let gone = null;
  const open = [];
  for (const h of hints) {
    if (h.txid) {
      h.st = await txStatus(cfg.rpcs, h.txid, rpcAt);
      if (h.st.validuntilblock) { h.vub = h.st.validuntilblock; noteLifetime(h.txid, h.vub); }
      if (h.st.state === "fault" || (h.st.state === "halt" && !checkTransfer(h.st.log, cfg.contract, state.account, to, raw).ok)) { dropHint(h); continue; }
      if (h.st.state === "absent" && height !== null && !hintLive(h, to, raw, height, maxIncrement)
        && await goneForGood(cfg.rpcs, h.txid, hintLimit(h, height, maxIncrement) ?? height - 1, rpcAt)) { gone = h.txid; dropHint(h); continue; }
    } else if (!hintLive(h, to, raw, height, maxIncrement)) { dropHint(h); continue; }
    open.push(h);
  }
  hints = open;
  const { txids: pending, complete: poolsRead } = await pendingFrom(cfg.rpcs, address, rpcAt);
  const { sends, answered } = await recentSends(cfg.rpcs, address, cfg.contract, toAddress, raw, Date.now() - window, rpcAt);
  const v = { ...priorSendVerdict({ hints, pending, poolsRead, sends, answered, contract: cfg.contract, from: state.account, to, rawAmount: raw }), gone, known: answered ? sends.map((s) => s.txid) : undefined };
  const untilText = (h) => {
    const limit = hintLimit(h, height, maxIncrement);
    return limit === null ? "" : ` It can still land until block ${limit} (now ${height}${limit >= height ? `, about ${Math.ceil((limit - height + 1) * msPerBlock / 60000)} min` : ""}).`;
  };
  if (v.kind === "pending") v.text = `A transaction from your account is still waiting for a block (${v.txids.map(short).join(", ")}). Outcome unknown: don't send again. Wait a few seconds, then press Send to check again.`;
  if (v.kind === "unknown") {
    const h = v.hint;
    v.text = `Outcome unknown: an earlier send of ${amount} to ${toAddress} (${h.txid ? `tx ${h.txid}, ${h.st?.state === "pending" ? "still in the mempool" : "not in a block yet"}` : "the wallet gave no transaction id"}) may still land.${untilText(h)} Don't send again; press Send later to check again.`;
  }
  if (v.kind === "busy") v.text = `Couldn't look at every transaction that is waiting for a block (blocks are full, or a node didn't answer). If you already sent ${amount} to ${toAddress} and don't know how it ended, wait. Otherwise press Send again to go ahead.`;
  if (v.kind === "traceless") v.text = `The wallet gave no transaction id for an earlier send of ${amount} to ${toAddress}, and no node shows a trace of it. That isn't proof: if the wallet did send it, sending again pays twice.${untilText(v.hint)} Look at the recent transactions in your wallet first. If it isn't there, press Send again to go ahead.`;
  if (v.kind === "sent") {
    for (const h of hints) if (!h.txid || h.txid === v.txid) dropHint(h);   // that was it
    v.text = `Already sent: ${amount} to ${toAddress} went through in tx ${v.txid}${v.time ? ` (${formatTime(v.time)})` : ""}. ${v.poolsRead ? "" : "Not every waiting transaction could be looked at: if you sent it once more since then and don't know how that ended, wait. "}To send the same again, press Send again.`;
  }
  if (v.kind === "unchecked") v.text = `Couldn't check your recent transfers on chain (no node answered getnep17transfers). If an earlier send of ${amount} to ${toAddress} gave no answer, don't send again: check your account in an explorer. Press Send again to go ahead.`;
  return v;
}

// ---------- transfer list ----------
function addEvent(e) {
  state.events = dedupeTransfers([e, ...state.events]);
  renderEvents();
}

const short = (h) => h.slice(0, 12) + "…";

async function who(hash) {
  const addr = await hashToAddress(hash);
  return hash === state.account ? `you (${addr.slice(0, 6)}…)` : addr;
}

// One row: [when, from, to, amount, tx text, tx title]. Labels per kind (G111).
async function rowCells(e) {
  const kind = transferKind(e, state.account);
  const unsure = e.blockLevel === null && e.asset === GAS_HASH && (e.from === null || e.to === null); // not resolved
  let from = e.from === null ? "(mint)" : await who(e.from);
  let to = e.to === null ? "(burn)" : await who(e.to);
  let tx = e.txid ? short(e.txid) : "";
  let title = e.txid ?? "";
  if (kind === "self") to = `${to} · to yourself`;
  if (kind === "fee") {
    to = "(fees: system + network)";
    tx = e.feeTx ? `${short(e.feeTx)} (fee)` : `block ${e.block} (fee)`;
    title = e.feeTx ?? `fees burned in block ${e.block}; ${e.txid} is the block hash`;
  } else if (kind === "reward") {
    from = "(block reward / fee share)";
    tx = `block ${e.block}`; title = `block hash ${e.txid}`;
  } else if (kind === "block") {
    tx = `block ${e.block}`; title = `block hash ${e.txid}`;
  } else if (unsure) {
    if (e.from === null) from = "(mint or reward)"; else to = "(burn or fee)";
  }
  if (e.recovered) { tx += " (app log)"; title += " · not in the RPC's history; read from the application log"; }
  return [e.time ? formatTime(e.time) : "", from, to, formatAmount(e.amount, state.decimals ?? 0), tx, title];
}

async function renderEvents() {
  const shown = state.events.filter((e) => e.asset === undefined || e.asset === state.cfg.contract);
  const rows = await Promise.all(shown.map(async (e) => {
    const tr = document.createElement("tr");
    const cells = await rowCells(e);
    cells.slice(0, 5).forEach((v, i) => {
      const td = document.createElement("td"); td.textContent = v;
      if (i === 4 && cells[5]) td.title = cells[5];
      tr.appendChild(td);
    });
    tr.dataset.kind = transferKind(e, state.account);
    return tr;
  }));
  $("events").replaceChildren(...rows);
}

// Transactions sent from this page, kept per network/contract/account so a reload can still show them
// when the RPC's history leaves them out (G111).
const sentKey = () => `n3-dapp-nep17:${state.cfg.network}:${state.cfg.contract}:${state.account}`;
function sentTxs() { try { return JSON.parse(localStorage.getItem(sentKey()) ?? "[]"); } catch { return []; } }
function rememberSent(txid) {
  try { localStorage.setItem(sentKey(), JSON.stringify([txid, ...sentTxs().filter((t) => t !== txid)].slice(0, 50))); } catch { /* private mode */ }
}

// One node, one call. A JSON-RPC error is the node's answer: thrown with { rpc: true } and not retried elsewhere.
/** One node; a node not upgraded for a past hardfork counts as not answering (G207). */
async function rpcAt(url, method, params) { return (state.guarded ??= guardForks(rpcRaw))(url, method, params); }
async function rpcRaw(url, method, params) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now() + Math.random(), method, params }),   // unique ids: G70
    signal: AbortSignal.timeout(15000) });
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw Object.assign(new Error(`${method}: ${body.error.message}`), { rpc: true, code: body.error.code });
  return body.result;
}

// Reads only (the wallet sends transactions). A node that refuses the connection, times out, answers 5xx or not
// with JSON is skipped for the next one in config.rpc, at any point in the session; the one that answered is kept
// (G181: public TestNet nodes drop out for minutes). A JSON-RPC error is the node's answer and is not retried.
async function rpcCall(method, params) {
  const list = state.cfg.rpcs, start = state.rpcIndex ?? 0;
  let last;
  for (let k = 0; k < list.length; k++) {
    const i = (start + k) % list.length;
    try {
      const result = await rpcAt(list[i], method, params);
      if (i !== state.rpcIndex) { state.rpcIndex = i; state.cfg.rpc = list[i]; }
      return result;
    } catch (e) {
      if (e.rpc) { if (i !== state.rpcIndex) { state.rpcIndex = i; state.cfg.rpc = list[i]; } throw e; }
      last = e;
    }
  }
  throw new Error(`no RPC node answered (${list.map((u) => new URL(u).host).join(", ")}): ${last?.message ?? last}`);
}

// Optional history from an RPC node with the NEP-17 tracker (NeoGo nodes have it built in; C# nodes need
// the TokensTracker plugin). The wallet API has no event query, so without `rpc` only this session's
// transfers are listed. What nodes return differs (G111):
//  - NeoGo lists GAS burned for fees and block rewards as rows with no counterparty and the BLOCK hash as
//    "txhash"; the matching transaction is found from the block (sender + systemFee + networkFee).
//  - Some nodes leave transfers out (COZ testnet1 on 2026-12-03 returned no transaction-level transfers at
//    all). Every transaction this account sent shows up as a fee row or in local storage, so their app logs
//    are read and missing transfers of this token added, marked "(app log)". Incoming transfers from
//    others can't be recovered that way.
const MAX_LOOKUPS = 25;
async function loadHistory() {
  if (!state.cfg.rpc) { $("historyNote").textContent = "Transfers sent from this page (set rpc in config.json for history)."; return; }
  try {
    const address = await hashToAddress(state.account);
    const all = await historyEntries(await rpcCall("getnep17transfers", [address]), state.account, toHash);
    // 1. Block-level GAS rows (no counterparty): is "txhash" the block hash? Which tx paid the fee?
    const blocks = new Map();
    const taken = new Set();
    const ownTxs = [];
    for (const e of all.filter((x) => x.asset === GAS_HASH && (x.from === null || x.to === null)).slice(0, MAX_LOOKUPS)) {
      if (!blocks.has(e.block)) blocks.set(e.block, await rpcCall("getblock", [e.block, true]));
      const b = blocks.get(e.block);
      e.blockLevel = b.hash === e.txid;
      if (e.blockLevel && e.from === state.account) {
        e.feeTx = feeTransaction(b, address, e.amount, taken);
        if (e.feeTx) ownTxs.push({ txid: e.feeTx, time: e.time });
      }
    }
    // 2. Own transactions whose transfers of this token are missing from the history: read their app logs.
    const listed = new Set(all.filter((e) => e.asset === state.cfg.contract && !e.blockLevel).map((e) => e.txid));
    for (const txid of sentTxs()) if (!ownTxs.some((t) => t.txid === txid)) ownTxs.push({ txid, time: null });
    const recovered = [];
    for (const { txid, time } of ownTxs.slice(0, MAX_LOOKUPS)) {
      if (listed.has(txid) || state.events.some((e) => e.txid === txid && !e.recovered)) continue;
      let log;
      try { log = await rpcCall("getapplicationlog", [txid]); } catch { continue; }
      const when = time ?? await rpcCall("getrawtransaction", [txid, true]).then((t) => new Date(t.blocktime), () => null);
      for (const t of transferEvents(log, state.cfg.contract)) {
        if (t.from === state.account || t.to === state.account) {
          recovered.push({ ...t, asset: state.cfg.contract, txid, time: when, recovered: true, blockLevel: false });
        }
      }
    }
    state.events = dedupeTransfers([...all, ...recovered, ...state.events]);
    state.events.sort((a, b) => (b.time?.getTime() ?? 0) - (a.time?.getTime() ?? 0));
    await renderEvents();
    const host = new URL(state.cfg.rpc).host;
    $("historyNote").textContent = `History from ${host} (getnep17transfers) plus this session. Times in your time zone.`
      + (recovered.length ? ` ${recovered.length} transfer(s) the node left out were read from application logs (marked "app log").` : "");
  } catch (e) {
    $("historyNote").textContent = `History unavailable (${e.message}); showing this session's transfers only.`;
  }
}

// ---------- start ----------
(async () => {
  try {
    state.cfg = await loadConfig();
    $("contract").textContent = state.cfg.contract;
    $("netLabel").textContent = NETWORKS[state.cfg.network] ?? `network ${state.cfg.network}`;
    state.wcProjectId = await wcProjectId(state.cfg);
    refreshProviderList();
  } catch (e) { setStatus(`config: ${e.message}`, "error"); return; }
  $("connect").onclick = connect;
  $("providerSel").onchange = () => { state.picked = true; };
  $("refresh").onclick = async () => { await refreshToken(); await loadHistory(); };
  $("transferForm").onsubmit = send;
  $("to").addEventListener("change", previewTo);
  let feeTimer;
  $("amount").addEventListener("input", () => { clearTimeout(feeTimer); feeTimer = setTimeout(previewFee, 400); });
  $("disconnect").onclick = disconnect;
  $("wcCancel").onclick = () => { state.pairing++; $("wcBox").hidden = true; setStatus("Pairing cancelled.", "idle"); };
  $("wcCopy").onclick = () => navigator.clipboard?.writeText($("wcUri").value).then(() => { $("wcCopy").textContent = "Copied"; }, () => $("wcUri").select());
  // A WalletConnect session from an earlier visit: restore it without a new QR code.
  if (state.wcProjectId && hadSession()) {
    try {
      const wc = await wcClient();
      if (await wc.restore()) { $("providerSel").value = "wc"; state.picked = true; state.wallet = wcWallet(wc); await onWalletChange(); }
    } catch (e) { setStatus(`WalletConnect: ${errorText(e)}`, "error"); }
  }
  document.body.dataset.ready = "1";
})();
