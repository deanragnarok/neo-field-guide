// Oracle price feed page: shows price, update time and pending/failed state from state() (read through
// config.rpc, so it works without a wallet), and lets the owner request a new price with a NEP-21 wallet
// (NeoLine, OneGate). Settings: config.json (or ?config=<file>): { network, contract, rpc, symbol? }; rpc is one URL
// or a list, and reads fail over between them (G181).
import { guardForks, NETWORKS, normHash, hashToAddress, isCancel, errorText, stackValue, walletScript, feeProbeTx, feeSummary, txStatus, pendingFrom, goneForGood, VALID_BLOCKS } from "./n3.js";
import { decodeState, feedStatus, codeText, requestInvocation, requestSigners, feedEvents } from "./pricefeed.js";

const $ = (id) => document.getElementById(id);
const S = { cfg: null, provider: null, account: null, owner: null, state: null, height: 0, busy: false, timer: null };
const status = (text, kind = "idle") => { $("status").textContent = text; $("status").dataset.state = kind; };

async function loadConfig() {
  const file = new URLSearchParams(location.search).get("config") || "config.json";
  if (!/^[\w.-]+\.json$/.test(file)) throw new Error("config must be a local .json file name");
  const cfg = await (await fetch(file, { cache: "no-store" })).json();
  const rpcs = [cfg.rpc].flat().filter(Boolean);   // "rpc": one URL or a list (G181)
  if (!rpcs.length) throw new Error("config.rpc is required (reads go through it)");
  return { ...cfg, rpcs, rpc: rpcs[0], contract: normHash(cfg.contract), network: Number(cfg.network) };
}

// One node, one call. A JSON-RPC error is the node's answer: thrown with { rpc: true } and not retried elsewhere.
/** One node; a node not upgraded for a past hardfork counts as not answering (G207). */
async function rpcAt(url, method, params) { return (S.guarded ??= guardForks(rpcRaw))(url, method, params); }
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
async function rpc(method, params) {
  const list = S.cfg.rpcs, start = S.rpcIndex ?? 0;
  let last;
  for (let k = 0; k < list.length; k++) {
    const i = (start + k) % list.length;
    try {
      const result = await rpcAt(list[i], method, params);
      if (i !== S.rpcIndex) { S.rpcIndex = i; S.cfg.rpc = list[i]; }
      return result;
    } catch (e) {
      if (e.rpc) { if (i !== S.rpcIndex) { S.rpcIndex = i; S.cfg.rpc = list[i]; } throw e; }
      last = e;
    }
  }
  throw new Error(`no RPC node answered (${list.map((u) => new URL(u, location.href).host).join(", ")}): ${last?.message ?? last}`);
}
async function call(operation) {
  const r = await rpc("invokefunction", [S.cfg.contract, operation, []]);
  if (r.state !== "HALT") throw new Error(`${operation}: ${r.state} ${r.exception ?? ""}`);
  return r.stack[0];
}

// ---------- reads ----------
async function refresh() {
  try {
    const [st, own, height] = await Promise.all([call("state"), call("owner"), rpc("getblockcount", [])]);
    S.state = decodeState(st); S.height = height;
    S.owner = own?.type === "Any" ? null : stackValue(own, "hash");   // owner() returns the UInt160 (stored order)
    const f = feedStatus(S.state, height);
    $("price").textContent = f.price ?? "–";
    $("feedState").textContent = f.text; $("feedState").dataset.kind = f.kind;
    $("updated").textContent = S.state.updated ? `block ${S.state.updated}${await blockTime(S.state.updated)}` : "never";
    $("lastCode").textContent = S.state.updated || S.state.lastCode ? codeText(S.state.lastCode) : "–";
    $("pending").textContent = S.state.pendingNonce > 0n ? `#${S.state.pendingNonce} since block ${S.state.pendingAt}` : "none";
    $("height").textContent = String(height - 1);
    $("owner").textContent = S.owner ? await hashToAddress(S.owner) : "–";
    await checkUnknown();
    updateOwnerBox(f);
    if (!$("ownerBox").hidden && f.canRequest && !S.busy) previewFee();
    return f;
  } catch (e) {
    status(`Couldn't read the contract: ${e.message}`, "error");
  }
}

const times = new Map();
async function blockTime(index) {
  if (!times.has(index)) {
    try { const h = await rpc("getblockheader", [index, true]); times.set(index, new Date(h.time)); } catch { return ""; }
  }
  return ` · ${times.get(index).toLocaleString()}`;
}

