// Hand relay for AxLabs/neox-bridge-devnet (DEVNET ONLY). The real relayer/validators (bane-labs/bridge) are not
// public, so the devnet can't move anything between its chains by itself. This probe does the relayer's job once:
// it builds the batch, signs the new root with the devnet's *public* validator wallets (checked into the devnet repo,
// like Anvil's dev keys; empty passwords) and submits it as the devnet relayer. It never prints a key.
//
//   npx tsx relay.ts <devnetDir> withdrawals          Neo X -> N3: all native withdrawals N3 hasn't seen yet
//   npx tsx relay.ts <devnetDir> deposits <n3Tx...>   N3 -> Neo X: native deposits from these N3 txs
//   npx tsx relay.ts <devnetDir> claim-n3 <nonce>     N3: claimNative(nonce) for a withdrawal to a contract
//   npx tsx relay.ts <devnetDir> claim-neox <nonce>   Neo X: claimNative(nonce) for a deposit to a contract
//   npx tsx relay.ts <devnetDir> state                both chains' native bridge nonces/roots
// Env: N3_RPC (http://127.0.0.1:40332), NEOX_RPC (http://127.0.0.1:8562).
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { experimental, rpc, sc, tx, u, wallet } from "@cityofzion/neon-js";
import { createPublicClient, http, parseAbi, keccak256, encodePacked, type Address, type Hex } from "viem";

const [dir, cmd, ...rest] = process.argv.slice(2);
if (!dir || !cmd) { console.error("usage: relay.ts <devnetDir> withdrawals|deposits <n3Tx…>|claim-n3 <nonce>|claim-neox <nonce>|state"); process.exit(2); }
const N3_RPC = process.env.N3_RPC ?? "http://127.0.0.1:40332";
const NEOX_RPC = process.env.NEOX_RPC ?? "http://127.0.0.1:8562";
const n3 = new rpc.RPCClient(N3_RPC);
const evm = createPublicClient({ transport: http(NEOX_RPC) });
const n3Addr = JSON.parse(readFileSync(join(dir, "tools/addresses/n3-addresses.json"), "utf8"));
const neoxAddr = JSON.parse(readFileSync(join(dir, "tools/addresses/neox-addresses.json"), "utf8"));
const N3_BRIDGE: string = n3Addr.bridge;
const NEOX_BRIDGE = neoxAddr.bridge as Address;
const N3W = join(dir, "tools/neon3-funding/neon3-wallets");
const EVMW = join(dir, "tools/neox-funding/neox-wallets");

const evmAbi = parseAbi([
  "function nativeBridge() view returns (bool paused, (uint256 nonce, bytes32 root) depositState, (uint256 nonce, bytes32 root) withdrawalState, (uint256 fee, uint256 minAmount, uint256 maxAmount, uint256 maxDeposits, uint256 decimalScalingFactor) config)",
  "event NativeWithdrawal(uint256 indexed nonce, address indexed to, uint256 amount, address from, bytes32 withdrawalHash, bytes32 withdrawalRoot)",
]);

