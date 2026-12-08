// Oracle price feed page: shows price, update time and pending/failed state from state() (read through
// config.rpc, so it works without a wallet), and lets the owner request a new price with a NEP-21 wallet
// (NeoLine, OneGate). Settings: config.json (or ?config=<file>): { network, contract, rpc, symbol? }.
import { NETWORKS, normHash, hashToAddress, isCancel, errorText, stackValue } from "./n3.js";
import { decodeState, feedStatus, codeText, requestInvocation, requestSigners, feedEvents } from "./pricefeed.js";

const $ = (id) => document.getElementById(id);
const S = { cfg: null, provider: null, account: null, owner: null, state: null, height: 0, busy: false, timer: null };
const status = (text, kind = "idle") => { $("status").textContent = text; $("status").dataset.state = kind; };

async function loadConfig() {
  const file = new URLSearchParams(location.search).get("config") || "config.json";
  if (!/^[\w.-]+\.json$/.test(file)) throw new Error("config must be a local .json file name");
  const cfg = await (await fetch(file, { cache: "no-store" })).json();
  if (!cfg.rpc) throw new Error("config.rpc is required (reads go through it)");
  return { ...cfg, contract: normHash(cfg.contract), network: Number(cfg.network) };
}

let rpcId = 0;
async function rpc(method, params) {
  const r = await fetch(S.cfg.rpc, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  const { result, error } = await r.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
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
    updateOwnerBox(f);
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
  $("request").disabled = !isOwner || S.busy || !S.netOk || !f?.canRequest;
  $("request").title = f && !f.canRequest ? f.text : "";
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
  else status(S.account === S.owner ? "Connected as the owner." : "Connected. Only the owner can request a price.", "ok");
  updateOwnerBox();
}

// ---------- owner: request a price ----------
async function request() {
  if (S.busy) return;
  S.busy = true; updateOwnerBox();
  try {
    const f = await refresh();                 // re-check pending state just before asking the wallet
    if (!f?.canRequest) return status(f?.text ?? "Can't request now.", "error");
    status("Confirm in your wallet (about 1.65 GAS)…", "pending");
    const txid = await S.provider.invoke([requestInvocation(S.cfg.contract)], requestSigners(S.account));
    status(`Sent ${txid}. Waiting for a block…`, "pending");
    const log = await appLog(txid, 60);
    if (!log) return status(`No application log for ${txid} after 60 s. Check an explorer.`, "error");
    const ex = log.executions?.[0] ?? log;
    if (ex.vmstate !== "HALT") return status(`Request failed on chain: ${ex.vmstate} ${ex.exception ?? ""}`, "error");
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