function updateOwnerBox(f = S.state && feedStatus(S.state, S.height)) {
  const isOwner = !!(S.account && S.owner && S.account === S.owner);
  $("ownerBox").hidden = !isOwner;
  const waiting = !!unknownTx() || !!S.pendingOwn?.length;
  $("request").disabled = !isOwner || S.busy || !S.netOk || !f?.canRequest || waiting;
  $("request").title = waiting ? "The outcome of the last request isn't known yet" : f && !f.canRequest ? f.text : "";
}

// ---------- wallet (NEP-21) ----------
function refreshProviderList() {
  $("providerSel").replaceChildren(...window.__neoProviders.map((p) =>
    Object.assign(document.createElement("option"), { textContent: `${p.name ?? "wallet"} ${p.version ?? ""}`.trim() })));
}
window.addEventListener("neo-providers-changed", refreshProviderList);

async function connect() {
  try {
    window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
    for (let i = 0; i < 10 && !window.__neoProviders.length; i++) await new Promise((r) => setTimeout(r, 150));
    const p = window.__neoProviders[Math.max(0, $("providerSel").selectedIndex)];
    if (!p) return status("No NEP-21 wallet found. Install NeoLine (≥ 5.8.1) or OneGate and reload.", "error");
    S.provider = p;
    p.on?.("networkchanged", onWalletChange);
    p.on?.("accountchanged", onWalletChange);
    await onWalletChange();
  } catch (e) { status(errorText(e), isCancel(e) ? "idle" : "error"); }
}

async function onWalletChange() {
  const p = S.provider;
  const accounts = await p.getAccounts();
  if (!accounts?.length) return status("The wallet shared no account.", "error");
  S.account = normHash(accounts[0].hash);   // NeoLine: no 0x (G101)
  $("account").textContent = accounts[0].address ?? (await hashToAddress(S.account));
  S.netOk = Number(p.network) === S.cfg.network;
  if (!S.netOk) status(`Wallet is on ${NETWORKS[p.network] ?? "network " + p.network}; switch it to ${NETWORKS[S.cfg.network] ?? "network " + S.cfg.network}.`, "error");
  else if (unknownTx()) status(unknownText(unknownTx()), "unknown");
  else status(S.account === S.owner ? "Connected as the owner." : "Connected. Only the owner can request a price.", "ok");
  if (S.netOk) await checkUnknown();
  updateOwnerBox();
  if (!$("ownerBox").hidden && !$("request").disabled) previewFee();
}

// ---------- fee preview before the wallet opens (G182) ----------
// System fee: a test run (invokescript) of the wallet's exact script with the owner as CalledByEntry signer; for
// requestPrice it includes the oracle request price and gasForResponse, which the Oracle contract charges as system
// fee. Network fee: calculatenetworkfee on the same script with a stand-in single-signature signer, because NEP-21
// doesn't give the page the account's verification script. A FAULTing test run means the tx would FAULT and still
// cost its fees: the page doesn't send it.
async function feeFor(invocations, signers) {
  const scripts = [];
  for (const inv of invocations) scripts.push((await rpc("invokefunction", [inv.hash, inv.operation, inv.args ?? []])).script);
  const script = walletScript(scripts, invocations);
  const [test, nf] = await Promise.all([rpc("invokescript", [script, signers]), rpc("calculatenetworkfee", [feeProbeTx(script)])]);
  return feeSummary(test, nf.networkfee);
}

let feeSeq = 0;
function showFee(f, seq) {
  if (seq !== feeSeq) return;
  const out = $("fee");
  out.textContent = f.text; out.dataset.state = f.ok ? "ok" : "error";
  out.dataset.system = String(f.system); out.dataset.network = String(f.network);
}
async function previewFee() {
  const seq = ++feeSeq;
  try { showFee(await feeFor([requestInvocation(S.cfg.contract)], requestSigners(S.account)), seq); }
  catch (e) {
    if (seq !== feeSeq) return;
    const out = $("fee");
    out.textContent = `No fee preview (${errorText(e)}).`; out.dataset.state = "error";
    delete out.dataset.system; delete out.dataset.network;
  }
}