// ---------- helpers
async function n3Account(name: string) { // devnet public NEP-6 wallet, empty password
  const j = JSON.parse(readFileSync(join(N3W, `${name}.json`), "utf8"));
  const a = new wallet.Account(j.accounts[0].key);
  await a.decrypt("", j.scrypt);
  return a;
}
async function n3Read(op: string, args: sc.ContractParam[] = []) {
  const r = await n3.invokeFunction(N3_BRIDGE, op, args);
  if (r.state !== "HALT") throw new Error(`${op}: ${r.exception}`);
  return r.stack[0] as any;
}
const b64hex = (b64: string) => Buffer.from(b64, "base64").toString("hex");
const exactBytes = (hex: string) => sc.ContractParam.byteArray(u.HexString.fromHex(hex, true)); // pushes hex as written
function vmInt(n: bigint): string { // NeoVM integer -> bytes (little-endian, minimal two's complement), as toByteArray(int)
  if (n === 0n) return "";
  let h = n.toString(16); if (h.length % 2) h = "0" + h;
  let le = Buffer.from(h, "hex").reverse();
  if (le[le.length - 1] & 0x80) le = Buffer.concat([le, Buffer.from([0])]);
  return le.toString("hex");
}
async function n3Invoke(signer: wallet.Account, op: string, args: sc.ContractParam[], signerList?: tx.Signer[]) {
  const magic = (await n3.getVersion()).protocol.network;
  const c = new experimental.SmartContract(u.HexString.fromHex(N3_BRIDGE), { networkMagic: magic, rpcAddress: N3_RPC, account: signer });
  const signers = signerList ?? [new tx.Signer({ account: signer.scriptHash, scopes: tx.WitnessScope.CalledByEntry })];
  const test = await c.testInvoke(op, args, signers);
  console.log(`  test ${op}: ${test.state}${test.exception ? " " + test.exception : ""} gas ${test.gasconsumed}`);
  if (test.state !== "HALT") return null;
  const h = await c.invoke(op, args, signers);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try { const log = await n3.getApplicationLog(h); const ex = log.executions[0];
      console.log(`  sent ${op}: ${h} ${ex.vmstate} gas ${ex.gasconsumed}`);
      return { hash: h, log: ex };
    } catch { /* not yet */ }
  }
  throw new Error(`no app log for ${h}`);
}
const cast = (args: string[]) => execFileSync("cast", args, { stdio: ["ignore", "pipe", "inherit"] }).toString().trim();
// The devnet's EVM wallets are ethers keystores with a capital "Crypto" key, which Foundry refuses
// ("missing field `crypto`"): hand cast a copy with the key renamed (nothing is decrypted here).
const ksDir = mkdtempSync(join(tmpdir(), "devnet-ks-"));
function evmKs(name: string) {
  const j = JSON.parse(readFileSync(join(EVMW, `${name}.json`), "utf8"));
  if (j.Crypto && !j.crypto) { j.crypto = j.Crypto; delete j.Crypto; }
  const f = join(ksDir, `${name}.json`); writeFileSync(f, JSON.stringify(j), { mode: 0o600 });
  return ["--keystore", f, "--password", ""];
}
const castJson = (out: string) => { const j = JSON.parse(out); return j.schema_version !== undefined ? j.data : j; }; // Foundry 1.10 envelope (G104)

async function state() {
  const nb = await evm.readContract({ address: NEOX_BRIDGE, abi: evmAbi, functionName: "nativeBridge" });
  const s = {
    n3: { depositNonce: BigInt((await n3Read("nativeDepositNonce")).value), depositRoot: b64hex((await n3Read("nativeDepositRoot")).value ?? ""),
          withdrawalNonce: BigInt((await n3Read("nativeWithdrawalNonce")).value), withdrawalRoot: b64hex((await n3Read("nativeWithdrawalRoot")).value ?? "") },
    neox: { depositNonce: nb[1].nonce, depositRoot: nb[1].root, withdrawalNonce: nb[2].nonce, withdrawalRoot: nb[2].root, scaling: nb[3].decimalScalingFactor },
  };
  return s;
}

// ---------- commands
if (cmd === "state") {
  const s = await state();
  console.log(`N3    deposit nonce ${s.n3.depositNonce} root ${s.n3.depositRoot || "(empty)"} | withdrawal nonce ${s.n3.withdrawalNonce} root ${s.n3.withdrawalRoot || "(empty)"}`);
  console.log(`Neo X deposit nonce ${s.neox.depositNonce} root ${s.neox.depositRoot} | withdrawal nonce ${s.neox.withdrawalNonce} root ${s.neox.withdrawalRoot}`);
}

