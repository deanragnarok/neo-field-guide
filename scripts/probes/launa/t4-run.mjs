// Launa buyer side on live Neo X T4, without a Launa account:
//   a local x402 seller (seller.mjs) asks for xGAS on T4 and settles through Launa's public testnet facilitator;
//   the buyer is a Foundry keystore (signs EIP-712 through cast; this script never sees a key).
// Steps: 1 unpaid 402 + discovery  2 Launa BuyerClient as documented  3 @x402/fetch with xGAS allowed + a cap
//        4 replay of the same payment  5 an offer above the cap  6 balances and the settlement receipt
//   BUYER=t4-account PAYEE=0x… node t4-run.mjs          (exit 1 if a check fails)
import { BuyerClient } from "@launaio/sdk/buyer";
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from "@x402/fetch";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { createPublicClient, http, parseAbi, parseEventLogs, formatEther } from "viem";
import { readFileSync } from "node:fs";
import { startSeller, T4 } from "./seller.mjs";
import { keystoreSigner } from "./keystore-signer.mjs";

const ver = (p) => JSON.parse(readFileSync(new URL(`./node_modules/${p}/package.json`, import.meta.url))).version;
console.log(`@launaio/sdk ${ver("@launaio/sdk")}, @x402/fetch ${ver("@x402/fetch")}, @x402/evm ${ver("@x402/evm")}, viem ${ver("viem")}, node ${process.version}`);

let failed = 0;
const check = (ok, m) => { console.log(`  ${ok ? "✅" : "❌"} ${m}`); if (!ok) failed = 1; };
const pub = createPublicClient({ transport: http(T4.rpc) });
if (await pub.getChainId() !== 12227332) throw new Error("not T4");
const xgas = parseAbi(["function balanceOf(address) view returns (uint256)", "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)"]);
const xbal = (a) => pub.readContract({ address: T4.xGAS, abi: xgas, functionName: "balanceOf", args: [a] });

let signs = 0;
const buyer = keystoreSigner(process.env.BUYER ?? "t4-account", { onSign: () => signs++ });
const payTo = process.env.PAYEE;
if (!/^0x[0-9a-fA-F]{40}$/.test(payTo ?? "")) throw new Error("set PAYEE=0x… (the seller's payTo)");
const PRICE = 100000000000000n;     // 0.0001 xGAS
const CAP = 200000000000000n;       // the buyer pays at most 0.0002 xGAS per request
const seller = await startSeller({ payTo, price: PRICE.toString(), routes: { "GET /api/expensive": "1000000000000000" } });
console.log(`seller ${seller.url}, facilitator signer ${seller.signers["eip155:*"]}`);
const [bx0, px0, bg0] = await Promise.all([xbal(buyer.address), xbal(payTo), pub.getBalance({ address: buyer.address })]);

console.log("1. Unpaid request and discovery");
const r402 = await fetch(`${seller.url}/api/quote`);
const req = decodePaymentRequiredHeader(r402.headers.get("PAYMENT-REQUIRED"));
check(r402.status === 402, `unpaid GET → ${r402.status}`);
check(req.accepts[0].network === T4.network && req.accepts[0].asset === T4.xGAS && req.accepts[0].amount === PRICE.toString(),
  `PAYMENT-REQUIRED: ${req.accepts[0].amount} of ${req.accepts[0].asset} on ${req.accepts[0].network} to ${req.accepts[0].payTo}`);
const wk = await (await fetch(`${seller.url}/.well-known/x402.json`)).json();
check(wk.resources?.[0]?.accepts?.[0]?.asset === T4.xGAS, "/.well-known/x402.json lists the same offer");

// review-ok: X402-NO-CAP this step shows what Launa's client does without spend controls (G169)
console.log("2. Launa BuyerClient, as its docs show (BuyerClient.create(signer) → pay)");
const launa = await BuyerClient.create(buyer); // review-ok: X402-NO-CAP the uncapped default is what is being tested
let launaErr = null, launaStatus = null;
try { launaStatus = (await launa.pay({ url: `${seller.url}/api/quote` })).response.status; } catch (e) { launaErr = e; }
console.log(`  → ${launaErr ? "threw: " + launaErr.message.slice(0, 220) : "status " + launaStatus}`);
const launaRefused = !!launaErr && /spendControls/.test(launaErr.message);
console.log(`  (signatures made so far: ${signs})`);
if (process.env.EXPECT_LAUNA === "pays") check(launaStatus === 200, "Launa BuyerClient paid in xGAS (no spend controls in this @x402 version)");
else check(launaRefused && signs === 0, "Launa BuyerClient refuses xGAS before signing (@x402 default spendControls, G125)");

