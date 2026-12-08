// Private chat between N3 addresses with Meshline (end-to-end encrypted, via a public relay).
// No build step: vendor/meshline.js is an esbuild bundle of @meshline/sdk + @meshline/storage-browser 0.1.0-alpha.8.
// The user's key stays in their NEP-21 wallet: account-level steps are signed with
// signMessage(base64(bytes), address, { isBase64Encoded: true }), which signs the raw bytes (G154).
import { MeshlineClient, RelayClientPool, NetworkContext, RpcRelayRegistry, browserSocketFactory, systemClock,
  verifyAccount, getAccountId, IndexedDbStore, contactInviteCodec } from "./vendor/meshline.js";

const $ = (id) => document.getElementById(id);
const cfg = await (await fetch(new URLSearchParams(location.search).get("config") ?? "config.json")).json();
// Meshline runs on N3 MainNet only (G155): this context is independent of the network your dApp uses.
const context = NetworkContext.parse(cfg.meshlineNetwork);
const chainId = cfg.meshlineNetwork.split(":").slice(0, 2).join(":");            // "neo:860833102"
const state = { provider: null, address: null, accountId: null, client: null, pool: null, store: null, peer: null };

const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex2u8 = (h) => Uint8Array.from(h.replace(/^0x/, "").match(/../g).map((x) => parseInt(x, 16)));
const b64url = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));
const short = (id) => id ? id.split(":").pop().replace(/^(.{6}).*(.{4})$/, "$1…$2") : "";
const isCancel = (e) => e?.code === 10006 || /cancel/i.test(e?.message ?? "");
function setStatus(text, kind = "idle") { const el = $("status"); el.textContent = text; el.dataset.state = kind; }
function errorText(e) { return isCancel(e) ? "Cancelled in the wallet." : (e?.message ?? String(e)) + (e?.reason ? ` (${e.reason})` : ""); }

// G153: @meshline/sdk alpha.8 asks systemClock for delays of days; it refuses > 60 s. Split long waits.
const clock = { ...systemClock, async delay(ms, signal) {
  while (ms > 60000) { await systemClock.delay(60000, signal); ms -= 60000; }
  return systemClock.delay(ms, signal);
} };

// Device secrets are wrapped with a non-extractable AES-GCM key kept in IndexedDB, so they survive reloads
// (the SDK requires that) but the raw key can't be read by scripts.
function idb(name) {
  return new Promise((res, rej) => { const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("k"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function browserProtector(dbName) {
  const db = await idb(dbName);
  const get = () => new Promise((res, rej) => { const q = db.transaction("k").objectStore("k").get("aes"); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  let key = await get();
  if (!key) {
    key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await new Promise((res, rej) => { const t = db.transaction("k", "readwrite"); t.objectStore("k").put(key, "aes"); t.oncomplete = res; t.onerror = () => rej(t.error); });
  }
  const aad = (purpose) => new TextEncoder().encode(purpose);
  return {
    async protect(plain, purpose) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(purpose) }, key, plain));
      const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
    },
    async unprotect(data, purpose) {
      return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12), additionalData: aad(purpose) }, key, data.slice(12)));
    },
  };
}

// ---------- wallet ----------
window.__neoProviders = [];
window.addEventListener("Neo.DapiProvider.ready", (e) => { const p = e.detail?.provider; if (p && !window.__neoProviders.includes(p)) window.__neoProviders.push(p); });
async function discover() {
  window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
  for (let i = 0; i < 10 && !window.__neoProviders.length; i++) await new Promise((r) => setTimeout(r, 150));
  return window.__neoProviders;
}

/** Ask the wallet to sign raw bytes (NEP-21 signMessage with isBase64Encoded). Returns { signature, publicKey }. */
async function walletSign(bytes) {
  const r = await state.provider.signMessage(b64(bytes), state.address, { isBase64Encoded: true });
  const pub = r.publicKey ?? r.pubkey;
  return { signature: unb64(r.signature ?? r.data), publicKey: pub ? hex2u8(pub) : undefined };
}

