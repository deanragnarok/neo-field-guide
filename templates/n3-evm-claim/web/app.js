// Claim page: MetaMask (or any EIP-1193 wallet) signs, a NEP-21 wallet or the relayer sends. Settings: config.json
// { network, contract, rpc: [...], relayer: null | "claim" (a path on this site) }.
import { NETWORKS, normHash, hashToAddress, addressToHash, stackValue, isCancel, errorText, guardForks, walletScript, feeProbeTx, feeSummary } from "./n3.js";
import { claimText, checkSignature, textArgs, claimInvocation, claimSigners, reason, evmHex, fullAmount } from "./claim.js";
import { recoverPublicKey, hashMessage, stringToHex, publicKeyToAddress } from "./vendor/viem.js";   // npm run vendor

const $ = (id) => document.getElementById(id);
const S = { cfg: null, evmWallets: [], evmProvider: null, evm: null, n3: null, n3Account: null, info: null, claim: null, busy: false, watching: false };
const say = (text, kind = "idle") => { $("status").textContent = text; $("status").dataset.state = kind; };
const VALID_MS = 60 * 60 * 1000;

// ---------- N3 reads, with failover (G181) ----------
const rpcAt = guardForks(async (url, method, params) => {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now() + Math.random(), method, params }), signal: AbortSignal.timeout(15000) });
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw Object.assign(new Error(`${method}: ${body.error.message}`), { rpc: true });
  return body.result;
});
async function rpc(method, params) {
  let last;
  for (const url of S.cfg.rpc) { try { return await rpcAt(url, method, params); } catch (e) { if (e.rpc) throw e; last = e; } }
  throw new Error(`no N3 node answered (${last?.message ?? last})`);
}
async function read(hash, operation, args = []) {
  const r = await rpc("invokefunction", [hash, operation, args]);
  if (r.state !== "HALT") throw new Error(`${operation}: ${r.exception ?? r.state}`);
  return r.stack[0];
}
const evmArg = (a) => [{ type: "ByteArray", value: textArgs({ evm: a, recipient: S.cfg.contract, validUntil: 0 })[0].value }];

async function entitlement(evm) {
  const [amount, claimed] = await Promise.all([read(S.cfg.contract, "allowanceOf", evmArg(evm)), read(S.cfg.contract, "claimedTo", evmArg(evm))]);
  return { amount: BigInt(stackValue(amount)), claimed: claimed.type === "Any" ? null : stackValue(claimed, "hash") };   // the N3 address that was paid
}

// ---------- step 1: the Neo X account ----------
// Signing needs no particular chain, so the page never asks the wallet to switch.
window.addEventListener("eip6963:announceProvider", (e) => {
  if (S.evmWallets.some((w) => w.info.uuid === e.detail.info.uuid)) return;
  S.evmWallets.push(e.detail);
  $("evmSel").replaceChildren(...S.evmWallets.map((w) => Object.assign(document.createElement("option"), { textContent: w.info.name })));
  $("evmSel").hidden = S.evmWallets.length < 2;
  $("evmConnect").textContent = `Connect ${S.evmWallets.length === 1 ? e.detail.info.name : ""}`.trim();
});

async function connectEvm() {
  const p = S.evmWallets[Math.max(0, $("evmSel").selectedIndex)]?.provider ?? window.ethereum;
  if (!p) return say("No Neo X wallet found. Install MetaMask and reload.", "error");
  try {
    const [a] = await p.request({ method: "eth_requestAccounts" });
    if (S.evmProvider !== p) p.on?.("accountsChanged", ([x]) => { if (S.evmProvider === p) setEvm(x ?? null); });
    S.evmProvider = p;
    await setEvm(a);
  } catch (e) { say(evmCancel(e) ? "Cancelled." : errorText(e), evmCancel(e) ? "idle" : "error"); }
}
const evmCancel = (e) => e?.code === 4001;

async function setEvm(a) {
  S.evm = a ? evmHex(a) : null; S.info = null; dropClaim();
  $("evmAccount").textContent = a ?? "";
  if (S.evm) await showEntitlement(); else $("entitled").textContent = "Connect to see whether you can claim.";
  buttons();
}
async function showEntitlement() {
  const evm = S.evm, out = $("entitled");
  try {
    const i = await entitlement(evm);
    if (evm !== S.evm) return;
    S.info = i;
    out.dataset.state = i.amount > 0n && !i.claimed ? "ok" : "idle";
    out.textContent = i.claimed ? `This address has already claimed. The tokens went to ${await hashToAddress(i.claimed)}.` : i.amount > 0n
      ? `You can claim ${fullAmount(i.amount, S.decimals)} ${S.symbol}.` : "This address isn't on the list. Try another account.";
    if (!i.claimed && i.amount > 0n) say("Enter the N3 address that gets the tokens, then sign.");
  } catch (e) { out.dataset.state = "error"; out.textContent = `Couldn't read the claim contract: ${e.message}`; }
}

