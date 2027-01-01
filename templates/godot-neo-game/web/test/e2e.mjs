// Headless test of the exported web build (../build) in Chromium, with stand-in wallets injected into the page:
//   N3:    a NEP-21 provider shaped like NeoLine (announces on Neo.DapiProvider.request, hash without 0x, G101) that
//          signs NEP-20 logins and invocations in this Node process with a NeoGo PUBLIC test wallet (neon-js/dappkit).
//   Neo X: an EIP-1193 provider that forwards to Anvil, which signs for its own dev accounts (no keys here).
// Usage: N3_WALLET_PASSWORD=two node e2e.mjs <server url> <chain n3|neox> <rpc> [<nep6 wallet> <address>]
// E2E_MODE=unknown: the stand-in wallet returns a transaction id without sending anything, and the page must report
// "outcome unknown" and not pay again.
// Local chains only. Exit code = number of failed checks.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { NeonInvoker } from "@cityofzion/neon-dappkit";
import { wallet, u } from "@cityofzion/neon-js";

const [SERVER, CHAIN, RPC, WALLET, ADDRESS] = process.argv.slice(2);
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(RPC ?? "")) { console.error("local RPC only"); process.exit(2); }
const BUILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "build");
const rpc = async (method, params) => {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now() % 1e9, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.result;
};
const UNKNOWN = process.env.E2E_MODE === "unknown";
const fakeTx = () => "0x" + Array.from({ length: 32 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, "0")).join("");
const seen = { invokes: [], txs: [], auth: 0, signs: 0 };
let handlers = {};

// NeoGo's published privnet accounts only (keys in the neo-go repo, .docker/wallets): never open any other wallet.
const PUBLIC_TEST_ACCOUNTS = ["Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn", "NMUedC8TSV2rE17wGguSvPk9XcmHSaT275", "NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo"];
if (CHAIN === "n3") {
  if (!PUBLIC_TEST_ACCOUNTS.includes(ADDRESS)) { console.error(`refused: ${ADDRESS} is not one of NeoGo's public test accounts`); process.exit(2); }
  const nep6 = JSON.parse(await fs.readFile(WALLET, "utf8"));
  const account = new wallet.Account(nep6.accounts.find((a) => a.address === ADDRESS).key);
  await account.decrypt(process.env.N3_WALLET_PASSWORD ?? "");      // public test wallet only; key never printed
  const MAGIC = (await rpc("getversion", [])).protocol.network;
  const invoker = await NeonInvoker.init({ rpcAddress: RPC, account });
  const varStr = (s) => { const b = Buffer.from(s, "utf8"); return Buffer.concat([Buffer.from([b.length]), b]); };
  handlers = {
    network: () => MAGIC,
    getAccounts: () => [{ address: account.address, hash: account.scriptHash, label: "public test wallet" }],
    // NEP-20 as NeoLine >= 5.9.7 signs it (knowledge/concepts/n3-dapp-wallets.md)
    authenticate: (c) => {
      seen.auth++;
      const ts = Math.floor(Date.now() / 1000);
      const le = (n, bytes) => { const b = Buffer.alloc(bytes); bytes === 8 ? b.writeBigUInt64LE(BigInt(n)) : b.writeUInt32LE(Number(n)); return b; };
      const data = Buffer.concat([le(c.nonce, 8), le(ts, 4), le(MAGIC, 4), Buffer.from(u.reverseHex(account.scriptHash), "hex"),
        varStr(c.action), varStr(c.domain)]);
      const sig = wallet.sign(data.toString("hex"), account.privateKey);   // SHA-256 + P-256, hex r||s
      return { algorithm: "ECDSA-P256", network: MAGIC, pubkey: account.publicKey, address: account.address, nonce: String(c.nonce),
               timestamp: ts, signature: Buffer.from(sig, "hex").toString("base64") };
    },
    invoke: async (invocations, signers, options) => {
      seen.invokes.push({ invocations, signers, options, feeShown: lines.filter((l) => l.startsWith("[game]")).at(-1) ?? "" });
      if (signers?.some((s) => /Global/.test(s.scopes))) throw { code: 10002, message: "test wallet refuses Global" };
      if (UNKNOWN) return { txid: fakeTx() };     // never sent: no node will ever have it
      return invoker.invokeFunction({
        invocations: invocations.map((i) => ({ scriptHash: i.hash, operation: i.operation, args: i.args, abortOnFail: i.abortOnFail })),
        signers: signers.map((s) => ({ scopes: s.scopes })) });
    },
  };
} else {
  const acct = (await rpc("eth_accounts", []))[2];   // Anvil dev account 2: not the server (0) or the C# test player (1)
  const chainId = await rpc("eth_chainId", []);
  handlers = {
    request: async ({ method, params }) => {
      switch (method) {
        case "eth_requestAccounts": case "eth_accounts": return [acct];
        case "eth_chainId": return chainId;
        case "personal_sign": seen.signs++; return rpc("personal_sign", params);   // Anvil signs for its dev account
        case "eth_sendTransaction": seen.txs.push(params[0]); return UNKNOWN ? fakeTx() : rpc("eth_sendTransaction", params);
        default: return rpc(method, params ?? []);
      }
    },
  };
}