async function connect() {
  try {
    const list = await discover();
    if (!list.length) return setStatus("No NEP-21 wallet found. Install NeoLine (≥ 5.9) and reload.", "error");
    const p = list[0];
    if (!(p.compatibility ?? []).includes("NEP-21")) return setStatus(`${p.name} doesn't say it supports NEP-21.`, "error");
    if (typeof p.signMessage !== "function") return setStatus(`${p.name} can't sign messages, so it can't set up chat.`, "error");
    const [acct] = await p.getAccounts();
    if (!acct?.address) throw new Error("The wallet shared no address.");
    Object.assign(state, { provider: p, address: acct.address, accountId: `${chainId}:${acct.address}` });
    $("me").textContent = acct.address;
    $("setup").disabled = false;
    setStatus(`Connected ${acct.address}. Next: "Set up private chat". Your wallet will ask you to sign a few times (no fee, nothing goes on chain).`, "ok");
    p.on?.("accountchanged", () => location.reload());
  } catch (e) { setStatus(errorText(e), isCancel(e) ? "idle" : "error"); }
}

// ---------- Meshline ----------
async function setup() {
  try {
    $("setup").disabled = true;
    setStatus("Checking your wallet's key: sign the setup message in your wallet…", "pending");
    // One signature over a fixed message gives us the public key; check it belongs to the connected address.
    const probe = new TextEncoder().encode(`Meshline chat setup for ${state.address} on ${location.origin}`);
    const { signature, publicKey } = await walletSign(probe);
    if (!publicKey) throw new Error("The wallet didn't return a public key with the signature.");
    if (!verifyAccount(probe, signature, publicKey))
      throw new Error("This wallet's signMessage adds an envelope, so Meshline can't use it (it needs raw-byte signing, G154).");
    if (getAccountId(chainId, publicKey) !== state.accountId) throw new Error("The wallet signed with a key that isn't the connected address.");
    const accountSigner = { accountId: state.accountId, publicKey,
      async sign(input) { return (await walletSign(input)).signature; } };

    const db = `meshline:${cfg.meshlineNetwork}:${state.accountId}`;
    const registry = new RpcRelayRegistry({ context, rpcUrl: cfg.meshlineRpc });
    const store = new IndexedDbStore(db);
    // The public relay sends no CORS headers (G157): route its HTTP calls through our own server (server.mjs).
    const relayFetch = cfg.relayProxy ? (url, init) => {
      const u = new URL(url);
      return fetch(`${cfg.relayProxy}${u.host}${u.pathname}${u.search}`, init);
    } : undefined;
    const pool = new RelayClientPool({ context, accountId: state.accountId, socketFactory: browserSocketFactory,
      ...(relayFetch ? { fetch: relayFetch } : {}) }, registry);
    const client = new MeshlineClient({ context, accountId: state.accountId, registry, accountSigner,
      secretProtector: await browserProtector(db + ":protector"), store, relayClients: pool, clock });
    Object.assign(state, { client, pool, store });
    await store.migrate();
    await client.initialize();
    setStatus("Registering this browser with the relay. Your wallet may ask to sign again…", "pending");
    await client.establishAccount();
    await client.start();
    wireEvents();
    $("chat").hidden = false;
    setStatus("Private chat ready. Share an invite link with someone, or paste theirs below. Messages are end-to-end encrypted and pass through a public relay; nothing goes on chain.", "ok");
    await refreshContacts();
  } catch (e) { $("setup").disabled = false; setStatus(errorText(e), isCancel(e) ? "idle" : "error"); }
}

function wireEvents() {
  const m = state.client.messageManager;
  m.on("contactRequestChanged", () => refreshContacts());
  m.on("contactChanged", () => refreshContacts());
  m.on("messageReceived", (list) => { if (list.some((x) => x.key.sender === state.peer || x.recipient === state.peer)) showHistory(); });
  m.on("sendStatusChanged", () => showHistory());
  for (const c of [state.client, m]) c.onLifecycle?.("backgroundError", (f) => console.warn("meshline background", f?.operation, f?.error?.message));
}

async function createInvite() {
  try {
    const expires = Math.floor(Date.now() / 1000) + 24 * 3600;
    const invite = await state.client.messageManager.createInvite(expires);
    const link = `${location.origin}${location.pathname}#invite=${b64url(contactInviteCodec.stringify(invite))}   // the invite holds bytes: use the SDK codec, not JSON.stringify`;
    $("inviteOut").value = link;
    setStatus(`Invite ready (valid until ${new Date(expires * 1000).toLocaleString()}). Send the link to the other person. When they add you, their request appears below for you to accept.`, "ok");
  } catch (e) { setStatus(errorText(e), "error"); }
}