if (cmd === "withdrawals") { // Neo X -> N3
  const s = await state();
  if (s.neox.withdrawalNonce <= s.n3.withdrawalNonce) { console.log("nothing to relay"); process.exit(0); }
  const logs = await evm.getContractEvents({ address: NEOX_BRIDGE, abi: evmAbi, eventName: "NativeWithdrawal", fromBlock: 0n });
  const ws = logs.map((l) => l.args as any).filter((a) => a.nonce > s.n3.withdrawalNonce).sort((a, b) => Number(a.nonce - b.nonce));
  for (const w of ws) console.log(`  withdrawal nonce ${w.nonce} to ${w.to} amount ${w.amount} (N3 units)`);
  const withdrawals = sc.ContractParam.array(...ws.map((w) => sc.ContractParam.array(
    sc.ContractParam.integer(w.nonce.toString()),
    sc.ContractParam.hash160(w.to.slice(2).toLowerCase()),       // display order (G73): neon pushes it in stored order
    sc.ContractParam.integer(w.amount.toString()))));
  const magic = BigInt((await n3.getVersion()).protocol.network);
  const linked = BigInt((await n3Read("linkedChainId")).value);
  const evmRoot = s.neox.withdrawalRoot.slice(2);
  const relayer = await n3Account("relayer");
  for (const [label, root] of [["as on Neo X", evmRoot], ["byte-reversed", Buffer.from(evmRoot, "hex").reverse().toString("hex")]] as const) {
    console.log(`root ${label}: ${root}`);
    const msg = vmInt(magic) + vmInt(linked) + root;
    const sigs: { key: sc.ContractParam; value: sc.ContractParam }[] = [];
    for (const v of ["validator01", "validator02"]) {
      const a = await n3Account(v);
      sigs.push({ key: sc.ContractParam.publicKey(a.publicKey), value: exactBytes(wallet.sign(msg, a.privateKey)) });
    }
    const r = await n3Invoke(relayer, "withdrawNative", [exactBytes(root), sc.ContractParam.map(...sigs), withdrawals]);
    if (r) {
      for (const n of r.log.notifications) console.log(`  event ${n.eventname} ${JSON.stringify(n.state.value).slice(0, 300)}`);
      break;
    }
  }
}

if (cmd === "deposits") { // N3 -> Neo X
  const s = await state();
  const deps: { nonce: bigint; to: Address; amount: bigint }[] = [];
  for (const h of rest) {
    const log = await n3.getApplicationLog(h);
    for (const n of log.executions[0].notifications) {
      if (n.contract.replace(/^0x/, "").toLowerCase() !== N3_BRIDGE.replace(/^0x/, "").toLowerCase() || n.eventname !== "NativeDeposit") continue;
      const v = n.state.value as any[];
      console.log(`  N3 NativeDeposit ${JSON.stringify(v)}`);
      deps.push({ nonce: BigInt(v[0].value), to: ("0x" + b64hex(v[1].value)) as Address, amount: BigInt(v[2].value) }); // Nonce, Recipient, Amount, Depositor, DepositHash, NewDepositRoot
    }
  }
  if (!deps.length) { console.log("no NativeDeposit events"); process.exit(1); }
  deps.sort((a, b) => Number(a.nonce - b.nonce));
  const n3Root = s.n3.depositRoot;
  const chainId = BigInt(await evm.getChainId());
  for (const [label, root] of [["as on N3", n3Root], ["byte-reversed", Buffer.from(n3Root, "hex").reverse().toString("hex")]] as const) {
    for (const toOrder of ["as event", "reversed"]) {
      const ds = deps.map((d) => ({ ...d, to: toOrder === "as event" ? d.to : ("0x" + Buffer.from(d.to.slice(2), "hex").reverse().toString("hex")) as Address }));
      const r = ("0x" + root) as Hex;
      const inner = keccak256(encodePacked(["uint256", "bytes32"], [chainId, r]));
      const sigs = ["validator01", "validator02"].map((v) => { const sig = cast(["wallet", "sign", ...evmKs(v), inner]); return `(${parseInt(sig.slice(130, 132), 16)},0x${sig.slice(2, 66)},0x${sig.slice(66, 130)})`; });
      const depArg = "[" + ds.map((d) => `(${d.nonce},${d.to},${d.amount})`).join(",") + "]";
      const args = ["depositNative(bytes32,(uint8,bytes32,bytes32)[],(uint256,address,uint256)[])", r, `[${sigs.join(",")}]`, depArg];
      const relayerAddr = "0x" + JSON.parse(readFileSync(join(EVMW, "relayer.json"), "utf8")).address;
      let ok = true;
      try { cast(["call", NEOX_BRIDGE, ...args, "--from", relayerAddr, "--rpc-url", NEOX_RPC]); } catch { ok = false; }
      console.log(`root ${label}, to ${toOrder}: simulate ${ok ? "OK" : "reverted"}`);
      if (!ok) continue;
      const out = cast(["send", NEOX_BRIDGE, ...args, ...evmKs("relayer"), "--rpc-url", NEOX_RPC, "--priority-gas-price", "20gwei", "--gas-price", "40gwei", "--json"]);
      const rc = castJson(out);
      console.log(`  sent depositNative ${rc.transactionHash} status ${rc.status} gasUsed ${BigInt(rc.gasUsed)}`);
      process.exit(0);
    }
  }
  process.exit(1);
}

