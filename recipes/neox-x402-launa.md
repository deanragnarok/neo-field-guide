# Recipe: pay an x402 API in xGAS on Neo X T4 through Launa's facilitator (no Launa account)

**Status:** ✅ Tested 2026-12-08 (macOS arm64), unattended: `bash scripts/verify_launa_t4.sh` run twice with two T4 keystores (buyer and payee swapped between runs), every step passed both times. Tools: Node 24.22.3, `@x402/core|evm|express|fetch` **2.33.0** (and 2.14.0 for the G169 comparison), `@launaio/sdk`/`cli`/`mcp-server` **0.0.7**, express 5.3.0, viem 2.58.8, Foundry `cast` 1.10.1. Network: Neo X T4 (`eip155:12227332`, RPC `neoxt4seed1.ngd.network`); facilitator `https://testnet.facilitator.launa.dev`.
**Costs:** the buyer pays only the price (0.0001 xGAS per request here) and **no native GAS**; Launa's facilitator sends the settlement (≈ 65,900 gas ≈ 0.0026 GAS, paid by Launa). Settlements: `0x83e59ff707a04e3bf3786a5ae97fdf3e943286d09d80c2e76c1bab7d76fa38d6`, `0xb3230bebd9531423c36218bbf3e085c11826764692bc7b2ab253fda9ee7821f6`, `0x3101fe8bd3a730450143d1e84ff0e5f20bae26baf7cad62408731685b009019d`.
**Background:** `knowledge/concepts/neox-agents.md` §2 (Launa, fees, which facilitator), `neox-core.md` §10 (x402 on Neo X), gotchas G125 and G169.

