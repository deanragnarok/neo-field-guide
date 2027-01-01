// Bridge between the Godot web build (main.gd, JavaScriptBridge) and the player's wallet.
// N3: a NEP-21 provider (NeoLine announces one; `Neo.DapiProvider.ready`). Neo X: EIP-1193 (MetaMask, window.ethereum).
// Every call is window.neoGameBridge.callAsync(method, argsJson, callback) and the callback gets one JSON string:
// {"ok": result} or {"err": "message"}. Copy this file next to the exported index.html (export_presets.cfg loads it).
(() => {
  let n3 = null;                       // NEP-21 provider
  const found = (e) => { if (e?.detail?.provider) n3 = e.detail.provider; };
  window.addEventListener("Neo.DapiProvider.ready", found);
  window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
  const waitN3 = async (ms = 3000) => {
    const t0 = Date.now();
    while (!n3 && Date.now() - t0 < ms) {
      window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!n3) throw new Error("No N3 wallet found. Install NeoLine (or another NEP-21 wallet) and reload.");
    return n3;
  };
  const GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf";
  const NETWORKS = { 860833102: "N3 MainNet", 894710606: "N3 TestNet" };
  const hex = (n) => "0x" + BigInt(n).toString(16);
  const eth = () => { if (!window.ethereum) throw new Error("No Neo X wallet found. Install MetaMask and reload."); return window.ethereum; };

  const methods = {
    params: () => Object.fromEntries(new URLSearchParams(location.search)),

    // ---- N3 (NEP-21) ----
    async n3Connect({ network }) {
      const p = await waitN3();
      const [acct] = await p.getAccounts();
      if (!acct) throw new Error("The wallet shared no account.");
      if (Number(p.network) !== Number(network))
        throw new Error(`Your wallet is on ${NETWORKS[p.network] ?? "network " + p.network}; switch it to ${NETWORKS[network] ?? "network " + network}.`);
      const h = String(acct.hash).replace(/^0x/, "");     // NeoLine gives the hash without 0x (G101)
      return { address: acct.address, hash: "0x" + h, wallet: p.name };
    },
    // NEP-20 login: the wallet checks `domain` against this page's hostname, then signs (n3-dapp-wallets.md).
    async n3Authenticate({ challenge }) { return (await waitN3()).authenticate(challenge); },
    // GAS.transfer(player, payTo, price, orderId) with abortOnFail (a `false` result FAULTs, G30) and the narrowest scope.
    // validUntilBlock: a short lifetime, so a payment that never lands is soon settled (G216). A wallet may ignore it.
    async n3Pay({ from, to, amount, orderId, validUntilBlock }) {
      const p = await waitN3();
      return p.invoke(
        [{ hash: GAS, operation: "transfer", abortOnFail: true,
           args: [{ type: "Hash160", value: from }, { type: "Hash160", value: to }, { type: "Integer", value: String(amount) },
                  { type: "ByteArray", value: orderId }] }],
        [{ account: from, scopes: "CalledByEntry" }],
        ...(validUntilBlock ? [{ validUntilBlock }] : []));
    },

    // ---- Neo X (EIP-1193) ----
    // rpc: one URL or a list (the page's nodes).
    async evmConnect({ chainId, rpc }) {
      const w = eth();
      const [address] = await w.request({ method: "eth_requestAccounts" });
      let id = parseInt(await w.request({ method: "eth_chainId" }), 16);
      if (id !== Number(chainId)) {
        try { await w.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex(chainId) }] }); }
        catch (e) {
          if (e?.code !== 4902) throw e;     // 4902: the wallet doesn't know the chain yet: add it
          const name = Number(chainId) === 47763 ? "Neo X MainNet" : Number(chainId) === 12227332 ? "Neo X Testnet T4" : "Local chain";
          await w.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex(chainId), chainName: name,
            nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 }, rpcUrls: [rpc].flat() }] });
        }
        id = parseInt(await w.request({ method: "eth_chainId" }), 16);
        if (id !== Number(chainId)) throw new Error(`Your wallet is still on chain ${id}; switch it to ${chainId}.`);
      }
      return { address };
    },
    async evmSign({ message, address }) {
      const data = "0x" + Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, "0")).join("");
      return eth().request({ method: "personal_sign", params: [data, address] });
    },
    // Neo X fees are set here, not left to the wallet: tip >= 20 gwei, cap >= base + tip (G7, G66).
    async evmPay({ from, to, value, data, tip, cap }) {
      return eth().request({ method: "eth_sendTransaction", params: [{ from, to, value: hex(value), data,
        maxPriorityFeePerGas: hex(tip), maxFeePerGas: hex(cap) }] });
    },
  };

  window.neoGameBridge = {
    params: () => JSON.stringify(methods.params()),
    callAsync(method, argsJson, cb) {
      Promise.resolve()
        .then(() => methods[method](JSON.parse(argsJson)))
        .then((ok) => cb(JSON.stringify({ ok: ok ?? null })))
        .catch((e) => cb(JSON.stringify({ err: e?.message ?? String(e), code: e?.code ?? null })));
    },
  };
})();