// ---------- step 2: the N3 address, the signature ----------
async function connectN3() {
  window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
  for (let i = 0; i < 10 && !window.__neoProviders.length; i++) await new Promise((r) => setTimeout(r, 150));
  const p = window.__neoProviders[Math.max(0, $("n3Sel").selectedIndex)];
  if (!p) return say("No Neo N3 wallet found in this browser. You can still paste an N3 address.", "error");
  try {
    if (S.n3 !== p) { p.on?.("accountchanged", () => S.n3 === p && useN3()); p.on?.("networkchanged", buttons); }
    S.n3 = p;
    await useN3();
  } catch (e) { say(isCancel(e) ? "Cancelled." : errorText(e), isCancel(e) ? "idle" : "error"); }
}
async function useN3() {
  const [a] = await S.n3.getAccounts();
  if (!a) return say("The N3 wallet shared no account.", "error");
  S.n3Account = normHash(a.hash);
  if (!S.claim) $("to").value = await hashToAddress(S.n3Account);   // never changes a recipient that's already signed
  buttons(); fee();
}

async function sign() {
  if (S.busy) return;
  S.busy = true; buttons();
  try {
    let recipient;
    try { recipient = await addressToHash($("to").value.trim()); } catch { return say("That isn't a Neo N3 address (it starts with N).", "error"); }
    const info = await entitlement(S.evm);
    if (info.claimed || info.amount <= 0n) return await showEntitlement();
    // Deadlines are chain time, which can run ahead of this computer's clock (G193).
    const tip = await rpc("getblockheader", [(await rpc("getblockcount", [])) - 1, true]);
    const c = { evm: S.evm, recipient, validUntil: Math.max(Date.now(), tip.time) + VALID_MS };
    const text = await claimText({ ...c, amount: info.amount, decimals: S.decimals, symbol: S.symbol, site: location.host, token: S.token, contract: S.cfg.contract, network: S.cfg.network });
    const onChain = stackValue(await read(S.cfg.contract, "claimMessage", textArgs(c)), "string");
    if (onChain !== text) return say("The contract expects a different text than this page built. Not signing. Check that you are on the project's real site.", "error");
    $("text").textContent = text;
    say("Confirm in your wallet. Check the N3 address after \"To:\". Signing is free.", "pending");
    const signature = await S.evmProvider.request({ method: "personal_sign", params: [stringToHex(text), S.evm] });
    if (c.evm !== S.evm) return say("The account changed while you were signing. Sign again.", "error");
    S.claim = { ...c, ...(await checkSignature({ text, signature, evm: c.evm }, { recoverPublicKey, hashMessage, publicKeyToAddress })) };
    $("to").readOnly = true;
    say(`Signed. Now send it${S.cfg.relayer ? ": free with \"Send it for me\", or with your own N3 wallet" : " with your N3 wallet"}. The signature is valid until ${new Date(c.validUntil).toLocaleTimeString()}.`, "ok");
    fee();
  } catch (e) { say(evmCancel(e) ? "Cancelled: nothing was signed." : errorText(e), evmCancel(e) ? "idle" : "error"); }
  finally { S.busy = false; buttons(); }
}
function dropClaim() { S.claim = null; $("to").readOnly = false; $("fee").textContent = ""; }

// ---------- step 3: send ----------
async function testRun(account) {
  const inv = claimInvocation(S.cfg.contract, S.claim);
  const { script } = await rpc("invokefunction", [inv.hash, inv.operation, inv.args]);
  const full = walletScript([script], [inv]);
  const [run, nf] = await Promise.all([rpc("invokescript", [full, claimSigners(account)]), rpc("calculatenetworkfee", [feeProbeTx(full)])]);
  return { inv, run, fee: feeSummary(run, nf.networkfee) };
}
async function fee() {
  const c = S.claim, a = S.n3Account;
  if (!c || !a) return;
  try { const t = await testRun(a); if (c === S.claim) $("fee").textContent = t.fee.ok ? `With your N3 wallet: ${t.fee.text}` : reason(t.run.exception); } catch { /* shown when sending */ }
}

