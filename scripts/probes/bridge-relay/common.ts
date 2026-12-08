// Shared helpers for the devnet hand relays (relay.ts = native bridge, token.ts = token bridge, message.ts = message
// bridge). DEVNET ONLY: signs with the public validator/relayer wallets checked into AxLabs/neox-bridge-devnet
// (empty passwords, like Anvil's dev keys). Never prints a key.
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { experimental, rpc, sc, tx, u, wallet } from "@cityofzion/neon-js";
import { createPublicClient, http, keccak256, encodePacked, type Address, type Hex } from "viem";

export { sc, tx, u, wallet };
export const N3_RPC = process.env.N3_RPC ?? "http://127.0.0.1:40332";
export const NEOX_RPC = process.env.NEOX_RPC ?? "http://127.0.0.1:8562";
export const n3 = new rpc.RPCClient(N3_RPC);
export const evm = createPublicClient({ transport: http(NEOX_RPC) });
export const GAS_N3 = "d2a4cff31913016155e38e474a2c06d08be276cf";
export const NEO_N3 = "ef4073a0f2b305a38ec4050e4d3d28bc40ea63f5";

export function devnet(dir: string) {
  const n3Addr = JSON.parse(readFileSync(join(dir, "tools/addresses/n3-addresses.json"), "utf8"));
  const neoxAddr = JSON.parse(readFileSync(join(dir, "tools/addresses/neox-addresses.json"), "utf8"));
  return {
    dir, n3Addr, neoxAddr,
    N3W: join(dir, "tools/neon3-funding/neon3-wallets"),
    EVMW: join(dir, "tools/neox-funding/neox-wallets"),
  };
}
export type Devnet = ReturnType<typeof devnet>;

// ---------- N3
export async function n3Account(d: Devnet, name: string) { // devnet public NEP-6 wallet, empty password
  const j = JSON.parse(readFileSync(join(d.N3W, `${name}.json`), "utf8"));
  const a = new wallet.Account(j.accounts[0].key);
  await a.decrypt("", j.scrypt);
  return a;
}
export async function n3Read(contract: string, op: string, args: sc.ContractParam[] = []) {
  const r = await n3.invokeFunction(contract, op, args);
  if (r.state !== "HALT") throw new Error(`${op}: ${r.exception}`);
  return r.stack[0] as any;
}
export const b64hex = (b64: string) => Buffer.from(b64, "base64").toString("hex");
export const revHex = (h: string) => Buffer.from(h.replace(/^0x/, ""), "hex").reverse().toString("hex");
export const exactBytes = (hex: string) => sc.ContractParam.byteArray(u.HexString.fromHex(hex.replace(/^0x/, ""), true)); // pushes hex as written
export function vmInt(n: bigint): string { // NeoVM integer -> bytes (little-endian, minimal two's complement), as toByteArray(int)
  if (n === 0n) return "";
  let h = n.toString(16); if (h.length % 2) h = "0" + h;
  let le = Buffer.from(h, "hex").reverse();
  if (le[le.length - 1] & 0x80) le = Buffer.concat([le, Buffer.from([0])]);
  return le.toString("hex");
}
export async function n3Invoke(contract: string, signer: wallet.Account, op: string, args: sc.ContractParam[], signerList?: tx.Signer[]) {
  const magic = (await n3.getVersion()).protocol.network;
  const c = new experimental.SmartContract(u.HexString.fromHex(contract), { networkMagic: magic, rpcAddress: N3_RPC, account: signer });
  const signers = signerList ?? [new tx.Signer({ account: signer.scriptHash, scopes: tx.WitnessScope.CalledByEntry })];
  const test = await c.testInvoke(op, args, signers);
  console.log(`  test ${op}: ${test.state}${test.state !== "HALT" && test.exception ? " " + test.exception : ""} gas ${test.gasconsumed}`);
  if (test.state !== "HALT") return null;
  const h = await c.invoke(op, args, signers);
  return { hash: h, log: await n3WaitLog(h, op) };
}
export async function n3WaitLog(h: string, label = "tx") {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try { const log = await n3.getApplicationLog(h); const ex = log.executions[0];
      console.log(`  sent ${label}: ${h} ${ex.vmstate}${ex.exception ? " " + ex.exception : ""} gas ${ex.gasconsumed}`);
      return ex;
    } catch { /* not yet */ }
  }
  throw new Error(`no app log for ${h}`);
}
export async function n3Events(h: string, contract: string, name: string) {
  const log = await n3.getApplicationLog(h);
  const c = contract.replace(/^0x/, "").toLowerCase();
  return log.executions[0].notifications
    .filter((n: any) => n.contract.replace(/^0x/, "").toLowerCase() === c && n.eventname === name)
    .map((n: any) => n.state.value as any[]);
}
// N3 side of the validator signature (BridgeManagement.verifyValidatorSignatures): secp256r1 + SHA-256 over
// toByteArray(network magic) ‖ toByteArray(linkedChainId) ‖ root, 64-byte r‖s, as Map<pubkey, sig>.
export async function n3ValidatorSigs(d: Devnet, linkedChainId: bigint, rootHex: string) {
  const magic = BigInt((await n3.getVersion()).protocol.network);
  const msg = vmInt(magic) + vmInt(linkedChainId) + rootHex.replace(/^0x/, "");
  const sigs: { key: sc.ContractParam; value: sc.ContractParam }[] = [];
  for (const v of ["validator01", "validator02"]) {
    const a = await n3Account(d, v);
    sigs.push({ key: sc.ContractParam.publicKey(a.publicKey), value: exactBytes(wallet.sign(msg, a.privateKey)) });
  }
  return sc.ContractParam.map(...sigs);
}

