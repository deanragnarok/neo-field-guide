// Token bridge hand relay for AxLabs/neox-bridge-devnet (DEVNET ONLY; see common.ts). The devnet registers one pair:
// N3 NEO (native NeoToken, 0 decimals, N3 scaling 0) <-> a NEO ERC-20 on Neo X (18 decimals, Neo X scaling 18).
//
//   npx tsx token.ts <devnetDir> state
//   npx tsx token.ts <devnetDir> deposit-n3 <evmTo> <amountNEO> [custom|entry|gas-bridge]   N3 depositToken from the deployer
//   npx tsx token.ts <devnetDir> deposits <n3Tx...>               N3 -> Neo X: relay TokenDeposit events (depositToken on Neo X)
//   npx tsx token.ts <devnetDir> withdraw-neox <n3To> <amountWei>  Neo X: approve + withdrawToken{value: fee} from the deployer
//   npx tsx token.ts <devnetDir> simulate-withdraw <n3To> <amountWei>  eth_call only (shows the revert)
//   npx tsx token.ts <devnetDir> withdrawals                      Neo X -> N3: relay TokenWithdrawal events (withdrawToken on N3)
//   npx tsx token.ts <devnetDir> claim-n3 <nonce> | claim-neox <nonce>
//   npx tsx token.ts <devnetDir> fund-n3 <amountNEO>              top the N3 deployer up from the node's consensus wallet (as the devnet's funding job does)
//   npx tsx token.ts <devnetDir> n3-sink                          deploy (once) the N3 test contract that accepts any NEP-17; prints its hash
//   npx tsx token.ts <devnetDir> balance-n3 <hash160|address> | balance-neox <address>
import { parseAbi, type Address, type Hex } from "viem";
import { devnet, n3, evm, n3Account, n3Read, n3Invoke, n3Events, n3WaitLog, N3_RPC, n3ValidatorSigs, b64hex, revHex, exactBytes,
  evmSend, evmAddr, evmValidatorSigs, castTry, ensureN3Sink, NEOX_RPC, GAS_N3, NEO_N3, sc, tx, wallet } from "./common.ts";

const [dir, cmd, ...rest] = process.argv.slice(2);
if (!dir || !cmd) { console.error("usage: token.ts <devnetDir> state|deposit-n3|deposits|withdraw-neox|simulate-withdraw|withdrawals|claim-n3|claim-neox|balance-n3|balance-neox …"); process.exit(2); }
const d = devnet(dir);
const N3_BRIDGE: string = d.n3Addr.bridge;
const N3_TOKEN: string = (d.n3Addr.neoToken as string).replace(/^0x/, "");   // display order
const NEOX_BRIDGE = d.neoxAddr.bridge as Address;
const NEOX_TOKEN = d.neoxAddr.neoToken as Address;
const abi = parseAbi([
  "function tokenBridges(address) view returns (bool paused, (uint256 nonce, bytes32 root) depositState, (uint256 nonce, bytes32 root) withdrawalState, (address neoN3Token, uint256 fee, uint256 minAmount, uint256 maxAmount, uint256 maxDeposits, uint256 decimalScalingFactor) config)",
  "function balanceOf(address) view returns (uint256)",
  "event TokenWithdrawal(address indexed neoXToken, address neoN3Token, uint256 indexed nonce, address indexed to, uint256 amount, address from, bytes32 withdrawalHash, bytes32 withdrawalRoot)",
]);
const h160 = (s: string) => wallet.isAddress(s) ? wallet.getScriptHashFromAddress(s) : s.replace(/^0x/, "").toLowerCase(); // display order

