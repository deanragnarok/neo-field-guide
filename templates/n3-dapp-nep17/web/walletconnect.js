// WalletConnect for the N3 page (Neon Wallet and other WalletConnect N3 wallets, on a phone or a desktop).
// Uses CityOfZion's dApp SDK (@cityofzion/wallet-connect-sdk-core 3.3.4) on @walletconnect/sign-client
// 2.26.1, bundled once into ./vendor/walletconnect.js (`cd ../test && npm install && npm run vendor`) and
// loaded only when WalletConnect is used, so the page still works without it (NEP-21 only).
// The project ID comes from config.json `walletConnectProjectId` or from walletconnect.local.json
// (`npm run wc-config` writes it from ~/.config/neo-dev-kb/walletconnect-project-id; not committed).
import { wcChainFor, WC_METHODS, parseWcAccount, wcInvocationMulti, addressToHash } from "./nep17.js";

const RELAY = "wss://relay.walletconnect.org";
const FLAG = "n3-dapp-nep17:wc";            // set while a session exists, so a reload restores it

let lib = null;
async function loadLib() {
  if (lib) return lib;
  try { lib = await import("./vendor/walletconnect.js"); }
  catch (e) { throw new Error("WalletConnect isn't built for this page: run `npm install && npm run vendor` in the template's test/ folder"); }
  return lib;
}

/** The WalletConnect (Reown) project ID, or null when none is set up. */
export async function wcProjectId(cfg) {
  if (cfg.walletConnectProjectId) return String(cfg.walletConnectProjectId);
  try {
    const r = await fetch("walletconnect.local.json", { cache: "no-store" });
    if (r.ok) return (await r.json()).projectId || null;
  } catch { /* not set up */ }
  return null;
}

export const hadSession = () => { try { return localStorage.getItem(FLAG) === "1"; } catch { return false; } };

/** QR code of `text` as an SVG string (from the vendor bundle). */
export async function qrSvg(text) { return (await loadLib()).qrSvg(text); }

export class WcWallet {
  static async create({ projectId, cfg }) {
    const { WcSdk } = await loadLib();
    const metadata = {
      name: document.title || "Neo N3 dApp",
      description: "NEP-17 token page",
      url: location.origin,                 // wallets show this; Reown may check it against the project's allowed domains
      icons: [],
    };
    const sdk = await WcSdk.init({ projectId, relayUrl: RELAY, metadata });
    return new WcWallet(sdk, cfg);
  }

  constructor(sdk, cfg) {
    this.sdk = sdk;
    this.kind = "walletconnect";
    this.chain = wcChainFor(cfg.network);
    this.cfg = cfg;
  }

  /** Restore a session kept by sign-client (IndexedDB/localStorage); true if there is one. */
  async restore() {
    await this.sdk.manageSession();       // also clears the session when the wallet disconnects (session_delete)
    if (!this.sdk.isConnected()) { try { localStorage.removeItem(FLAG); } catch {} }
    return this.sdk.isConnected();
  }

  /**
   * Start pairing: `onUri(uri)` gets the wc: URI to show as a QR code, then this waits until the wallet
   * approves (or rejects, or the proposal expires after 5 min). Uses createConnection, not the SDK's
   * connect(), which opens neon.coz.io in a new tab instead of returning the URI.
   */
  async pair(onUri) {
    const { uri, approval } = await this.sdk.createConnection(this.chain, WC_METHODS);
    onUri(uri);
    await approval();
    try { localStorage.setItem(FLAG, "1"); } catch {}
  }

  get name() { return this.sdk.session?.peer?.metadata?.name ?? "WalletConnect wallet"; }

  /** { hash, address, chain } of the session's account. */
  async account() {
    const acc = this.sdk.session?.namespaces?.neo3?.accounts?.[0];
    const { chain, address } = parseWcAccount(acc);
    return { hash: await addressToHash(address), address, chain };
  }

  /**
   * Network guard. sign-client ≥ 2.21 sends the chain as optional only ("requiredNamespaces are deprecated"),
   * so a wallet may approve another chain than asked for: compare the session's chain, then the wallet's
   * network magic (getNetworkVersion, auto-accepted by CoZ wallets) when it answers.
   */
  async checkNetwork(expectedMagic) {
    const { chain } = await this.account();
    if (chain !== this.chain) return { ok: false, text: `The wallet connected on ${chain}; this page needs ${this.chain}. Disconnect, switch the wallet's network and connect again.` };
    try {
      const v = await this.sdk.getNetworkVersion();
      const magic = Number(v?.protocol?.network ?? v?.network);
      if (magic && magic !== Number(expectedMagic)) return { ok: false, text: `The wallet's node is on network ${magic}; this page needs ${expectedMagic}.` };
      return { ok: true, magic };
    } catch (e) {
      return { ok: true, magic: null };   // wallet didn't answer getNetworkVersion: the chain id has to do
    }
  }

  /** Same arguments as NEP-21 invoke(); returns the txid. */
  async invoke(invocations, signers, fees) {
    return this.sdk.invokeFunction(wcInvocationMulti(invocations, signers, fees));
  }

  /** cb() when the wallet ends the session (or it is deleted). */
  onDisconnect(cb) {
    this.sdk.emitter.on("session", (s) => { if (!s) { try { localStorage.removeItem(FLAG); } catch {} cb(); } });
  }

  async disconnect() {
    try { await this.sdk.disconnect(); } finally { try { localStorage.removeItem(FLAG); } catch {} }
  }
}