const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".pck": "application/octet-stream", ".png": "image/png" };
const srv = http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname.replace(/^\/$/, "/index.html");
  try {
    const data = await fs.readFile(path.join(BUILD, path.normalize(p).replace(/^(\.\.[/\\])+/, "")));
    res.writeHead(200, { "content-type": types[path.extname(p)] ?? "application/octet-stream" }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const PAGE = `http://127.0.0.1:${srv.address().port}/?chain=${CHAIN}&server=${encodeURIComponent(SERVER)}&autorun=${UNKNOWN ? "unknown&paywait=5" : "1"}`;

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const lines = [];
let done;
const finished = new Promise((r) => (done = r));
page.on("console", (m) => { const t = m.text(); lines.push(t); if (/^(E2E|\[game\])/.test(t)) console.log("    " + t); if (t === "E2E DONE") done(); });
page.on("pageerror", (e) => console.log("    page error: " + e));
await page.exposeFunction("__wallet", async (method, args) => {
  try { return { ok: await handlers[method](...args) }; } catch (e) { return { err: { code: e.code, message: e.message } }; }
});
await page.addInitScript((chain) => {
  const fwd = (m) => async (...a) => { const r = await window.__wallet(m, a); if (r.err) throw r.err; return r.ok; };
  if (chain === "n3") {
    const provider = { name: "StandInWallet", version: "0.0.1", dapiVersion: "1.0", compatibility: ["NEP-17", "NEP-20", "NEP-21"],
      network: 0, getAccounts: fwd("getAccounts"), authenticate: fwd("authenticate"), invoke: fwd("invoke") };
    window.addEventListener("Neo.DapiProvider.request", async () => {
      provider.network = await window.__wallet("network", []).then((r) => r.ok);
      window.dispatchEvent(new CustomEvent("Neo.DapiProvider.ready", { detail: { provider } }));
    });
  } else {
    window.ethereum = { isMetaMask: false, request: fwd("request"), on() {}, removeListener() {} };
  }
}, CHAIN);
await page.goto(PAGE);
await Promise.race([finished, new Promise((r) => setTimeout(r, 240000))]);
await browser.close(); srv.close();

let fails = lines.filter((l) => l.startsWith("E2E FAIL")).length;
const check = (ok, name, detail = "") => { console.log(`    ${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`); if (!ok) fails++; };
check(lines.includes("E2E DONE"), "web build ran every step");
if (UNKNOWN) {
  check(lines.filter((l) => l.startsWith("E2E PASS")).length === (CHAIN === "n3" ? 6 : 4), "every in-game check passed");
  if (CHAIN === "n3") check(seen.invokes[0]?.options?.validUntilBlock > 30, "payment asked for a short lifetime (G216)", JSON.stringify(seen.invokes[0]?.options));
  check(seen.invokes.length + seen.txs.length === 1, "the wallet was asked to pay once, not again after \"unknown\"", `${seen.invokes.length + seen.txs.length} payment request(s)`);
} else {
check(lines.filter((l) => l.startsWith("E2E PASS")).length === 5, "5 in-game checks passed");
if (CHAIN === "n3") {
  const inv = seen.invokes[0];
  check(seen.auth === 1, "wallet was asked to sign one NEP-20 login");
  check(inv?.invocations[0].abortOnFail === true && inv?.signers[0].scopes === "CalledByEntry" && inv?.invocations[0].operation === "transfer",
    "payment: GAS transfer with abortOnFail + CalledByEntry", JSON.stringify(inv?.signers));
  const fee = /Fee about [0-9.]+ GAS \(system ([0-9.]+) \+ network ([0-9.]+)\)/.exec(inv?.feeShown ?? "");
  check(!!fee, "fee shown before the wallet opened (G182)", inv?.feeShown);
  const payTx = /pay (0x[0-9a-f]{64})/.exec(lines.find((l) => l.startsWith("E2E PASS paid action")) ?? "")?.[1];
  const sent = payTx ? await rpc("getrawtransaction", [payTx, true]) : null;
  const dat = (g) => Math.round(Number(g) * 1e8);
  check(fee && sent && dat(fee[1]) === Number(sent.sysfee) && dat(fee[2]) === Number(sent.netfee),
    "fee preview = the sent transaction's fees", `preview ${fee?.[1]} + ${fee?.[2]}, sent ${sent?.sysfee} + ${sent?.netfee} datoshi`);
} else {
  const tx = seen.txs[0] ?? {};
  check(seen.signs === 1, "wallet was asked for one personal_sign login");
  check(BigInt(tx.maxPriorityFeePerGas ?? 0) >= 20_000_000_000n && BigInt(tx.maxFeePerGas ?? 0) >= 40_000_000_000n,
    "payment sent with Neo X fees (tip >= 20 gwei, cap >= 40 gwei)", `${tx.maxPriorityFeePerGas} / ${tx.maxFeePerGas}`);
}
}
console.log(`${fails === 0 ? "web e2e passed" : fails + " failed"}`);
process.exit(fails);