async function state() {
  const tb = await n3Read(N3_BRIDGE, "getTokenBridge", [sc.ContractParam.hash160(N3_TOKEN)]);
  const [paused, dep, wd, cfg] = tb.value;
  const x = await evm.readContract({ address: NEOX_BRIDGE, abi, functionName: "tokenBridges", args: [NEOX_TOKEN] });
  return {
    n3: { paused: paused.value, depositNonce: BigInt(dep.value[0].value), depositRoot: b64hex(dep.value[1].value),
          withdrawalNonce: BigInt(wd.value[0].value), withdrawalRoot: b64hex(wd.value[1].value),
          neoXTokenStored: b64hex(cfg.value[0].value), fee: BigInt(cfg.value[1].value), min: BigInt(cfg.value[2].value),
          max: BigInt(cfg.value[3].value), maxWithdrawals: BigInt(cfg.value[4].value), scaling: BigInt(cfg.value[5].value) },
    neox: { paused: x[0], depositNonce: x[1].nonce, depositRoot: x[1].root, withdrawalNonce: x[2].nonce, withdrawalRoot: x[2].root, config: x[3] },
  };
}
const n3Bal = async (token: string, who: string) => BigInt((await n3Read(token, "balanceOf", [sc.ContractParam.hash160(h160(who))])).value);
const xBal = (who: Address) => evm.readContract({ address: NEOX_TOKEN, abi, functionName: "balanceOf", args: [who] });

if (cmd === "state") {
  const s = await state();
  console.log(`N3    NEO ${N3_TOKEN} paused ${s.n3.paused} | deposit nonce ${s.n3.depositNonce} root ${s.n3.depositRoot} | withdrawal nonce ${s.n3.withdrawalNonce} root ${s.n3.withdrawalRoot}`);
  console.log(`      config neoXToken (stored bytes) ${s.n3.neoXTokenStored} = display 0x${revHex(s.n3.neoXTokenStored)} | fee ${s.n3.fee} min ${s.n3.min} max ${s.n3.max} maxWithdrawals ${s.n3.maxWithdrawals} scaling ${s.n3.scaling}`);
  console.log(`Neo X ${NEOX_TOKEN} paused ${s.neox.paused} | deposit nonce ${s.neox.depositNonce} root ${s.neox.depositRoot} | withdrawal nonce ${s.neox.withdrawalNonce} root ${s.neox.withdrawalRoot}`);
  const c = s.neox.config;
  console.log(`      config neoN3Token ${c.neoN3Token} | fee ${c.fee} min ${c.minAmount} max ${c.maxAmount} maxDeposits ${c.maxDeposits} scaling ${c.decimalScalingFactor}`);
  console.log(`      N3 bridge holds ${await n3Bal(NEO_N3, N3_BRIDGE)} NEO; Neo X bridge holds ${await xBal(NEOX_BRIDGE)} wei of the ERC-20`);
}

