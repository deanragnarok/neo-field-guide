// The page only carries messages between the wallet and the server. The server decides who is signed in.
const $ = (id) => document.getElementById(id);
const setStatus = (text, state = "") => { $("status").textContent = text; $("status").dataset.state = state; };

async function api(method, path, data) {
  let r;
  try {
    r = await fetch(path, { method, headers: data === undefined ? {} : { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data) });
  } catch { throw { page: "Can't reach the server. Check your connection and try again." }; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw { server: j.error ?? "server" };
  return j;
}

const SERVER = {
  expired: "The sign-in request ran out (it lasts 5 minutes) or was started in another tab. Press Sign in again.",
  used: "That sign-in was already used. Press Sign in again.",
  nonce: "The wallet answered another sign-in request. Press Sign in again.",
  clock: "The clock on this device is more than 5 minutes off. Correct it, then sign in again.",
  network: "Your wallet signed for a network this site doesn't use. Switch the wallet's network and try again.",
  "old-wallet": "Your wallet signs in an old format that doesn't protect you against fake sites. Update NeoLine to 5.9.7 or later, then sign in again.",
  origin: "This page was opened at the wrong address, so the server refused it.",
  "signed-out": "You're signed out. Sign in again.",
  note: "A note can have at most 1,000 characters.",
};
// NEP-21 error codes. NeoLine's message says why it refused a request, so show it.
function explain(e) {
  if (e?.page) return [e.page, "error"];
  if (e?.server) return [SERVER[e.server] ?? "The server couldn't confirm the signature, so you're not signed in. Try again.", "error"];
  if (e?.code === 10006) return ["Cancelled in the wallet. You're not signed in.", ""];
  if (e?.code === 10001) return ["This account can't sign in: the wallet says it's not supported (hardware wallets aren't). Choose another account.", "error"];
  return [`The wallet refused: ${e?.description ?? e?.message ?? "unknown error"}`, "error"];
}

const wallets = () => window.__neoProviders.filter((p) => typeof p.authenticate === "function" && (p.compatibility ?? []).includes("NEP-20"));
function listWallets() {
  const list = wallets();
  $("wallet").replaceChildren(...list.map((p, i) => new Option(p.name, i)));
  $("walletBox").hidden = list.length < 2;
}
async function findWallets() {
  window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
  for (let i = 0; i < 10 && !wallets().length; i++) await new Promise((r) => setTimeout(r, 150));
  return wallets();
}

const watched = new WeakSet();
function watch(p) {
  if (watched.has(p)) return;
  watched.add(p);
  p.on?.("accountchanged", () => {
    if ($("in").hidden) return;
    $("changed").textContent = `Your wallet switched accounts. You're still signed in here as ${$("address").textContent}. To use the other account, sign out and sign in again.`;
    $("changed").hidden = false;
  });
}

async function show(me) {
  const signedIn = Boolean(me.address);
  $("out").hidden = signedIn; $("in").hidden = !signedIn; $("changed").hidden = true;
  $("address").textContent = me.address ?? ""; $("note").value = "";
  if (!signedIn) return;
  $("expires").textContent = new Date(me.expires * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  $("note").value = (await api("GET", "/api/note")).note;
}

// One action at a time; a failure never leaves the page showing somebody as signed in who isn't.
let busy = false;
async function run(action) {
  if (busy) return;
  busy = true;
  for (const b of document.querySelectorAll("button")) b.disabled = true;
  try { await action(); } catch (e) {
    if (e?.server === "signed-out") await show({ address: null });
    setStatus(...explain(e));
  } finally {
    busy = false;
    for (const b of document.querySelectorAll("button")) b.disabled = false;
  }
}

$("signin").addEventListener("click", () => run(async () => {
  setStatus("Looking for a wallet…", "pending");
  const list = await findWallets();
  if (!list.length) return setStatus("No wallet found that can sign in. Install NeoLine (5.9.7 or later) in this browser, then reload the page.", "error");
  const p = list[Number($("wallet").value)] ?? list[0];
  watch(p);
  const challenge = await api("POST", "/api/challenge");
  setStatus(`Approve the sign-in in ${p.name}. Check that it shows ${location.hostname}.`, "pending");
  const answer = await p.authenticate(challenge);
  setStatus("Checking the signature…", "pending");
  await show(await api("POST", "/api/login", answer));
  setStatus("You're signed in. Nothing was sent to the blockchain.", "ok");
}));
$("signout").addEventListener("click", () => run(async () => {
  await show(await api("POST", "/api/logout"));
  setStatus("You're signed out on this site. The wallet may still list the site as connected; you can remove it there.", "ok");
}));
$("noteForm").addEventListener("submit", (e) => { e.preventDefault(); run(async () => {
  await api("POST", "/api/note", { note: $("note").value });
  setStatus("Note saved.", "ok");
}); });

window.addEventListener("neo-providers-changed", listWallets);
$("domain").textContent = location.hostname;
listWallets();
await run(async () => show(await api("GET", "/api/me")));
document.body.dataset.ready = "1";
