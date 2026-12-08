// WalletConnect for the Neo X page (MetaMask mobile and other phone/desktop wallets). Uses WalletConnect's
// EIP-1193 provider (@walletconnect/ethereum-provider 2.26.1) without Reown's QR modal: the page draws its
// own QR code from the `display_uri` event. Bundled once into ./vendor/walletconnect.js
// (`cd ../test && npm install && npm run vendor`) and loaded only when used, so the page still works
// without it (browser wallets only). The provider is a normal EIP-1193 provider, so app.js treats it like
// MetaMask's: same network switch, simulate, Neo X fees and receipt code.
// Project ID: config.json `walletConnectProjectId` or walletconnect.local.json (`npm run wc-config`; not committed).
import { CHAINS } from "./neox.js";

const FLAG = "neox-dapp-guestbook:wc";      // set while a session exists, so a reload restores it

let lib = null;
async function loadLib() {
  if (lib) return lib;
  try { lib = await import("./vendor/walletconnect.js"); }
  catch (e) { throw new Error("WalletConnect isn't built for this page: run `npm install && npm run vendor` in the template's test/ folder"); }
  return lib;
}

/** The WalletConnect (Reown) project ID, or null when none is set up. */
export async function wcProjectId(cfg) {
  if (cfg?.walletConnectProjectId) return String(cfg.walletConnectProjectId);
  try {
    const r = await fetch("walletconnect.local.json", { cache: "no-store" });
    if (r.ok) return (await r.json()).projectId || null;
  } catch { /* not set up */ }
  return null;
}

export const hadSession = () => { try { return localStorage.getItem(FLAG) === "1"; } catch { return false; } };
export const setSession = (on) => { try { on ? localStorage.setItem(FLAG, "1") : localStorage.removeItem(FLAG); } catch {} };

/** QR code of `text` as an SVG string (from the vendor bundle). */
export async function qrSvg(text) { return (await loadLib()).qrSvg(text); }

/**
 * Chains offered to the wallet: the page's chain first (the provider's default), then the other Neo X
 * network. All optional: a wallet that doesn't know Neo X T4 can still connect, and the page then asks it to
 * switch / add the chain (wallet_switchEthereumChain → 4902 → wallet_addEthereumChain) like with MetaMask.
 */
export function wcChains(chain) {
  const ids = [chain.id, ...[12227332, 47763].filter((id) => id !== chain.id && CHAINS[chain.id])];
  const rpcMap = {};
  for (const id of ids) rpcMap[id] = (id === chain.id ? chain.rpcs : CHAINS[id].rpcs)[0];
  return { optionalChains: ids, rpcMap };
}

/** A WalletConnect EIP-1193 provider; restores the last session if sign-client still has it. */
export async function createWcProvider({ projectId, chain }) {
  const { EthereumProvider } = await loadLib();
  return EthereumProvider.init({
    projectId,
    showQrModal: false,
    ...wcChains(chain),
    metadata: { name: document.title || "Neo X dApp", description: "Neo X guestbook", url: location.origin, icons: [] },
  });
}