if (cmd === "fund-n3") { // the devnet's own funding path: neo-cli RPC openwallet (/neo-cli/wallet.json, published password "neo") + sendtoaddress
  const call = async (method: string, params: any[]) => (await (await fetch(N3_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as any;
  const to = (await n3Account(d, "deployer")).address;
  if ((await call("openwallet", ["/neo-cli/wallet.json", "neo"])).result !== true) throw new Error("openwallet failed");
  const r = await call("sendtoaddress", ["0x" + NEO_N3, to, rest[0]]);
  if (!r.result?.hash) throw new Error("sendtoaddress: " + JSON.stringify(r.error ?? r));
  await n3WaitLog(r.result.hash, `sendtoaddress ${rest[0]} NEO to ${to}`);
}
if (cmd === "n3-sink") console.log("0x" + await ensureN3Sink(d));
if (cmd === "balance-n3") console.log(String(await n3Bal(N3_TOKEN, rest[0])));
if (cmd === "balance-neox") console.log(String(await xBal(rest[0] as Address)));

if (cmd === "deposit-n3") { // depositToken(token, from, to, amount, maxFee) from the devnet deployer
  const [to, amount, scope] = rest;
  const from = await n3Account(d, "deployer");
  const fee = (await n3Read(N3_BRIDGE, "tokenDepositFee", [sc.ContractParam.hash160(N3_TOKEN)])).value;
  const signers =
    scope === "entry" ? [new tx.Signer({ account: from.scriptHash, scopes: tx.WitnessScope.CalledByEntry })]
    : scope === "gas-bridge" ? [new tx.Signer({ account: from.scriptHash, scopes: tx.WitnessScope.CustomContracts, allowedContracts: [GAS_N3, N3_BRIDGE] })]
    : [new tx.Signer({ account: from.scriptHash, scopes: tx.WitnessScope.CustomContracts, allowedContracts: [GAS_N3, N3_TOKEN] })];
  console.log(`depositToken ${amount} NEO from ${from.address} to ${to}, fee ${fee}, scope ${scope ?? "custom [GAS, NEO]"}`);
  const r = await n3Invoke(N3_BRIDGE, from, "depositToken", [sc.ContractParam.hash160(N3_TOKEN), sc.ContractParam.hash160(from.scriptHash),
    sc.ContractParam.hash160(to.replace(/^0x/, "").toLowerCase()), sc.ContractParam.integer(amount), sc.ContractParam.integer(fee)], signers);
  if (r) for (const n of r.log.notifications) console.log(`  event ${n.contract.slice(0, 10)} ${n.eventname} ${JSON.stringify(n.state.value).slice(0, 500)}`);
}

if (cmd === "deposits") { // N3 -> Neo X
  const s = await state();
  const deps: { nonce: bigint; to: Address; amount: bigint }[] = [];
  for (const h of rest) for (const v of await n3Events(h, N3_BRIDGE, "TokenDeposit")) {
    // TokenDeposit(neoN3Token, neoXToken, nonce, to, amount, from, depositHash, newRoot); Hash160s are stored order
    console.log(`  N3 TokenDeposit token ${b64hex(v[0].value)} neoXToken ${b64hex(v[1].value)} nonce ${v[2].value} to ${b64hex(v[3].value)} amount ${v[4].value} root ${b64hex(v[7].value)}`);
    deps.push({ nonce: BigInt(v[2].value), to: ("0x" + revHex(b64hex(v[3].value))) as Address, amount: BigInt(v[4].value) });
  }
  if (!deps.length) { console.log("no TokenDeposit events"); process.exit(1); }
  deps.sort((a, b) => Number(a.nonce - b.nonce));
  const root = ("0x" + s.n3.depositRoot) as Hex;
  const args = [NEOX_TOKEN, root, `[${await evmValidatorSigs(d, root)}]`, "[" + deps.map((x) => `(${x.nonce},${x.to},${x.amount})`).join(",") + "]"];
  const SIG = "depositToken(address,bytes32,(uint8,bytes32,bytes32)[],(uint256,address,uint256)[])";
  const sim = castTry(["call", NEOX_BRIDGE, SIG, ...args, "--from", evmAddr(d, "relayer"), "--rpc-url", NEOX_RPC]);
  console.log(`  N3 depositRoot as is, recipients display order: simulate ${sim.ok ? "OK" : "reverted " + sim.out}`);
  if (!sim.ok) process.exit(1);
  const rc = evmSend(d, "relayer", NEOX_BRIDGE, SIG, args);
  console.log(`  sent depositToken ${rc.transactionHash} status ${rc.status} gasUsed ${BigInt(rc.gasUsed)}`);
  for (const l of rc.logs) console.log(`  log ${l.address.slice(0, 10)} topic0 ${l.topics[0].slice(0, 10)} topics ${l.topics.slice(1).map((t: string) => "0x" + t.slice(26)).join(" ")} data ${l.data.slice(0, 130)}`);
}

if (cmd === "simulate-withdraw" || cmd === "withdraw-neox") { // Neo X -> N3: withdrawToken(neoXToken, _to, amount){value: fee}
  const [n3To, amountWei] = rest;
  const to = "0x" + h160(n3To);
  const s = await state();
  const fee = s.neox.config.fee;
  const from = evmAddr(d, "deployer");
  console.log(`withdrawToken ${amountWei} wei of ${NEOX_TOKEN} to ${n3To} (_to ${to}, display order), fee ${fee} wei`);
  { // approve first in both modes, or the simulation only shows ERC20InsufficientAllowance (0xfb8f41b2)
    const a = evmSend(d, "deployer", NEOX_TOKEN, "approve(address,uint256)", [NEOX_BRIDGE, amountWei]);
    console.log(`  approve ${a.transactionHash} status ${a.status} gasUsed ${BigInt(a.gasUsed)}`);
  }
  const SIG = "withdrawToken(address,address,uint256)";
  const sim = castTry(["call", NEOX_BRIDGE, SIG, NEOX_TOKEN, to, amountWei, "--value", fee.toString(), "--from", from, "--rpc-url", NEOX_RPC]);
  console.log(`  simulate: ${sim.ok ? "OK" : "reverted " + sim.out}`);
  if (cmd === "withdraw-neox" && sim.ok) {
    const rc = evmSend(d, "deployer", NEOX_BRIDGE, SIG, [NEOX_TOKEN, to, amountWei], ["--value", fee.toString()]);
    console.log(`  sent withdrawToken ${rc.transactionHash} status ${rc.status} gasUsed ${BigInt(rc.gasUsed)}`);
  }
}

if (cmd === "withdrawals") { // Neo X -> N3
  const s = await state();
  if (s.neox.withdrawalNonce <= s.n3.withdrawalNonce) { console.log("nothing to relay"); process.exit(0); }
  const logs = await evm.getContractEvents({ address: NEOX_BRIDGE, abi, eventName: "TokenWithdrawal", args: { neoXToken: NEOX_TOKEN }, fromBlock: 0n });
  const ws = logs.map((l) => l.args as any).filter((a) => a.nonce > s.n3.withdrawalNonce).sort((a, b) => Number(a.nonce - b.nonce));
  for (const w of ws) console.log(`  withdrawal nonce ${w.nonce} to ${w.to} amount ${w.amount} (N3 units) neoN3Token ${w.neoN3Token}`);
  const withdrawals = sc.ContractParam.array(...ws.map((w) => sc.ContractParam.array(
    sc.ContractParam.integer(w.nonce.toString()), sc.ContractParam.hash160(w.to.slice(2).toLowerCase()), sc.ContractParam.integer(w.amount.toString()))));
  const linked = BigInt((await n3Read(N3_BRIDGE, "linkedChainId")).value);
  const root = s.neox.withdrawalRoot.slice(2);
  const relayer = await n3Account(d, "relayer");
  const r = await n3Invoke(N3_BRIDGE, relayer, "withdrawToken",
    [sc.ContractParam.hash160(N3_TOKEN), exactBytes(root), await n3ValidatorSigs(d, linked, root), withdrawals]);
  if (r) for (const n of r.log.notifications) console.log(`  event ${n.contract.slice(0, 10)} ${n.eventname} ${JSON.stringify(n.state.value).slice(0, 300)}`);
}

if (cmd === "claim-n3") {
  const any = await n3Account(d, "deployer");
  const r = await n3Invoke(N3_BRIDGE, any, "claimToken", [sc.ContractParam.hash160(N3_TOKEN), sc.ContractParam.integer(rest[0])]);
  if (r) for (const n of r.log.notifications) console.log(`  event ${n.contract.slice(0, 10)} ${n.eventname} ${JSON.stringify(n.state.value).slice(0, 300)}`);
}

if (cmd === "claim-neox") {
  const sim = castTry(["call", NEOX_BRIDGE, "claimToken(address,uint256)", NEOX_TOKEN, rest[0], "--from", evmAddr(d, "deployer"), "--rpc-url", NEOX_RPC]);
  console.log(`  simulate claimToken: ${sim.ok ? "OK" : "reverted " + sim.out}`);
  if (sim.ok) { const rc = evmSend(d, "deployer", NEOX_BRIDGE, "claimToken(address,uint256)", [NEOX_TOKEN, rest[0]]); console.log(`  sent claimToken ${rc.transactionHash} status ${rc.status}`); }
}