// ---------- Neo X (cast with the devnet keystores)
export const cast = (args: string[]) => execFileSync("cast", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
export function castTry(args: string[]): { ok: boolean; out: string } {
  try { return { ok: true, out: cast(args) }; } catch (e: any) { return { ok: false, out: (e.stderr?.toString() ?? String(e)).trim().split("\n").slice(-2).join(" ") }; }
}
// The devnet's EVM wallets are ethers keystores with a capital "Crypto" key, which Foundry refuses
// ("missing field `crypto`"): hand cast a copy with the key renamed (nothing is decrypted here).
const ksDir = mkdtempSync(join(tmpdir(), "devnet-ks-"));
export function evmKs(d: Devnet, name: string) {
  const j = JSON.parse(readFileSync(join(d.EVMW, `${name}.json`), "utf8"));
  if (j.Crypto && !j.crypto) { j.crypto = j.Crypto; delete j.Crypto; }
  const f = join(ksDir, `${name}.json`); writeFileSync(f, JSON.stringify(j), { mode: 0o600 });
  return ["--keystore", f, "--password", ""];
}
export const evmAddr = (d: Devnet, name: string) => ("0x" + JSON.parse(readFileSync(join(d.EVMW, `${name}.json`), "utf8")).address) as Address;
export const castJson = (out: string) => { const j = JSON.parse(out); return j.schema_version !== undefined ? j.data : j; }; // Foundry 1.10 envelope (G104)
export const FEES = ["--priority-gas-price", "20gwei", "--gas-price", "40gwei"];
export function evmSend(d: Devnet, from: string, to: string, sig: string, args: string[], extra: string[] = []) {
  const rc = castJson(cast(["send", to, sig, ...args, ...evmKs(d, from), "--rpc-url", NEOX_RPC, ...FEES, "--json", ...extra]));
  return rc as { transactionHash: Hex; status: string; gasUsed: string; logs: any[] };
}
// Neo X side of the validator signature: EIP-191 personal sign of keccak256(abi.encodePacked(block.chainid, root)),
// as the tuple list "(v,r,s),(v,r,s)" for cast.
export async function evmValidatorSigs(d: Devnet, rootHex: Hex) {
  const chainId = BigInt(await evm.getChainId());
  const inner = keccak256(encodePacked(["uint256", "bytes32"], [chainId, rootHex]));
  return ["validator01", "validator02"].map((v) => {
    const s = cast(["wallet", "sign", ...evmKs(d, v), inner]);
    return `(${parseInt(s.slice(130, 132), 16)},0x${s.slice(2, 66)},0x${s.slice(66, 130)})`;
  }).join(",");
}

// N3 test contract (n3-sink/: accepts any NEP-17, records calls). Deployed once per chain by the devnet deployer;
// returns its hash (display order, no 0x).
export async function ensureN3Sink(d: Devnet) {
  const { readFileSync: rf } = await import("node:fs");
  const here = new URL(".", import.meta.url).pathname;
  const nef = sc.NEF.fromBuffer(rf(join(here, "n3-sink/sink.nef")));
  const manifest = sc.ContractManifest.fromJson(JSON.parse(rf(join(here, "n3-sink/sink.manifest.json"), "utf8")));
  const deployer = await n3Account(d, "deployer");
  const hash = experimental.getContractHash(u.HexString.fromHex(deployer.scriptHash), nef.checksum, manifest.name);
  try { await n3.getContractState(hash); return hash; } catch { /* not deployed yet */ }
  const magic = (await n3.getVersion()).protocol.network;
  const h = await experimental.deployContract(nef, manifest, { networkMagic: magic, rpcAddress: N3_RPC, account: deployer });
  await n3WaitLog(h, "deploy BridgeSink");
  return hash;
}
