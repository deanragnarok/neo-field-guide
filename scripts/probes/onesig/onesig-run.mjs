// Runs @cityofzion/onesig v0.2.0 itself: derive a session wallet from a Foundry keystore owner (headless
// RFC-6979 signer via `cast wallet sign`), check re-derivation, the determinism guard, the provider path,
// the signature quirks of G167, and send a payment from the session wallet on Anvil and (T4=1) on Neo X T4.
//
//   ANVIL_PORT=18645 OWNER=<keystore> PAYEE=<keystore or 0x address> [T4=1 FUND=0.02 PAY=0.005] node onesig-run.mjs
//
// Keys: the owner's key stays in its keystore (this code only sees the password file's path). The derived
// session key lives only in memory and is never printed. Anvil's well-known dev keys are public test keys.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import {
  buildMessage, deriveFromSignature, deriveSessionWallet, assertDeterministic, NonDeterministicWalletError,
} from "@cityofzion/onesig";
import {
  createPublicClient, createWalletClient, defineChain, http, parseEther, formatEther, formatGwei,
  verifyMessage, toHex, hexToBytes, bytesToHex, keccak256, toBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1";

const ANVIL_PORT = Number(process.env.ANVIL_PORT ?? 18645);
const OWNER = process.env.OWNER ?? "t4-account";
const PAYEE = process.env.PAYEE ?? "t4-account-2";
const APP = process.env.APP ?? "onesig-probe T4"; // network in `app`: G167 fix
const T4_RPC = process.env.T4_RPC ?? "https://neoxt4seed1.ngd.network";
// Anvil's default dev accounts #0 and #1 (public test keys printed by every `anvil` start).
const ANVIL_KEY0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const ANVIL_KEY1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f3603b6b78690d";

let failed = 0;
const check = (name, ok, info = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? ` — ${info}` : ""}`); if (!ok) failed++; };

// --- owner signer: a Foundry keystore through cast (RFC-6979, like MetaMask/Ledger) ---
function castFlags(name) {
  const pw = `${process.env.NEOX_PASSWORD_DIR ?? `${homedir()}/.foundry/password-files`}/${name}`;
  return ["--account", name, ...(existsSync(pw) ? ["--password-file", pw] : [])];
}
const cast = (args) => {
  try { return execFileSync("cast", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim(); }
  catch (e) { throw new Error(`cast ${args[0]} ${args[1] ?? ""} failed: ${e.stdout?.toString()} ${e.stderr?.toString()}`); }
};
const addrOf = (x) => (/^0x[0-9a-fA-F]{40}$/.test(x) ? x : cast(["wallet", "address", ...castFlags(x)]));
let ownerSigns = 0;
const ownerSign = async (message) => { ownerSigns++; return cast(["wallet", "sign", ...castFlags(OWNER), message]); };

const owner = addrOf(OWNER);
const payee = addrOf(PAYEE);
const params = { app: APP, owner };

// --- 1. message, derive, re-derive, determinism guard (no chain needed) ---
const msg = buildMessage(params);
console.log("message the owner signs:\n" + msg.split("\n").map((l) => "  | " + l).join("\n"));
check("message names no chain id", !/chain/i.test(msg) && !msg.includes("12227332"));

const sw = await assertDeterministic({ ...params, signMessage: ownerSign }); // signs twice
check("assertDeterministic passes for an RFC-6979 keystore signer", ownerSigns === 2, `session wallet ${sw.address}`);
const again = await deriveSessionWallet({ ...params, signMessage: ownerSign });
check("re-derivation gives the same wallet", again.address === sw.address);
const sig = await ownerSign(msg);
check("deriveFromSignature(signature) = deriveSessionWallet", deriveFromSignature(sig, params).address === sw.address);
check("wallet = keccak256(signature) (SPEC §4)", privateKeyToAccount(keccak256(sig)).address === sw.address);
const otherApp = await deriveSessionWallet({ ...params, app: "onesig-probe", signMessage: ownerSign });
check("another app string → another wallet", otherApp.address !== sw.address);
const idx1 = deriveFromSignature(await ownerSign(buildMessage({ ...params, index: 1 })), { ...params, index: 1 });
check("index 1 → another wallet", idx1.address !== sw.address);

// --- 2. non-deterministic signer (random nonce, like an ERC-1271 smart wallet's) is refused ---
const ndKey = hexToBytes(ANVIL_KEY1);
const ndOwner = privateKeyToAccount(ANVIL_KEY1).address;
const randomNonceSign = async (m) => {
  const hash = hexToBytes(keccak256(toBytes(`\x19Ethereum Signed Message:\n${toBytes(m).length}${m}`)));
  const s = secp256k1.sign(hash, ndKey, { extraEntropy: true });
  return bytesToHex(new Uint8Array([...s.toCompactRawBytes(), 27 + s.recovery]));
};
try {
  await assertDeterministic({ app: APP, owner: ndOwner, signMessage: randomNonceSign });
  check("assertDeterministic refuses a random-nonce signer", false, "no error");
} catch (e) {
  check("assertDeterministic refuses a random-nonce signer", e instanceof NonDeterministicWalletError, e.constructor.name);
}

// --- 3. signature quirks (G167) with onesig's own code ---
const bytes = hexToBytes(sig);
const v01 = bytesToHex(new Uint8Array([...bytes.slice(0, 64), bytes[64] - 27]));
check("v 0/1 form still verifies for the owner", await verifyMessage({ address: owner, message: msg, signature: v01 }));
let v01Addr; try { v01Addr = deriveFromSignature(v01, params).address; } catch (e) { v01Addr = `throws ${e.message}`; }
check("v 0/1 form derives a different wallet (not normalised)", v01Addr !== sw.address, String(v01Addr));
const n = secp256k1.CURVE.n;
const r = bytes.slice(0, 32), s = BigInt(bytesToHex(bytes.slice(32, 64)));
const highS = bytesToHex(new Uint8Array([...r, ...hexToBytes(toHex(n - s, { size: 32 })), bytes[64] === 27 ? 28 : 27]));
let hsAddr; try { hsAddr = deriveFromSignature(highS, params).address; } catch (e) { hsAddr = `throws ${e.message}`; }
check("high-s twin derives a different wallet", hsAddr !== sw.address, String(hsAddr));
const foreign = await privateKeyToAccount(ANVIL_KEY1).signMessage({ message: msg });
let fAddr; try { fAddr = deriveFromSignature(foreign, params).address; } catch (e) { fAddr = `throws ${e.message}`; }
check("deriveFromSignature accepts a signature by someone other than owner (no signer check)", fAddr.startsWith("0x"), String(fAddr));
check("verifyMessage catches that foreign signature", !(await verifyMessage({ address: owner, message: msg, signature: foreign })));

// --- 4. Anvil: EIP-1193 provider path + a payment from the session wallet ---
const anvil = spawn("anvil", ["--port", String(ANVIL_PORT), "--silent"], { stdio: "ignore" });
const anvilUrl = `http://127.0.0.1:${ANVIL_PORT}`;
try {
  const anvilChain = defineChain({ id: 31337, name: "anvil", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [anvilUrl] } } });
  const pubA = createPublicClient({ chain: anvilChain, transport: http() });
  for (let i = 0; ; i++) { try { await pubA.getChainId(); break; } catch { if (i > 50) throw new Error("anvil didn't start"); await new Promise((r) => setTimeout(r, 200)); } }
  let rpcId = 0;
  const provider = { request: async ({ method, params }) => {
    const res = await fetch(anvilUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) }).then((x) => x.json());
    if (res.error) throw new Error(res.error.message); return res.result;
  } };
  const a0 = privateKeyToAccount(ANVIL_KEY0);
  const viaProvider = await deriveSessionWallet({ app: APP, owner: a0.address, provider });
  const viaSigner = deriveFromSignature(await a0.signMessage({ message: buildMessage({ app: APP, owner: a0.address }) }), { app: APP, owner: a0.address });
  check("provider (personal_sign over EIP-1193) = local signer", viaProvider.address === viaSigner.address);

  const fund = createWalletClient({ account: a0, chain: anvilChain, transport: http() });
  await pubA.waitForTransactionReceipt({ hash: await fund.sendTransaction({ to: sw.address, value: parseEther("1") }) });
  const swA = createWalletClient({ account: sw.account, chain: anvilChain, transport: http() });
  const before = await pubA.getBalance({ address: payee });
  const rcA = await pubA.waitForTransactionReceipt({ hash: await swA.sendTransaction({ to: payee, value: parseEther("0.1") }) });
  check("Anvil: session wallet pays", rcA.status === "success" && (await pubA.getBalance({ address: payee })) - before === parseEther("0.1"), rcA.transactionHash);
} finally { anvil.kill(); }