// ---------- a request whose outcome isn't known (G181, G177) ----------
// If no node shows the app log after sending, or the wallet's answer is lost, the tx may still land. The page keeps a
// hint (in memory and in localStorage, so a reload still knows), but storage is shared with every other site on the
// same origin (a NeoFS gateway serves many sites from one origin, G177): it may have been deleted or forged. So the
// chain decides, every time: the hinted tx on every node in config.rpc, every node's mempool for a transaction from
// this account (blocks Request whatever storage says), and the contract's own state() (a request that landed shows
// up as a new pending nonce, update or result code). A hint can only make the page more careful.
const MAX_LIFETIME = 5760;                // blocks: the network's MaxValidUntilBlockIncrement
const NO_TXID_GRACE_MS = 5 * 60 * 1000;   // a lost answer without txid: time for the tx to reach a node
const unknownKey = () => `n3-oracle-pricefeed:${S.cfg.network}:${S.cfg.contract}:unknown`;
function storedUnknown() {
  try {
    const u = JSON.parse(localStorage.getItem(unknownKey()) ?? "null");
    return u && typeof u === "object" && (u.txid === null || /^0x[0-9a-f]{64}$/.test(u.txid)) ? u : null;
  } catch { return null; }
}
function unknownTx() { return S.unknown ?? storedUnknown(); }
function setUnknown(u) {
  S.unknown = u;
  try { u ? localStorage.setItem(unknownKey(), JSON.stringify(u)) : localStorage.removeItem(unknownKey()); } catch { /* private mode */ }
}
const unknownText = (u) => u.txid
  ? `Outcome unknown: don't send again until the tx's ValidUntilBlock${u.vub ? ` (${u.vub})` : ""} has passed; tx ${u.txid}`
  : "Outcome unknown: the wallet gave no transaction id, but it may have sent the request. Don't send again; the page is watching the chain for it.";
const snapOf = (st) => st && { pendingNonce: String(st.pendingNonce), updated: st.updated, lastCode: st.lastCode };
const pendingText = (txs) => `A transaction from your account is still waiting for a block (${txs.map((t) => t.slice(0, 12) + "…").join(", ")}). Don't send again; wait for it.`;