## 1. What you need
- A **buyer** account on T4 holding a little **xGAS** (`0x3eE9da67D85475a250423138cBf56aF511277958`, 18 decimals, EIP-3009). Wrap GAS 1:1 with `deposit()` on that contract (`neox-core.md` §10). The buyer never needs native GAS for paying.
- A **payee** address (the seller's `payTo`).
- Keys stay in wallet files: the probes use Foundry keystores (`cast wallet import <name> --interactive`) and sign through `cast wallet sign --data` with `--password-file` (`scripts/probes/launa/keystore-signer.mjs`). Any object with `address` and `signTypedData(typedData)` works as the signer (a viem account, a browser wallet through viem's `custom` transport).
- No Launa account: the testnet facilitator's `/supported`, `/verify` and `/settle` need no key (2026-12-08).

## 2. Install (exact versions)
```sh
npm install @x402/core@2.33.0 @x402/evm@2.33.0 @x402/express@2.33.0 @x402/fetch@2.33.0 express@5.3.0 viem@2.58.8
```
Add `@launaio/sdk@0.0.7 @launaio/cli@0.0.7 @launaio/mcp-server@0.0.7` only to inspect URLs or for the comparison in §6.

## 3. The seller (or your own API) on T4
`scripts/probes/launa/seller.mjs`, the part that matters:
```js
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";

const network = "eip155:12227332";
const xGAS = "0x3eE9da67D85475a250423138cBf56aF511277958";
const facilitator = "https://testnet.facilitator.launa.dev";
// Fail at start if the facilitator doesn't settle this network.
const sup = await (await fetch(`${facilitator}/supported`)).json();
if (!sup.kinds.some((k) => k.network === network && k.scheme === "exact" && k.x402Version === 2)) throw new Error("no T4");

const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitator })).register(network, new ExactEvmScheme());
app.use(paymentMiddleware({
  "GET /api/quote": {
    accepts: [{ scheme: "exact", network, payTo, maxTimeoutSeconds: 300,
      // An explicit asset: the SDK has no Neo X defaults, and EIP-3009 needs the token's EIP-712 name/version (G125)
      price: { amount: "100000000000000", asset: xGAS, extra: { name: "Extended GAS", version: "1" } } }],
    description: "…", mimeType: "application/json",
  },
}, server));
```
An unpaid `GET /api/quote` returns **402** with a base64 `PAYMENT-REQUIRED` header (`decodePaymentRequiredHeader` from `@x402/core/http`). Launa gateways also publish the offer at `/.well-known/x402.json`; the probe serves one in the same `PaymentRequirements` form.

## 4. The buyer: `@x402/fetch` with xGAS allowed, a cap and the payee pinned
```js
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";

const CAP = 200000000000000n; // 0.0002 xGAS per request, atomic units
const client = x402Client.fromConfig({
  schemes: [{ network, client: new ExactEvmScheme(signer) }],
  // xGAS isn't one of the SDK's default assets: allow it, with an atomic cap (G125)
  spendControls: { allowedAssets: [{ network, asset: xGAS, maxAmountPerPayment: CAP.toString() }] },
  // and only pay this payee, in this asset, on this network
  policies: [(_v, reqs) => reqs.filter((r) => r.network === network && r.asset.toLowerCase() === xGAS.toLowerCase()
    && r.payTo.toLowerCase() === payTo.toLowerCase() && BigInt(r.amount) <= CAP)],
});
const payFetch = wrapFetchWithPayment(fetch, client);
const res = await payFetch(`${sellerUrl}/api/quote`);
const settle = decodePaymentResponseHeader(res.headers.get("PAYMENT-RESPONSE"));
// settle.success === true, settle.transaction = the settlement tx hash on T4
```
Expected (both runs): `paid GET → 200` after **10–12 s** (the facilitator settles before the seller answers), one EIP-712 signature, `PAYMENT-RESPONSE` success with a tx hash.

## 5. Check the payment on chain
Read the receipt of `settle.transaction`: status success, sent by the facilitator's signer (`0xf76B635055973b73348163f893606f138acb5A9f` in `/supported`), and xGAS logs **`Transfer(buyer → payTo, price)`** and **`AuthorizationUsed(buyer, nonce)`**. The buyer's native GAS balance is unchanged. `scripts/probes/launa/t4-run.mjs` step 6 does this with viem `parseEventLogs`.

Refusals seen (both runs):
- the same `PAYMENT-SIGNATURE` sent again → **402** (the nonce is spent);
- a route priced at 0.001 xGAS (above the cap) → `Failed to create payment payload: … rejected by spendControls.allowedAssets maxAmountPerPayment` **before** any signature. On `@x402` 2.14.0, which has no spend controls, the policy refuses it instead (`… filtered out by policies for x402 version: 2`): keep the policy even when you set a cap.

## 6. Don't pay xGAS with Launa's buyer helpers (G169)
`@launaio/sdk/buyer` (`BuyerClient.create(signer).pay({ url })`, `payAndFetch`, `buyerClientFromEnv`), `launa pay url` and the MCP tool `launa_pay_url` create an `x402Client` with no spend controls and accept none:
- with `@x402/*` 2.33.0 they throw `All payment requirements were rejected by spendControls: only default assets …` and sign nothing;
- with 2.14.0 (launa-sdks' lockfile) they pay whatever the 402 asks: in the runs, the 0.001 xGAS route too.

They're fine for reading offers: `launa inspect url --url <url> --json` and the MCP tool `launa_inspect_url` work with no key. `launa pay url` without `LAUNA_EVM_PRIVATE_KEY` exits 2; `launa_pay_url` returns `wallet_required`.

## 7. Run it all
```sh
BUYER=<keystore with ≥ 0.001 xGAS on T4> PAYEE_ACCOUNT=<another keystore> X402_214=1 bash scripts/verify_launa_t4.sh
```
Steps: buyer side with 2.33.0 (`t4-run.mjs`), CLI and MCP server (`cli-mcp.mjs`), and with `X402_214=1` the buyer side again on 2.14.0. About 2 minutes. Each run moves 0.0001 xGAS (0.0002 with step 3) from buyer to payee.

## 8. Selling through a Launa gateway (not run)
A Launa gateway in front of your API needs a Launa account, a verified email and an API key (`knowledge/concepts/neox-agents.md` §2.4). Launa's sandbox is a Base fork with USDC only, and its platform config lists no T4 token, so on T4 the account-free path above (your own seller + Launa's testnet facilitator) is the one that has been run. On Neo X MainNet the gateway lists xGAS, USDC and WETH.

## 9. Problems seen
- G125: without `allowedAssets` the x402 client refuses xGAS; without `extra` name/version the EIP-3009 signature can't be built.
- G169: Launa's buyer helpers, above.
- `@x402/fetch` 2.33.0 doesn't export `decodePaymentRequiredHeader`; import it from `@x402/core/http`.
- `@launaio/sdk` has no `./package.json` export: `require("@launaio/sdk/package.json")` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` (read the file from `node_modules` if you need the version).