// --- 5. Neo X T4: fund the session wallet from the owner, pay, sweep the rest back ---
if (process.env.T4 === "1") {
  const t4 = defineChain({ id: 12227332, name: "Neo X T4", nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 }, rpcUrls: { default: { http: [T4_RPC] } } });
  const pub = createPublicClient({ chain: t4, transport: http() });
  const FUND = process.env.FUND ?? "0.02", PAY = process.env.PAY ?? "0.005";
  const ownerStart = await pub.getBalance({ address: owner });
  const start = await pub.getBalance({ address: sw.address });
  console.log(`T4 session wallet ${sw.address} balance before: ${formatEther(start)}`);
  if (start < parseEther(FUND) / 2n) {
    const out = cast(["send", "--rpc-url", T4_RPC, "--priority-gas-price", "20gwei", ...castFlags(OWNER), "--value", parseEther(FUND).toString(), sw.address, "--json"]);
    console.log(`T4 fund ${FUND} GAS owner → session: ${JSON.parse(out).transactionHash}`);
  }
  const w = createWalletClient({ account: sw.account, chain: t4, transport: http() });
  const payeeBefore = await pub.getBalance({ address: payee });
  const fees = await pub.estimateFeesPerGas();
  console.log(`viem fee estimate on T4: tip ${formatGwei(fees.maxPriorityFeePerGas)} gwei, cap ${formatGwei(fees.maxFeePerGas)} gwei`);
  const payHash = await w.sendTransaction({ to: payee, value: parseEther(PAY) });
  const rc = await pub.waitForTransactionReceipt({ hash: payHash });
  check("T4: session wallet pays the payee", rc.status === "success" && (await pub.getBalance({ address: payee })) - payeeBefore === parseEther(PAY), payHash);
  const tx = await pub.getTransaction({ hash: payHash });
  check("T4: viem's default tip meets the 20 gwei minimum (G7)", tx.maxPriorityFeePerGas >= 20_000_000_000n, `${formatGwei(tx.maxPriorityFeePerGas)} gwei`);
  // re-derive from scratch on a "new device": same wallet, same balance
  const fresh = await deriveSessionWallet({ ...params, signMessage: ownerSign });
  check("T4: a fresh derivation finds the same funded wallet", fresh.address === sw.address);
  // sweep back to the owner as a legacy tx: it pays exactly gas × gasPrice, so nothing is left (G192)
  const bal = await pub.getBalance({ address: sw.address });
  const gasPrice = (await pub.getGasPrice()) + 20_000_000_000n;
  const sweep = await w.sendTransaction({ to: owner, value: bal - 21000n * gasPrice, gas: 21000n, gasPrice, type: "legacy" });
  await pub.waitForTransactionReceipt({ hash: sweep });
  const left = await pub.getBalance({ address: sw.address });
  console.log(`T4 sweep back to owner: ${sweep}; left in session wallet: ${formatEther(left)} GAS`);
  check("T4: the legacy sweep leaves the session wallet at exactly 0 (G192)", left === 0n, `${formatEther(left)} GAS`);
  const ownerEnd = await pub.getBalance({ address: owner });
  console.log(`T4 owner net: ${formatEther(ownerEnd - ownerStart)} GAS (payment ${PAY} to payee + gas)`);
}

console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