if (cmd === "deposit-n3") { // N3 -> Neo X: depositNative(from, to, amount, maxFee) from the devnet deployer
  const [to, amount, scope] = rest; // to = EVM address (0x…), amount in GAS datoshi, scope "custom" (default) or "entry"
  const from = await n3Account("deployer");
  const fee = (await n3Read("nativeDepositFee")).value;
  const GAS = "d2a4cff31913016155e38e474a2c06d08be276cf";
  const signers = scope === "entry"
    ? [new tx.Signer({ account: from.scriptHash, scopes: tx.WitnessScope.CalledByEntry })]
    : [new tx.Signer({ account: from.scriptHash, scopes: tx.WitnessScope.CustomContracts, allowedContracts: [GAS, N3_BRIDGE] })]; // G42
  console.log(`deposit ${amount} datoshi from ${from.address} to ${to}, fee ${fee}, scope ${scope ?? "custom"}`);
  const r = await n3Invoke(from, "depositNative", [sc.ContractParam.hash160(from.scriptHash), sc.ContractParam.hash160(to.slice(2).toLowerCase()),
    sc.ContractParam.integer(amount), sc.ContractParam.integer(fee)], signers);
  if (r) for (const n of r.log.notifications) console.log(`  event ${n.eventname} ${JSON.stringify(n.state.value).slice(0, 400)}`);
}

if (cmd === "deploy-sink") { // Neo X: a 1-byte contract (STOP) that accepts any value: a contract recipient for deposits
  const out = cast(["send", ...evmKs("deployer"), "--rpc-url", NEOX_RPC, "--priority-gas-price", "20gwei", "--gas-price", "40gwei", "--json", "--create", "0x6001600c60003960016000f300"]);
  console.log(castJson(out).contractAddress);
}

if (cmd === "withdraw-neox") { // Neo X -> N3: withdrawNative(_to, maxFee) from the devnet deployer; _to = N3 script hash in display order (G73)
  const [n3To, amountGas] = rest;
  const to = wallet.isAddress(n3To) ? "0x" + wallet.getScriptHashFromAddress(n3To) : n3To;
  const nb = await evm.readContract({ address: NEOX_BRIDGE, abi: evmAbi, functionName: "nativeBridge" });
  const fee = nb[3].fee;
  const value = BigInt(Math.round(Number(amountGas) * 1e8)) * 10n ** 10n + fee;
  console.log(`withdraw ${amountGas} GAS to ${n3To} (_to ${to}), fee ${fee} wei`);
  const out = cast(["send", NEOX_BRIDGE, "withdrawNative(address,uint256)", to, fee.toString(), "--value", value.toString(), ...evmKs("deployer"),
    "--rpc-url", NEOX_RPC, "--priority-gas-price", "20gwei", "--gas-price", "40gwei", "--json"]);
  const rc = castJson(out); console.log(`  sent withdrawNative ${rc.transactionHash} status ${rc.status} gasUsed ${BigInt(rc.gasUsed)}`);
}

if (cmd === "claim-n3") {
  const any = await n3Account("deployer");
  const r = await n3Invoke(any, "claimNative", [sc.ContractParam.integer(rest[0])]);
  if (r) for (const n of r.log.notifications) console.log(`  event ${n.eventname} ${JSON.stringify(n.state.value).slice(0, 300)}`);
}

if (cmd === "claim-neox") {
  const out = cast(["send", NEOX_BRIDGE, "claimNative(uint256)", rest[0], ...evmKs("deployer"), "--rpc-url", NEOX_RPC, "--priority-gas-price", "20gwei", "--gas-price", "40gwei", "--json"]);
  const rc = castJson(out); console.log(`  sent claimNative ${rc.transactionHash} status ${rc.status}`);
}
