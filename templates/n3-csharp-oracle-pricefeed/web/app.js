// Oracle price feed page: shows price, update time and pending/failed state from state() (read through
// config.rpc, so it works without a wallet), and lets the owner request a new price with a NEP-21 wallet
// (NeoLine, OneGate). Settings: config.json (or ?config=<file>): { network, contract, rpc, symbol? }; rpc is one URL
// or a list, and reads fail over between them (G181).
import { NETWORKS, normHash, hashToAddress, isCancel, errorText, stackValue, walletScript, feeProbeTx, feeSummary } from "./n3.js";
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

// Reads only (the wallet sends transactions). A node that refuses the connection, times out, answers 5xx or not
// with JSON is skipped for the next one in config.rpc, at any point in the session; the one that answered is kept
// (G181: public TestNet nodes drop out for minutes). A JSON-RPC error is the node's answer and is not retried.
async function rpc(method, params) {
  const list = S.cfg.rpcs, start = S.rpcIndex ?? 0;
  let last;
  for (let k = 0; k < list.length; k++) {
    const i = (start + k) % list.length;
    let body;
    try {
      const res = await fetch(list[i], { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: Date.now() + Math.random(), method, params }),   // unique ids: G70
        signal: AbortSignal.timeout(15000) });
      if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (e) { last = e; continue; }
    if (i !== S.rpcIndex) { S.rpcIndex = i; S.cfg.rpc = list[i]; }
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result;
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
  $("request").disabled = !isOwner || S.busy || !S.netOk || !f?.canRequest || !!unknownTx();
  $("request").title = unknownTx() ? "The outcome of the last request isn't known yet" : f && !f.canRequest ? f.text : "";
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

// ---------- a request whose outcome isn't known (G181) ----------
// If no node shows the app log after sending, the tx may still be in a block (or land later). The page keeps its
// hash (per network + contract, across reloads) and keeps Request disabled until a node shows the log, or the tx's
// ValidUntilBlock has passed with no log: only then can it never be included and a new request is safe.
const unknownKey = () => `n3-oracle-pricefeed:${S.cfg.network}:${S.cfg.contract}:unknown`;
function unknownTx() { try { return JSON.parse(localStorage.getItem(unknownKey()) ?? "null"); } catch { return null; } }
function setUnknown(u) { try { u ? localStorage.setItem(unknownKey(), JSON.stringify(u)) : localStorage.removeItem(unknownKey()); } catch { /* private mode */ } }
const unknownText = (u) => `Outcome unknown: don't send again until the tx's ValidUntilBlock${u.vub ? ` (${u.vub})` : ""} has passed; tx ${u.txid}`;

async function checkUnknown() {
  const u = unknownTx();
  if (!u) return;
  let log = null;
  try { log = await rpc("getapplicationlog", [u.txid]); } catch { /* unknown tx or no node */ }
  if (log) {
    setUnknown(null);
    const ex = log.executions?.[0] ?? log;
    if (!S.busy) status(ex.vmstate === "HALT" ? `Tx ${u.txid} is on chain (HALT); the request state is shown above.`
      : `Tx ${u.txid} is on chain but failed (${ex.vmstate} ${ex.exception ?? ""}); the fee was still spent.`, ex.vmstate === "HALT" ? "ok" : "error");
    return;
  }
  if (!u.vub) {
    try { u.vub = (await rpc("getrawtransaction", [u.txid, true])).validuntilblock; setUnknown(u); } catch { /* not known to the node */ }
  }
  // getblockcount = index of the next block, so block u.vub is persisted when S.height > u.vub.
  if (u.vub && S.height > u.vub) {
    try { log = await rpc("getapplicationlog", [u.txid]); } catch { log = null; }
    if (!log) { setUnknown(null); if (!S.busy) status(`Tx ${u.txid} was not included by its ValidUntilBlock (${u.vub}); it never will be. You can request again.`, "idle"); return; }
  }
  if (!S.busy) status(unknownText(u), "unknown");
}

// ---------- owner: request a price ----------
async function request() {
  if (S.busy) return;
  S.busy = true; updateOwnerBox();
  try {
    const f = await refresh();                 // re-check pending state just before asking the wallet
    if (!f?.canRequest) return status(f?.text ?? "Can't request now.", "error");
    if (unknownTx()) return status(unknownText(unknownTx()), "unknown");
    let fee;
    try { fee = await feeFor([requestInvocation(S.cfg.contract)], requestSigners(S.account)); }
    catch (e) { return status(`Couldn't test-run the request (${errorText(e)}); not sending.`, "error"); }
    showFee(fee, ++feeSeq);
    if (!fee.ok) return status(fee.text, "error");
    status(`Confirm in your wallet. ${fee.text}`, "pending");
    const txid = await S.provider.invoke([requestInvocation(S.cfg.contract)], requestSigners(S.account));
    status(`Sent ${txid}. Waiting for a block…`, "pending");
    const log = await appLog(txid, 60);
    if (!log) {
      let vub = null;
      try { vub = (await rpc("getrawtransaction", [txid, true])).validuntilblock; } catch { /* no node knows it (yet) */ }
      setUnknown({ txid, vub });
      return status(unknownText({ txid, vub }), "unknown");
    }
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

async function appLog(txid, seconds) {
  for (let i = 0; i < seconds / 3; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try { const l = await rpc("getapplicationlog", [txid]); if (l) return l; } catch { /* not in a block yet */ }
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
