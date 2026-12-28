// Neo X -> N3 GAS withdrawal helper (native bridge, TokenBridge 0x1212…0004).
//
//   npx tsx withdraw.ts --to <N3 address> --amount <GAS> [--rpc <Neo X RPC>] [--n3-rpc <N3 RPC>]
//                       [--from <0x…> | --keystore <name>] [--send] [--max-fee <GAS>] [--no-round] [--allow-mainnet]
//
// Without --send it only simulates (eth_call). With no --from it simulates from a dummy address and
// gives it a balance with a state override, so no account or key is needed.
// --send signs through the node (eth_sendTransaction): works with Anvil --unlocked dev accounts.
// --keystore <name> --send (real T4): signs and sends with `cast send --account <name>` (Foundry keystore), adding
// `--password-file $NEOX_PASSWORD_DIR/<name>` (default ~/.foundry/password-files/<name>) if that file exists, else cast
// prompts. This program never sees a key or a password. Without --send it prints the equivalent cast command.
import {
  createPublicClient, createWalletClient, http, parseAbi, formatEther, formatGwei, parseEther,
  decodeEventLog, BaseError, ContractFunctionRevertedError, type Address, type Hex,
} from "viem";
import { neoxT4, neoxMainnet } from "viem/chains";
import { wallet } from "@cityofzion/neon-core";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

const TOKEN_BRIDGE: Address = "0x1212000000000000000000000000000000000004";
const DUMMY_FROM: Address = "0x00000000000000000000000000000000000b21d6";
const NEOX_MIN_TIP = 20_000_000_000n; // G7
const NEOX_MIN_BASE = 20_000_000_000n;

// Neo X chain id -> default N3 RPC on the paired network (for the "is the recipient a contract?" check)
const N3_RPC: Record<number, string> = {
  [neoxT4.id]: "https://testnet1.neo.coz.io:443",
  [neoxMainnet.id]: "https://mainnet1.neo.coz.io:443",
};

// N3 NeoXBridge on the paired network (concepts/bridge.md §2), for the relay check
const N3_BRIDGE: Record<number, string> = {
  [neoxT4.id]: "0x2ba94444d43c9a084a5660982a9f95f43f07422e",
  [neoxMainnet.id]: "0xbb19cfc864b73159277e1fd39694b3fd5fc613d2",
};

const abi = parseAbi([
  "function nativeBridge() view returns (bool paused, (uint256 nonce, bytes32 root) depositState, (uint256 nonce, bytes32 root) withdrawalState, (uint256 fee, uint256 minAmount, uint256 maxAmount, uint256 maxDeposits, uint256 decimalScalingFactor) config)",
  "function bridgePaused() view returns (bool)",
  "function withdrawalsPaused() view returns (bool)",
  "function withdrawNative(address _to, uint256 _maxFee) payable",
  "event NativeWithdrawal(uint256 indexed nonce, address indexed to, uint256 amount, address from, bytes32 withdrawalHash, bytes32 withdrawalRoot)",
  "error InvalidAddress()",
  "error InvalidAmount()",
  "error InsufficientFee(uint256 minExpected, uint256 provided)",
  "error MaxFeeExceeded(uint256 maxFeeAllowed, uint256 actualFee)",
  "error AmountBelowMinAmount(uint256 minAmount, uint256 provided)",
  "error AmountExceedsMaxAmount(uint256 maxAmount, uint256 provided)",
  "error BridgePaused()",
  "error WithdrawalsPaused()",
  "error NativeBridgePaused()",
  "error NativeBridgeNotSet()",
]);

// ---- args
const argv = process.argv.slice(2);
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);
const n3Address = opt("to");
const amountText = opt("amount");
if (!n3Address || !amountText) {
  console.error("usage: withdraw.ts --to <N3 address> --amount <GAS> [--rpc URL] [--n3-rpc URL] [--n3-bridge 0x…] [--from 0x… | --keystore name] [--send] [--max-fee GAS] [--no-round] [--allow-mainnet]");
  process.exit(2);
}
const rpc = opt("rpc") ?? "https://testnet.rpc.banelabs.org/";
const die = (msg: string): never => { console.error(`ERROR: ${msg}`); process.exit(1); };
const keystore = opt("keystore");
const cast = (args: string[]) => execFileSync("cast", args, { stdio: ["inherit", "pipe", "inherit"] }).toString().trim();
let ksFlags: string[] = [];
if (keystore) {
  const pf = `${process.env.NEOX_PASSWORD_DIR ?? `${homedir()}/.foundry/password-files`}/${keystore}`;
  ksFlags = ["--account", keystore, ...(existsSync(pf) ? ["--password-file", pf] : [])];
}
const from = (keystore ? cast(["wallet", "address", ...ksFlags]) : opt("from")) as Address | undefined;
if (keystore) console.log(`sender           ${from} (Foundry keystore '${keystore}')`);

