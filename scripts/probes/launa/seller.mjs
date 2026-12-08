// A minimal x402 seller on Neo X T4: GET /api/quote costs PRICE atomic xGAS (EIP-3009), paid to PAY_TO.
// Verify and settle go to FACILITATOR_URL (default: Launa's public testnet facilitator, which settles T4 and
// pays the settlement gas). Also serves /.well-known/x402.json like a Launa gateway's discovery document.
//   node seller.mjs <payTo> [price] [port]       or import { startSeller }
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";

export const T4 = { network: "eip155:12227332", xGAS: "0x3eE9da67D85475a250423138cBf56aF511277958", rpc: "https://neoxt4seed1.ngd.network" };
export const LAUNA_TESTNET_FACILITATOR = "https://testnet.facilitator.launa.dev";
const XGAS_DOMAIN = { name: "Extended GAS", version: "1" };   // xGAS.eip712Domain() on T4

export async function startSeller({ payTo, price = "100000000000000", port = 0, facilitatorUrl = process.env.FACILITATOR_URL ?? LAUNA_TESTNET_FACILITATOR, routes = {} }) {
  const sup = await (await fetch(`${facilitatorUrl}/supported`)).json();
  if (!sup.kinds?.some((k) => k.network === T4.network && k.scheme === "exact" && k.x402Version === 2))
    throw new Error(`${facilitatorUrl} doesn't settle exact on ${T4.network}`);
  const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitatorUrl })).register(T4.network, new ExactEvmScheme());
  const accept = (amount) => ({ scheme: "exact", network: T4.network, payTo, maxTimeoutSeconds: 300,
    price: { amount: String(amount), asset: T4.xGAS, extra: { ...XGAS_DOMAIN } } });
  const app = express();
  // Discovery document in PaymentRequirements form (amount + asset at the top level, as the 402 sends them).
  app.get("/.well-known/x402.json", (_q, r) => r.json({ x402Version: 2, resources: [{ method: "GET", path: "/api/quote",
    accepts: [{ scheme: "exact", network: T4.network, amount: String(price), asset: T4.xGAS, payTo, maxTimeoutSeconds: 300, extra: { ...XGAS_DOMAIN } }] }] }));
  app.use(paymentMiddleware({
    "GET /api/quote": { accepts: [accept(price)], description: "T4 quote (probe)", mimeType: "application/json" },
    ...Object.fromEntries(Object.entries(routes).map(([k, amount]) => [k, { accepts: [accept(amount)], description: "probe", mimeType: "application/json" }])),
  }, server));
  app.get("/api/quote", (_q, r) => r.json({ answer: "GAS is the fuel of Neo X", servedAt: new Date().toISOString() }));
  for (const k of Object.keys(routes)) app.get(k.split(" ")[1], (_q, r) => r.json({ ok: true }));
  const http = await new Promise((res) => { const s = app.listen(port, "127.0.0.1", () => res(s)); });
  return { url: `http://127.0.0.1:${http.address().port}`, signers: sup.signers, close: () => http.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [payTo, price, port] = process.argv.slice(2);
  const s = await startSeller({ payTo, price, port: Number(port ?? 0) });
  console.log(`seller on ${s.url} (facilitator signers ${JSON.stringify(s.signers)})`);
}
