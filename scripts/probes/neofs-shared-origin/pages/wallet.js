// Shared by connect.html (site A) and other.html (site B), the G177 real-wallet check. Logs what each wallet
// answers; never sends a transaction. Both pages live on the same NeoFS gateway, in different containers.
const out = document.getElementById("log");
const log = (m, cls = "") => {
  const li = document.createElement("li");
  li.className = cls;
  li.textContent = `${new Date().toISOString().slice(11, 19)} ${m}`;
  out.append(li);
};
document.getElementById("origin").textContent = location.origin;

// NEP-21 provider discovery (NeoLine and other N3 wallets announce themselves)
let nep21;
window.addEventListener("Neo.DapiProvider.ready", (e) => {
  nep21 ??= e.detail?.provider ?? e.detail;
  log(`NEP-21 wallet found: ${nep21?.name ?? "?"}`);
});
window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));

export async function neoAccounts() {
  if (!nep21) return log("no NEP-21 wallet found", "bad");
  try {
    log(`NEP-21 connected flag: ${nep21.connected}`);
    const a = await nep21.getAccounts();
    log(`NEP-21 getAccounts → ${JSON.stringify(a)}`, "ok");
  } catch (e) {
    log(`NEP-21 getAccounts failed: ${e?.message ?? JSON.stringify(e)}`, "bad");
  }
}

export async function neoSign() {
  if (!window.NEOLineN3) return log("NeoLine's NEOLineN3 object isn't on this page", "bad");
  try {
    const r = await new window.NEOLineN3.Init().signMessage({ message: "wallet-probe: cancel this" });
    log(`NeoLine signMessage → signed (${r?.publicKey})`, "bad");
  } catch (e) {
    log(`NeoLine signMessage → ${e?.type ?? e?.message ?? JSON.stringify(e)}`, "ok");
  }
}

export async function ethAccounts(prompt) {
  if (!window.ethereum) return log("no EIP-1193 wallet (window.ethereum)", "bad");
  const method = prompt ? "eth_requestAccounts" : "eth_accounts";
  try {
    const a = await window.ethereum.request({ method });
    log(`${method}${prompt ? "" : " (never prompts)"} → ${JSON.stringify(a)}`, "ok");
    return a;
  } catch (e) {
    log(`${method} failed: ${e?.code} ${e?.message}`, "bad");
  }
}

export async function ethSign() {
  const [a] = (await ethAccounts(false)) ?? [];
  if (!a) return log("no connected account to ask", "bad");
  try {
    // hex of "wallet-probe: cancel this"
    await window.ethereum.request({ method: "personal_sign", params: ["0x77616c6c65742d70726f62653a2063616e63656c2074686973", a] });
    log("personal_sign → signed", "bad");
  } catch (e) {
    log(`personal_sign → ${e?.code} ${e?.message}`, "ok");
  }
}