// ---- 1. N3 address -> _to (display order, G73)
if (!wallet.isAddress(n3Address)) die(`not a valid N3 address: ${n3Address}`);
const displayHash = wallet.getScriptHashFromAddress(n3Address) as string;          // what explorers show
const to = ("0x" + displayHash) as Address;
const storedOrder = "0x" + displayHash.match(/../g)!.reverse().join("");           // the WRONG value (G73)
console.log(`N3 recipient     ${n3Address}`);
console.log(`_to              ${to}   (N3 script hash, display order; NOT ${storedOrder}, G73)`);

// ---- 2. Chain + live bridge config
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
const chain = chainId === neoxMainnet.id ? neoxMainnet : neoxT4;
console.log(`Neo X chain      ${chainId}${chainId === neoxT4.id ? " (T4)" : chainId === neoxMainnet.id ? " (MainNet)" : ""} via ${rpc}`);
if (chainId === neoxMainnet.id && flag("send") && !flag("allow-mainnet")) die("refusing to send on MainNet without --allow-mainnet");

// Paying a contract (SKILL.md rule): a call with value to an address without code succeeds and keeps the GAS,
// so check there's code there before sending, and require the contract's own event afterwards.
const code = await pub.getCode({ address: TOKEN_BRIDGE });
if (!code || code === "0x") die(`no contract at ${TOKEN_BRIDGE} on chain ${chainId}: not sending GAS to an address without code`);
const [nb, bridgePaused, withdrawalsPaused] = await Promise.all([
  pub.readContract({ address: TOKEN_BRIDGE, abi, functionName: "nativeBridge" }),
  pub.readContract({ address: TOKEN_BRIDGE, abi, functionName: "bridgePaused" }),
  pub.readContract({ address: TOKEN_BRIDGE, abi, functionName: "withdrawalsPaused" }),
]);
const [nativePaused, , withdrawalState, cfg] = nb;
const scale = 10n ** cfg.decimalScalingFactor;                                    // 10^10: N3 GAS has 8 decimals
console.log(`bridge config    fee ${formatEther(cfg.fee)} GAS | min ${formatEther(cfg.minAmount)} | max ${formatEther(cfg.maxAmount)} | scaling 10^${cfg.decimalScalingFactor} | withdrawal nonce ${withdrawalState.nonce}`);
if (bridgePaused || withdrawalsPaused || nativePaused) die(`bridge paused (bridge ${bridgePaused}, withdrawals ${withdrawalsPaused}, native ${nativePaused})`);

// ---- 3. Amount: round down to what N3 can hold (G44), check limits
let amount = parseEther(amountText);
if (amount % scale !== 0n) {
  if (flag("no-round")) console.log(`amount           ${formatEther(amount)} GAS is not a multiple of 10^${cfg.decimalScalingFactor} wei (--no-round: sending as is, expect InvalidAmount)`);
  else {
    const rounded = amount - (amount % scale);
    console.log(`amount           ${formatEther(amount)} → ${formatEther(rounded)} GAS (rounded down to 8 decimals, G44)`);
    amount = rounded;
  }
}
if (amount < cfg.minAmount) console.log(`WARNING          amount below bridge minimum ${formatEther(cfg.minAmount)} GAS: will revert`);
if (amount > cfg.maxAmount) console.log(`WARNING          amount above bridge maximum ${formatEther(cfg.maxAmount)} GAS: will revert`);
const maxFee = opt("max-fee") !== undefined ? parseEther(opt("max-fee")!) : cfg.fee;
const value = amount + cfg.fee;
console.log(`send             value ${formatEther(value)} GAS = ${formatEther(amount)} to N3 + ${formatEther(cfg.fee)} bridge fee; _maxFee ${formatEther(maxFee)}`);
console.log(`N3 receives      ${amount / scale} datoshi (${formatEther(amount)} GAS)`);

// ---- 4. Is the N3 recipient a contract? Then the GAS becomes a claimable (G43)
const n3rpc = opt("n3-rpc") ?? N3_RPC[chainId];
if (n3rpc) {
  try {
    const r = await fetch(n3rpc, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "getcontractstate", params: [to] }) });
    const j: any = await r.json();
    if (j.result) console.log(`WARNING          N3 recipient is a CONTRACT (${j.result.manifest?.name}): the GAS won't arrive by itself; someone must call NeoXBridge.claimNative(nonce) on N3 (G43)`);
    else console.log(`N3 recipient     not a contract on ${n3rpc} (normal account)`);
  } catch (e) { console.log(`N3 check         skipped (${(e as Error).message})`); }
  // ---- 4b. Is the relay keeping up? N3 nativeWithdrawalNonce vs Neo X withdrawalState.nonce (bridge.md §1 box)
  const n3bridge = opt("n3-bridge") ?? N3_BRIDGE[chainId];
  if (n3bridge) {
    try {
      const r = await fetch(n3rpc, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "invokefunction", params: [n3bridge, "nativeWithdrawalNonce", []] }) });
      const j: any = await r.json();
      if (j.result?.state !== "HALT") throw new Error(j.error?.message ?? j.result?.exception ?? "no result");
      const n3nonce = BigInt(j.result.stack[0].value);
      const gap = withdrawalState.nonce - n3nonce;
      if (gap > 0n) console.log(`WARNING          relay is ${gap} withdrawal(s) behind (Neo X nonce ${withdrawalState.nonce}, N3 ${n3nonce}): re-check in a few minutes; if the gap doesn't close, the relay is stalled and this withdrawal waits until it resumes (not lost: 14 days on TestNet after Huyao, bridge.md §1 box)`);
      else console.log(`relay            nothing waiting (Neo X withdrawal nonce ${withdrawalState.nonce} = N3 ${n3nonce}). This doesn't show that the relay is running: unless a withdrawal crossed recently, send a small one first`);
    } catch (e) { console.log(`relay check      skipped (${(e as Error).message})`); }
  }
}

