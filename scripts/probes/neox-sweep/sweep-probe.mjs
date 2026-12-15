// Emptying an EVM account on Neo X: an EIP-1559 send of `balance − gas × maxFeePerGas` leaves
// `gas × (maxFeePerGas − price paid)` behind; a legacy-type send at a fixed gasPrice leaves exactly 0 (G192).
//
//   node sweep-probe.mjs                                   # Anvil with a 20 gwei base fee, no spend
//   T4=1 OWNER=<keystore> node sweep-probe.mjs             # Neo X T4: spends about 0.003 GAS of OWNER's
//
// Two throwaway accounts A and B are made in memory for the run (keys never printed or saved). OWNER funds A;
// A sends "everything" to B the EIP-1559 way; B sends everything back to OWNER the legacy way. The dust left on
// A is the gotcha (lost on T4: it is less than any transfer's fee). On Anvil, OWNER is dev account #0 (unlocked).
// cast reads OWNER's password from $NEOX_PASSWORD_DIR/<OWNER> (default ~/.foundry/password-files/<OWNER>) if present.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, defineChain, http, parseEther, formatEther, formatGwei } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const T4 = process.env.T4 === "1";
const RPC = T4 ? (process.env.T4_RPC ?? "https://neoxt4seed1.ngd.network") : `http://127.0.0.1:${process.env.ANVIL_PORT ?? 18647}`;
const CHAIN_ID = T4 ? 12227332 : 31337;
const FUND = parseEther(process.env.FUND ?? "0.003");
const MIN_TIP = 20_000_000_000n;   // Neo X minimum tip (G7)
let failed = 0;
const check = (ok, m, extra = "") => { console.log(`  ${ok ? "✅" : "❌"} ${m}${extra ? " — " + extra : ""}`); if (!ok) failed++; };

const castFlags = (name) => {
  const pw = `${process.env.NEOX_PASSWORD_DIR ?? `${homedir()}/.foundry/password-files`}/${name}`;
  return ["--account", name, ...(existsSync(pw) ? ["--password-file", pw] : [])];
};
const cast = (args) => execFileSync("cast", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

let anvil;
if (!T4) {
  anvil = spawn("anvil", ["--port", RPC.split(":").pop(), "--silent", "--block-base-fee-per-gas", "20000000000"], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1500));
}
const chain = defineChain({ id: CHAIN_ID, name: `chain ${CHAIN_ID}`, nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain, transport: http(RPC) });

async function fees() {
  const block = await pub.getBlock();
  const base = block.baseFeePerGas > MIN_TIP ? block.baseFeePerGas : MIN_TIP;   // Neo X base fee floor 20 gwei
  return { base, tip: MIN_TIP, maxFeePerGas: 2n * base + MIN_TIP };
}

try {
  if (!T4) for (let i = 0; ; i++) { try { await pub.getChainId(); break; } catch { if (i > 30) throw new Error("anvil didn't start"); await new Promise((r) => setTimeout(r, 200)); } }
  const owner = T4 ? cast(["wallet", "address", ...castFlags(process.env.OWNER ?? (() => { throw new Error("set OWNER=<keystore>"); })())])
                   : "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
  const A = privateKeyToAccount(generatePrivateKey()), B = privateKeyToAccount(generatePrivateKey());
  console.log(`${T4 ? "Neo X T4" : "Anvil"}: owner ${owner}, A ${A.address}, B ${B.address}`);
  const ownerStart = await pub.getBalance({ address: owner });

  // fund A
  if (T4) {
    const out = JSON.parse(cast(["send", "--rpc-url", RPC, "--priority-gas-price", "20gwei", ...castFlags(process.env.OWNER), "--value", FUND.toString(), A.address, "--json"]));
    console.log(`  fund ${formatEther(FUND)} GAS owner → A: ${out.transactionHash}`);
  } else {
    const f = await fees();
    const hash = await createWalletClient({ account: owner, chain, transport: http(RPC) })
      .sendTransaction({ to: A.address, value: FUND, maxFeePerGas: f.maxFeePerGas, maxPriorityFeePerGas: f.tip });
    await pub.waitForTransactionReceipt({ hash });
  }

  console.log("== EIP-1559: A sends balance − 21000 × maxFeePerGas to B");
  const balA = await pub.getBalance({ address: A.address });
  const f1 = await fees();
  const h1 = await createWalletClient({ account: A, chain, transport: http(RPC) })
    .sendTransaction({ to: B.address, value: balA - 21000n * f1.maxFeePerGas, gas: 21000n, maxFeePerGas: f1.maxFeePerGas, maxPriorityFeePerGas: f1.tip });   // review-ok: EVM-SWEEP-DUST this probe shows the dust on purpose
  const r1 = await pub.waitForTransactionReceipt({ hash: h1 });
  const leftA = await pub.getBalance({ address: A.address });
  const expectA = 21000n * (f1.maxFeePerGas - r1.effectiveGasPrice);
  console.log(`  ${h1}: cap ${formatGwei(f1.maxFeePerGas)} gwei, price paid ${formatGwei(r1.effectiveGasPrice)} gwei`);
  check(leftA === expectA && leftA > 0n, "A is NOT empty: 21000 × (cap − price paid) stays behind", `${formatEther(leftA)} GAS`);
  check(leftA < 21000n * f1.maxFeePerGas, "…and it is less than one transfer's fee, so it can never be sent");

  console.log("== legacy: B sends balance − 21000 × gasPrice to the owner");
  const balB = await pub.getBalance({ address: B.address });
  const f2 = await fees();
  const gasPrice = f2.base + f2.base / 8n + f2.tip;   // next block's highest base fee + tip
  const h2 = await createWalletClient({ account: B, chain, transport: http(RPC) })
    .sendTransaction({ to: owner, value: balB - 21000n * gasPrice, gas: 21000n, gasPrice, type: "legacy" });
  const r2 = await pub.waitForTransactionReceipt({ hash: h2 });
  console.log(`  ${h2}: gasPrice ${formatGwei(gasPrice)} gwei, price paid ${formatGwei(r2.effectiveGasPrice)} gwei`);
  check(r2.status === "success" && (await pub.getBalance({ address: B.address })) === 0n, "B is exactly 0");
  check(r2.effectiveGasPrice === gasPrice, "a legacy transaction pays its whole gasPrice (fee known in advance)");
  console.log(`owner net: ${formatEther((await pub.getBalance({ address: owner })) - ownerStart)} GAS (3 fees + A's dust)`);
} catch (e) { console.log("  ❌ " + (e.shortMessage ?? e.message)); failed++; }
finally { anvil?.kill(); }
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