async function addFromInvite() {
  try {
    let text = $("inviteIn").value.trim();
    const m = text.match(/#invite=([A-Za-z0-9_-]+)/); if (m) text = unb64url(m[1]);
    const invite = contactInviteCodec.parse(text);
    await state.client.messageManager.addContact(invite);
    setStatus("Request sent. The other person has to accept it (their page shows it); after that you can message each other.", "pending");
    await refreshContacts();
  } catch (e) { setStatus(/already a contact/i.test(e?.message) ? "You're already contacts." : errorText(e), "error"); }
}

async function readAll(reader) { try { const out = []; for (;;) { const page = await reader.readNext(50); if (!page.length) return out; out.push(...page); } } finally { await reader.dispose(); } }

async function refreshContacts() {
  const m = state.client.messageManager;
  const requests = await readAll(await m.getContactRequests({ direction: "incoming" }));
  $("requests").replaceChildren(...requests.map((r) => {
    const li = document.createElement("li"); li.dataset.account = r.accountId;
    li.append(`${r.accountId.split(":").pop()} wants to chat `);
    const b = document.createElement("button"); b.textContent = "Accept"; b.className = "accept";
    b.onclick = async () => { try { await m.acceptContactRequest(r.accountId); setStatus("Accepted. You can now message each other.", "ok"); await refreshContacts(); } catch (e) { setStatus(errorText(e), "error"); } };
    li.append(b); return li;
  }));
  const contacts = (await readAll(await m.getContacts())).filter((c) => c.state === "active");
  const sel = $("peer"); const keep = sel.value;
  sel.replaceChildren(...contacts.map((c) => new Option(c.accountId.split(":").pop(), c.accountId)));
  if (contacts.some((c) => c.accountId === keep)) sel.value = keep;
  state.peer = sel.value || null;
  $("send").disabled = !state.peer;
  await showHistory();
}

async function showHistory() {
  if (!state.peer) return $("messages").replaceChildren();
  const m = state.client.messageManager;
  const list = await readAll(await m.getMessageHistory(state.peer));
  const rows = await Promise.all(list.map(async (x) => {
    const li = document.createElement("li");
    const mine = x.key.sender === state.accountId;
    li.className = mine ? "mine" : "theirs";
    li.dataset.text = x.body?.text ?? "";
    let note = "";
    if (mine) {
      const st = await m.getSendStatus(x.key.messageId);
      note = st?.state === "targetAccepted" ? "delivered to their relay" : st?.state === "failed" || st?.state === "canceled" ? `not sent (${st.state})` : "sending… (can take ~30 s)";
      li.dataset.send = st?.state ?? "";
    }
    li.textContent = `${mine ? "You" : short(x.key.sender)} · ${new Date(x.createdAt * 1000).toLocaleTimeString()}: ${x.body?.text ?? "(" + (x.body?.contentType ?? "?") + ")"}${note ? "  — " + note : ""}`;
    return li;
  }));
  $("messages").replaceChildren(...rows);
}

async function send() {
  const text = $("msg").value.trim(); if (!text || !state.peer) return;
  try {
    $("msg").value = "";
    const q = await state.client.messageManager.sendMessage(state.peer, { body: { contentType: "text/plain", text } });
    setStatus("Sending… The relay usually accepts it within ~30 s; it shows as delivered when their relay has it.", "pending");
    await showHistory();
    const st = await state.client.messageManager.waitForSendStatus(q.messageId, "targetAccepted");
    setStatus(st?.state === "targetAccepted" ? "Delivered to their relay. They see it next time their page syncs." : `Not delivered (${st?.state}).`, st?.state === "targetAccepted" ? "ok" : "error");
    await showHistory();
  } catch (e) { setStatus(errorText(e), "error"); }
}

$("connect").onclick = connect;
$("setup").onclick = setup;
$("invite").onclick = createInvite;
$("addContact").onclick = addFromInvite;
$("peer").onchange = () => { state.peer = $("peer").value; showHistory(); };
$("send").onclick = send;
if (location.hash.startsWith("#invite=")) $("inviteIn").value = location.href;
window.__chat = state;   // for the headless test