async function checkUnknown() {
  S.pendingOwn = []; let poolsRead = false;
  if (S.account) {
    try { ({ txids: S.pendingOwn, complete: poolsRead } = await pendingFrom(S.cfg.rpcs, await hashToAddress(S.account), rpcAt)); } catch { /* no node: hints decide */ }
  }
  S.poolsRead = poolsRead;
  const u = unknownTx();
  if (!u) { if (S.pendingOwn.length && !S.busy) status(pendingText(S.pendingOwn), "unknown"); return; }
  const done = (text, kind) => { setUnknown(null); if (!S.busy) status(text, kind); };
  if (u.txid) {
    const st = await txStatus(S.cfg.rpcs, u.txid, rpcAt);
    if (st.log) {
      const ex = st.log.executions?.[0] ?? st.log;
      if (ex.vmstate !== "HALT") return done(`Tx ${u.txid} is on chain but failed (${ex.vmstate} ${ex.exception ?? ""}); the fee was still spent.`, "error");
      if (!feedEvents(st.log, S.cfg.contract).some((e) => e.name === "Requested")) { setUnknown(null); return checkUnknown(); }   // not a request to this contract: a forged hint
      return done(`Tx ${u.txid} is on chain (HALT); the request state is shown above.`, "ok");
    }
    if (!u.vub && st.validuntilblock) { u.vub = st.validuntilblock; setUnknown(u); }
    // Only nodes that already have block u.vub and don't know the tx prove it; a node behind or down doesn't (G216).
    // No node ever showed its ValidUntilBlock: count the maximum, the wallet may have ignored the one asked for.
    const last = u.vub ?? (Number.isInteger(u.height) ? u.height + MAX_LIFETIME : null);
    if (st.state === "absent" && await goneForGood(S.cfg.rpcs, u.txid, last, rpcAt))
      return done(`Tx ${u.txid} was not included by its last valid block (${last}); it never will be. You can request again.`, "idle");
  }
  const was = u.snap, now = snapOf(S.state);
  if (was && now && (was.pendingNonce !== now.pendingNonce || was.updated !== now.updated || was.lastCode !== now.lastCode))
    return done(`Your earlier request went through: the contract's state changed since it was sent (${S.state.pendingNonce > 0n ? `request #${S.state.pendingNonce} pending` : "answered"}; shown above).`, "ok");
  if (!u.txid && poolsRead && !S.pendingOwn.length && Date.now() - Number(u.time ?? 0) > NO_TXID_GRACE_MS)
    return done("No transaction from your account is waiting on any node, and the contract's state is shown above (its last request, answer and result). If it shows no new request, you can request again.", "idle");
  if (!S.busy) status(S.pendingOwn.length ? pendingText(S.pendingOwn) : unknownText(u), "unknown");
}

// ---------- owner: request a price ----------
async function request() {
  if (S.busy) return;
  S.busy = true; updateOwnerBox();
  try {
    const f = await refresh();                 // re-check pending state just before asking the wallet
    if (!f?.canRequest) return status(f?.text ?? "Can't request now.", "error");
    if (unknownTx()) return status(unknownText(unknownTx()), "unknown");
    if (S.pendingOwn?.length) return status(pendingText(S.pendingOwn), "unknown");
    if (!S.poolsRead && !S.ackPools) {   // full blocks or a node down: an earlier request may be among the rest (G216)
      S.ackPools = true;
      return status("Couldn't look at every transaction that is waiting for a block. If you already sent a request and don't know how it ended, wait. Otherwise press Request again to go ahead.", "prior");
    }
    S.ackPools = false;
    let fee;
    try { fee = await feeFor([requestInvocation(S.cfg.contract)], requestSigners(S.account)); }
    catch (e) { return status(`Couldn't test-run the request (${errorText(e)}); not sending.`, "error"); }
    showFee(fee, ++feeSeq);
    if (!fee.ok) return status(fee.text, "error");
    status(`Confirm in your wallet. ${fee.text}`, "pending");
    const sentAt = { height: S.height, time: Date.now(), snap: snapOf(S.state) };
    let txid;
    try { txid = await S.provider.invoke([requestInvocation(S.cfg.contract)], requestSigners(S.account), { validUntilBlock: S.height + Number(S.cfg.validBlocks ?? VALID_BLOCKS) }); }
    catch (e) {
      // Cancelled or refused after a failing test run: nothing was sent. Anything else (a timeout, no answer) may
      // have come after the wallet sent it.
      if (isCancel(e) || /FAULT/i.test(`${e?.message} ${e?.data?.exception ?? ""}`)) throw e;
      setUnknown({ txid: null, vub: null, ...sentAt });
      return status(`${unknownText({ txid: null })} (${errorText(e)})`, "unknown");
    }
    setUnknown({ txid, vub: null, ...sentAt });
    status(`Sent ${txid}. Waiting for a block…`, "pending");
    const log = await appLog(txid, Number(S.cfg.waitSeconds ?? 60));
    if (!log) {
      let vub = null;
      try { vub = (await rpc("getrawtransaction", [txid, true])).validuntilblock; } catch { /* no node knows it (yet) */ }
      setUnknown({ ...unknownTx(), vub });
      return status(unknownText({ txid, vub }), "unknown");
    }
    setUnknown(null);
    const ex = log.executions?.[0] ?? log;
    if (ex.vmstate !== "HALT") return status(`Request failed on chain (${ex.vmstate} ${ex.exception ?? ""}); the fee was still spent. Tx ${txid}`, "error");
    const req = feedEvents(log, S.cfg.contract).find((e) => e.name === "Requested");
    if (!req) return status("HALT but no Requested event.", "error");
    const nonce = req.values[0];
    status(`Request #${nonce} accepted (tx ${txid}). Waiting for the oracle's answer…`, "pending");
    await refresh();
    for (let i = 0; i < 40; i++) {           // the answer comes in its own transaction, usually a few blocks later
      await new Promise((r) => setTimeout(r, 3000));
      const g = await refresh();
      if (S.state.pendingNonce !== nonce) {
        if (S.state.lastCode === 0 && S.state.updated) return status(`Done: request #${nonce} answered, price ${g.price}.`, "ok");
        if (S.state.pendingNonce === 0n) return status(`Request #${nonce} answered with an error: ${codeText(S.state.lastCode)}.`, "error");
        return status(`Request #${nonce} was replaced by #${S.state.pendingNonce}.`, "idle");
      }
    }
    status(`No answer to request #${nonce} yet. The oracle may be slow; a retry is possible after ${5} blocks.`, "error");
  } catch (e) {
    status(errorText(e), isCancel(e) ? "idle" : "error");
  } finally {
    S.busy = false; updateOwnerBox();
  }
}

async function appLog(txid, seconds) {   // asks every node in config.rpc (G181)
  for (let i = 0; i < seconds / 3; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const st = await txStatus(S.cfg.rpcs, txid, rpcAt);
    if (st.log) return st.log;
  }
  return null;
}

// ---------- start ----------
(async () => {
  try {
    S.cfg = await loadConfig();
    $("contract").textContent = S.cfg.contract;
    $("netLabel").textContent = NETWORKS[S.cfg.network] ?? `network ${S.cfg.network}`;
    if (S.cfg.symbol) $("pair").textContent = S.cfg.symbol;
  } catch (e) { status(`config: ${e.message}`, "error"); document.body.dataset.ready = "error"; return; }
  refreshProviderList();
  $("connect").onclick = connect;
  $("refresh").onclick = refresh;
  $("request").onclick = request;
  await refresh();
  S.timer = setInterval(() => { if (!S.busy) refresh(); }, 15000);   // the pending state changes on its own
  document.body.dataset.ready = "1";
})();