async function submit(kind) {
  if (S.busy || !S.claim) return;
  S.busy = true; buttons();
  const c = S.claim;
  try {
    let txid = null, trouble = "";
    if (kind === "wallet") {
      if (Number(S.n3.network) !== S.cfg.network) return say(`Switch your N3 wallet to ${NETWORKS[S.cfg.network] ?? "network " + S.cfg.network}.`, "error");
      const t = await testRun(S.n3Account);
      if (!t.fee.ok) { say(reason(t.run.exception), "error"); return void await showEntitlement(); }
      say(`Confirm in your N3 wallet. ${t.fee.text}`, "pending");
      // claim returns nothing, so no abortOnFail (G129).
      try { txid = await S.n3.invoke([t.inv], claimSigners(S.n3Account)); }
      catch (e) { if (isCancel(e)) return say("Cancelled: nothing was sent. Your signature is still good."); trouble = errorText(e); }   // it may have been sent all the same
    } else {
      say("Sending…", "pending");
      try {
        const res = await fetch(S.cfg.relayer, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ evm: c.evm, recipient: c.recipient, validUntil: c.validUntil, publicKey: c.publicKey, signature: c.signature }), signal: AbortSignal.timeout(30000) });
        const out = await res.json();
        if (!res.ok) return say(out.message ?? "The relayer refused.", "error");
        txid = out.txid ?? null;
      } catch { trouble = "the relayer didn't answer"; }
    }
    await watch(c, txid, trouble);
  } catch (e) { say(errorText(e), "error"); }
  finally { S.busy = false; buttons(); }
}

// The contract pays an address once, so its own answer decides, whoever sent the claim and whatever came back.
async function watch(c, txid, trouble) {
  const tx = txid ? ` Transaction ${txid}.` : "";
  say(trouble ? `The answer was: ${trouble}. Checking on chain whether it was sent anyway…` : `Sent. Waiting for the next block (a few seconds).${tx}`, "pending");
  const until = Date.now() + Number(S.cfg.waitSeconds ?? 60) * 1000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const { claimed } = await entitlement(c.evm);
      if (claimed) {
        const to = await hashToAddress(claimed), amount = `${fullAmount(S.info?.amount ?? 0n, S.decimals)} ${S.symbol}`;
        dropClaim(); await showEntitlement();
        if (claimed !== c.recipient) return say(`The tokens went to ${to}: a claim you signed earlier for that address arrived first.`, "error");
        return say(`Done: ${amount} arrived at ${to}.${tx}`, "ok");
      }
      const log = txid && await rpc("getapplicationlog", [txid]).catch(() => null);
      if (log && log.executions[0].vmstate !== "HALT") return say(`${reason(log.executions[0].exception)} The transaction failed and paid nothing out.${tx}`, "error");
    } catch { /* keep asking */ }
  }
  say(`No confirmation yet${trouble ? ` (${trouble})` : ""}.${tx} It may still go through. Sending again can't pay you twice; at worst it costs another fee.`, "unknown");
}

function buttons() {
  const can = !!S.info && S.info.amount > 0n && !S.info.claimed;
  $("sign").disabled = S.busy || !can;
  $("sign").textContent = S.claim ? "Sign again" : "Sign the claim";
  $("change").hidden = !S.claim; $("change").disabled = S.busy;
  $("send").disabled = S.busy || !S.claim || !S.n3Account;
  $("send").title = S.claim && !S.n3Account ? "Connect your N3 wallet in step 2 first" : "";
  $("relay").hidden = !S.cfg?.relayer;
  $("relay").disabled = S.busy || !S.claim;
}

(async () => {
  try {
    const c = await (await fetch("config.json", { cache: "no-store" })).json();
    S.cfg = { ...c, network: Number(c.network), contract: normHash(c.contract), rpc: [c.rpc].flat() };
    if (c.relayer && !/^[\w/-]+$/.test(c.relayer)) throw new Error("relayer must be a path on this site");
    $("contract").textContent = S.cfg.contract;
    $("netLabel").textContent = NETWORKS[S.cfg.network] ?? `network ${S.cfg.network}`;
    S.token = stackValue(await read(S.cfg.contract, "getToken"), "hash");
    $("token").textContent = S.token;
    [S.symbol, S.decimals] = [stackValue(await read(S.token, "symbol"), "string"), Number(stackValue(await read(S.token, "decimals")))];
  } catch (e) { say(`Couldn't start: ${e.message}`, "error"); document.body.dataset.ready = "error"; return; }
  const providers = () => { $("n3Sel").hidden = window.__neoProviders.length < 2; $("n3Sel").replaceChildren(...window.__neoProviders.map((p) => Object.assign(document.createElement("option"), { textContent: p.name ?? "wallet" }))); };
  window.addEventListener("neo-providers-changed", providers); providers();
  $("evmConnect").onclick = connectEvm; $("n3Connect").onclick = connectN3; $("sign").onclick = sign;
  $("send").onclick = () => submit("wallet"); $("relay").onclick = () => submit("relayer");
  $("change").onclick = () => {
    const c = S.claim; dropClaim(); buttons();
    say(`Enter another address and sign again. The claim you already signed stays valid until ${new Date(c.validUntil).toLocaleTimeString()}, for anyone who has it.`);
  };
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  buttons();
  document.body.dataset.ready = "1";
})();