// ---- 5. Fees for the Neo X tx (G7, G60)
const block = await pub.getBlock();
const base = (block.baseFeePerGas ?? NEOX_MIN_BASE) > NEOX_MIN_BASE ? block.baseFeePerGas! : NEOX_MIN_BASE;
const est = await pub.estimateMaxPriorityFeePerGas().catch(() => 0n);
const tip = est > NEOX_MIN_TIP ? est : NEOX_MIN_TIP;
const fees = { maxPriorityFeePerGas: tip, maxFeePerGas: base * 2n + tip };
console.log(`Neo X tx fees    tip ${formatGwei(tip)} gwei, max ${formatGwei(fees.maxFeePerGas)} gwei`);

// ---- 6. Simulate
const account = from ?? DUMMY_FROM;
const call = { address: TOKEN_BRIDGE, abi, functionName: "withdrawNative", args: [to, maxFee], value, account } as const;
try {
  const stateOverride = from ? undefined : [{ address: DUMMY_FROM, balance: value + parseEther("0.01") }];
  // No fee fields here: with them and no gas limit, the node wants value + its 50M gas cap × max fee (≈ 3 GAS) in the wallet (G79).
  await pub.simulateContract({ ...call, stateOverride } as any);
  console.log(`simulate         OK${from ? "" : " (dummy sender with a balance override)"}`);
} catch (e) {
  const rev = e instanceof BaseError ? e.walk(x => x instanceof ContractFunctionRevertedError) : null;
  if (rev instanceof ContractFunctionRevertedError) {
    const d = rev.data;
    die(`simulate reverted: ${d?.errorName ?? "unknown"}(${(d?.args ?? []).map(String).join(", ")})`);
  }
  die(`simulate failed: ${(e as BaseError).shortMessage ?? e}`);
}

// ---- 7. Send (node-signed accounts only) or print the cast command
const castCmd = `cast send ${TOKEN_BRIDGE} 'withdrawNative(address,uint256)' ${to} ${maxFee} --value ${value} --priority-gas-price ${tip} --gas-price ${fees.maxFeePerGas} --rpc-url ${rpc} --account ${keystore ?? "<your-keystore>"}`;
if (!flag("send")) { console.log(`to send with a Foundry keystore:\n  ${castCmd}`); process.exit(0); }
if (!from) die("--send needs --from (an account the node signs for, e.g. an Anvil --unlocked dev account) or --keystore <name>");
const gas = (await pub.estimateContractGas({ ...call, account: from } as any)) * 12n / 10n;   // viem and cast send the bare estimate (G208)
let hash: Hex;
if (keystore) {
  hash = cast(["send", TOKEN_BRIDGE, "withdrawNative(address,uint256)", to, maxFee.toString(), "--value", value.toString(),
    "--priority-gas-price", tip.toString(), "--gas-price", fees.maxFeePerGas.toString(), "--gas-limit", gas.toString(), "--rpc-url", rpc, ...ksFlags, "--async"]) as Hex;
} else {
  const walletClient = createWalletClient({ account: from!, chain, transport: http(rpc) });
  hash = await walletClient.writeContract({ ...call, ...fees, gas } as any);
}
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log(`sent             ${hash} status ${receipt.status} gasUsed ${receipt.gasUsed} effectiveGasPrice ${formatGwei(receipt.effectiveGasPrice)} gwei`);
let sawWithdrawal = false;
for (const log of receipt.logs) {
  if (log.address.toLowerCase() !== TOKEN_BRIDGE.toLowerCase()) continue;
  try {
    const ev = decodeEventLog({ abi, data: log.data as Hex, topics: log.topics as any });
    if (ev.eventName === "NativeWithdrawal") {
      sawWithdrawal = true;
      const a = ev.args as any;
      console.log(`NativeWithdrawal nonce ${a.nonce} to ${a.to} amount ${a.amount} datoshi from ${a.from}`);
      if (a.to.toLowerCase() !== to.toLowerCase()) die("event 'to' differs from _to");
      if (a.amount !== amount / scale) die("event amount differs");
    }
  } catch { /* other events */ }
}
if (receipt.status !== "success") process.exit(1);
if (!sawWithdrawal) die("the bridge emitted no NativeWithdrawal event: the GAS did not enter the bridge");