console.log("3. @x402/fetch directly: xGAS on T4 allowed, capped, payee pinned");
const client = x402Client.fromConfig({
  schemes: [{ network: T4.network, client: new ExactEvmScheme(buyer) }],
  spendControls: { allowedAssets: [{ network: T4.network, asset: T4.xGAS, maxAmountPerPayment: CAP.toString() }] },
  policies: [(_v, reqs) => reqs.filter((r) => r.network === T4.network && r.asset.toLowerCase() === T4.xGAS.toLowerCase()
    && r.payTo.toLowerCase() === payTo.toLowerCase() && BigInt(r.amount) <= CAP)],
});
const payFetch = wrapFetchWithPayment(fetch, client);
let sentHeader = null;
const spyFetch = wrapFetchWithPayment(async (input, init) => { const h = new Headers(init?.headers ?? input.headers);
  if (h.get("PAYMENT-SIGNATURE")) sentHeader = h.get("PAYMENT-SIGNATURE"); return fetch(input, init); }, client);
const signsBefore = signs;
const t0 = Date.now();
const res = await spyFetch(`${seller.url}/api/quote`);
const ms = Date.now() - t0;
const body = await res.json();
const settle = decodePaymentResponseHeader(res.headers.get("PAYMENT-RESPONSE") ?? "") ;
check(res.status === 200 && !!body.answer, `paid GET → ${res.status} in ${ms} ms: ${JSON.stringify(body)}`);
check(signs - signsBefore === 1, "one EIP-712 signature (EIP-3009 transferWithAuthorization)");
check(settle?.success && /^0x[0-9a-f]{64}$/i.test(settle.transaction ?? ""), `PAYMENT-RESPONSE success, tx ${settle?.transaction}`);

console.log("4. Replay the same PAYMENT-SIGNATURE");
const replay = await fetch(`${seller.url}/api/quote`, { headers: { "PAYMENT-SIGNATURE": sentHeader } });
check(replay.status === 402, `replayed payment → ${replay.status} (refused)`);

console.log("5. An offer above the cap");
const signsBefore5 = signs;
let capErr = null;
try { await payFetch(`${seller.url}/api/expensive`); } catch (e) { capErr = e; }
check(!!capErr && signs === signsBefore5, `0.001 xGAS offer refused before signing: ${capErr?.message.slice(0, 160)}`);

console.log("6. On chain");
const rc = await pub.waitForTransactionReceipt({ hash: settle.transaction });
const logs = parseEventLogs({ abi: xgas, logs: rc.logs.filter((l) => l.address.toLowerCase() === T4.xGAS.toLowerCase()) });
const tr = logs.find((l) => l.eventName === "Transfer");
const au = logs.find((l) => l.eventName === "AuthorizationUsed");
check(rc.status === "success", `settlement ${rc.transactionHash} block ${rc.blockNumber}, gasUsed ${rc.gasUsed}, fee ${formatEther(rc.gasUsed * rc.effectiveGasPrice)} GAS paid by ${rc.from}`);
check(rc.from.toLowerCase() === String(seller.signers["eip155:*"][0]).toLowerCase(), "sent by Launa's facilitator signer");
check(tr && tr.args.from.toLowerCase() === buyer.address.toLowerCase() && tr.args.to.toLowerCase() === payTo.toLowerCase() && tr.args.value === PRICE,
  `xGAS Transfer buyer → payee ${tr ? formatEther(tr.args.value) : "?"} xGAS`);
check(au && au.args.authorizer.toLowerCase() === buyer.address.toLowerCase(), "AuthorizationUsed for the buyer (nonce spent)");
const [bx1, px1, bg1] = await Promise.all([xbal(buyer.address), xbal(payTo), pub.getBalance({ address: buyer.address })]);
const paid = bx0 - bx1;
console.log(`  buyer xGAS ${formatEther(bx0)} → ${formatEther(bx1)}; payee xGAS ${formatEther(px0)} → ${formatEther(px1)}; buyer native GAS ${formatEther(bg0)} → ${formatEther(bg1)}`);
check(bg0 === bg1, "buyer spent no native GAS");
check(paid === PRICE * BigInt(process.env.EXPECT_LAUNA === "pays" ? 2 : 1), `buyer paid ${formatEther(paid)} xGAS in total`);
seller.close();
console.log(failed ? "RESULT FAIL" : "RESULT PASS");
process.exit(failed);
