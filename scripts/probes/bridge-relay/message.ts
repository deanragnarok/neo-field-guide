// Message bridge hand relay for AxLabs/neox-bridge-devnet (DEVNET ONLY; see common.ts).
// The relayer has to translate metadata between the chains: N3 keeps it as StdLib.serialize(struct [type, timestamp,
// sender, storeResult | relatedNonce]), Neo X as abi.encode((uint8 type, uint256 timestamp, address sender, bool storeResult
// | uint256 relatedNonce)). Both hash the same packed layout, so the roots match byte for byte.
//
//   npx tsx message.ts <dir> state | nonces
//   npx tsx message.ts <dir> send-n3 exec <evmTarget> <calldata> [storeResult=true] [allowFailure=false] [scope]   N3 -> Neo X executable (AMBTypes.Call)
//   npx tsx message.ts <dir> send-n3 store <utf8 text>                                    N3 -> Neo X store-only
//   npx tsx message.ts <dir> send-n3 result <evmToNeoNonce>                               N3 -> Neo X result of an executed message
//   npx tsx message.ts <dir> to-neox                                                      relay all new N3 MessageSend events (storeMessages on Neo X)
//   npx tsx message.ts <dir> exec-neox <nonce> | result-neox <nonce> | neo-result-neox <nonce>
//   npx tsx message.ts <dir> send-neox exec <n3Target> <method> <callFlags> <jsonArgs> [storeResult=true]   Neo X -> N3 executable
//   npx tsx message.ts <dir> send-neox store <utf8 text> | send-neox result <neoToEvmNonce>
//   npx tsx message.ts <dir> to-n3                                                        relay all new Neo X MessageSend events (storeMessages on N3)
//   npx tsx message.ts <dir> exec-n3 <nonce> | result-n3 <nonce> | evm-result-n3 <nonce> | meta-n3 <nonce>
import { parseAbi, encodeAbiParameters, decodeAbiParameters, encodePacked, keccak256, toHex, type Address, type Hex } from "viem";
import { devnet, n3, evm, n3Account, n3Read, n3Invoke, n3ValidatorSigs, b64hex, revHex, exactBytes,
  evmSend, evmAddr, evmValidatorSigs, castTry, NEOX_RPC, GAS_N3, sc, tx } from "./common.ts";

const [dir, cmd, ...rest] = process.argv.slice(2);
if (!dir || !cmd) { console.error("usage: message.ts <devnetDir> state|send-n3|to-neox|exec-neox|result-neox|send-neox|to-n3|exec-n3|result-n3 …"); process.exit(2); }
const d = devnet(dir);
const N3_MB: string = d.n3Addr.messageBridge;
const N3_EM: string = d.n3Addr.executionManager;
const X_MB = d.neoxAddr.messageBridge as Address;
const abi = parseAbi([
  "function neoToEvmState() view returns ((uint256 nonce, bytes32 root))",
  "function evmToNeoState() view returns ((uint256 nonce, bytes32 root))",
  "function sendingFee() view returns (uint256)",
  "function maxMessageSize() view returns (uint256)",
  "function executionWindowSeconds() view returns (uint256)",
  "function getExecutableState(uint256) view returns ((bool executed, uint256 expirationTimestamp))",
  "function getEvmMessage(uint256) view returns ((bytes encodedMetadata, bytes rawMessage))",
  "function getEvmExecutionResult(uint256) view returns ((bool success, bytes returnData))",
  "function getNeoExecutionResult(uint256) view returns (bytes)",
  "event MessageSend(uint256 indexed nonce, address indexed sender, bytes encodedMetadata, bytes message, bytes32 messageHash, bytes32 newEvmToNeoRoot)",
]);
const META = {
  0: [{ type: "tuple", components: [{ name: "msgType", type: "uint8" }, { name: "timestamp", type: "uint256" }, { name: "sender", type: "address" }, { name: "storeResult", type: "bool" }] }],
  1: [{ type: "tuple", components: [{ name: "msgType", type: "uint8" }, { name: "timestamp", type: "uint256" }, { name: "sender", type: "address" }] }],
  2: [{ type: "tuple", components: [{ name: "msgType", type: "uint8" }, { name: "timestamp", type: "uint256" }, { name: "sender", type: "address" }, { name: "relatedMessageNonce", type: "uint256" }] }],
} as const;
const CALL = [{ type: "tuple", components: [{ name: "target", type: "address" }, { name: "allowFailure", type: "bool" }, { name: "value", type: "uint256" }, { name: "callData", type: "bytes" }] }] as const;

// ---- minimal StdLib binary (de)serializer: Struct/Array, Integer, ByteString, Boolean
function readVar(b: Buffer, i: number): [number, number] {
  const f = b[i]; if (f < 0xfd) return [f, i + 1]; if (f === 0xfd) return [b.readUInt16LE(i + 1), i + 3];
  if (f === 0xfe) return [b.readUInt32LE(i + 1), i + 5]; return [Number(b.readBigUInt64LE(i + 1)), i + 9];
}
function leToBig(b: Buffer): bigint { // two's complement little-endian
  if (!b.length) return 0n;
  let v = BigInt("0x" + Buffer.from(b).reverse().toString("hex"));
  if (b[b.length - 1] & 0x80) v -= 1n << BigInt(b.length * 8);
  return v;
}
function deser(b: Buffer, i = 0): [any, number] {
  const t = b[i++];
  if (t === 0x20) return [b[i] !== 0, i + 1];
  if (t === 0x21) { const [n, j] = readVar(b, i); return [leToBig(b.subarray(j, j + n)), j + n]; }
  if (t === 0x28 || t === 0x30) { const [n, j] = readVar(b, i); return [b.subarray(j, j + n), j + n]; }
  if (t === 0x40 || t === 0x41) { let [n, j] = readVar(b, i); const out: any[] = []; for (let k = 0; k < n; k++) { const [v, jj] = deser(b, j); out.push(v); j = jj; } return [out, j]; }
  throw new Error(`StdLib type 0x${t.toString(16)} not handled`);
}

async function state() {
  const r = async (op: string) => n3Read(N3_MB, op);
  return {
    n3: { neoToEvmNonce: BigInt((await r("neoToEvmNonce")).value), neoToEvmRoot: b64hex((await r("neoToEvmRoot")).value ?? ""),
          evmToNeoNonce: BigInt((await r("evmToNeoNonce")).value), evmToNeoRoot: b64hex((await r("evmToNeoRoot")).value ?? ""),
          fee: BigInt((await r("sendingFee")).value), maxSize: BigInt((await r("maxMessageSize")).value), windowMs: BigInt((await r("executionWindowMilliseconds")).value) },
    neox: { neoToEvm: await evm.readContract({ address: X_MB, abi, functionName: "neoToEvmState" }),
            evmToNeo: await evm.readContract({ address: X_MB, abi, functionName: "evmToNeoState" }),
            fee: await evm.readContract({ address: X_MB, abi, functionName: "sendingFee" }),
            maxSize: await evm.readContract({ address: X_MB, abi, functionName: "maxMessageSize" }),
            windowS: await evm.readContract({ address: X_MB, abi, functionName: "executionWindowSeconds" }) },
  };
}
const printEvents = (log: any) => { for (const n of log.notifications) console.log(`  event ${n.contract.slice(0, 10)} ${n.eventname} ${JSON.stringify(n.state.value).slice(0, 400)}`); };

if (cmd === "nonces") { const s = await state(); console.log(`n3ToNeox=${s.n3.neoToEvmNonce} neoxToN3=${s.neox.evmToNeo.nonce} relayedToNeox=${s.neox.neoToEvm.nonce} relayedToN3=${s.n3.evmToNeoNonce}`); }
if (cmd === "state") {
  const s = await state();
  console.log(`N3    neoToEvm nonce ${s.n3.neoToEvmNonce} root ${s.n3.neoToEvmRoot || "(empty)"} | evmToNeo nonce ${s.n3.evmToNeoNonce} root ${s.n3.evmToNeoRoot || "(empty)"}`);
  console.log(`      sendingFee ${s.n3.fee} (GAS datoshi) maxMessageSize ${s.n3.maxSize} B executionWindow ${s.n3.windowMs} ms`);
  console.log(`Neo X neoToEvm nonce ${s.neox.neoToEvm.nonce} root ${s.neox.neoToEvm.root} | evmToNeo nonce ${s.neox.evmToNeo.nonce} root ${s.neox.evmToNeo.root}`);
  console.log(`      sendingFee ${s.neox.fee} wei maxMessageSize ${s.neox.maxSize} B executionWindow ${s.neox.windowS} s`);
}

// ---------------- N3 -> Neo X
if (cmd === "send-n3") {
  const [kind, ...a] = rest;
  const from = await n3Account(d, "deployer");
  const fee = (await n3Read(N3_MB, "sendingFee")).value;
  const scope = kind === "exec" ? a[4] : undefined;
  const signers = scope === "entry" ? [new tx.Signer({ account: from.scriptHash, scopes: tx.WitnessScope.CalledByEntry })]
    : [new tx.Signer({ account: from.scriptHash, scopes: tx.WitnessScope.CustomContracts, allowedContracts: [GAS_N3] })];
  let r;
  if (kind === "exec") {
    const [target, callData, storeResult = "true", allowFailure = "false"] = a;
    const raw = encodeAbiParameters(CALL, [{ target: target as Address, allowFailure: allowFailure === "true", value: 0n, callData: callData as Hex }]);
    console.log(`sendExecutableMessage Call(${target}, allowFailure ${allowFailure}, 0, ${callData.slice(0, 20)}…) ${(raw.length - 2) / 2} B, storeResult ${storeResult}, fee ${fee}, scope ${scope ?? "custom [GAS]"}`);
    r = await n3Invoke(N3_MB, from, "sendExecutableMessage", [exactBytes(raw), sc.ContractParam.boolean(storeResult === "true"), sc.ContractParam.hash160(from.scriptHash), sc.ContractParam.integer(fee)], signers);
  } else if (kind === "store") {
    console.log(`sendStoreOnlyMessage "${a[0]}"`);
    r = await n3Invoke(N3_MB, from, "sendStoreOnlyMessage", [exactBytes(Buffer.from(a[0]).toString("hex")), sc.ContractParam.hash160(from.scriptHash), sc.ContractParam.integer(fee)], signers);
  } else if (kind === "result") {
    console.log(`sendResultMessage for Neo X -> N3 message ${a[0]}`);
    r = await n3Invoke(N3_MB, from, "sendResultMessage", [sc.ContractParam.integer(a[0]), sc.ContractParam.hash160(from.scriptHash), sc.ContractParam.integer(fee)], signers);
  }
  if (r) {
    printEvents(r.log);
    const ev = r.log.notifications.find((n: any) => n.eventname === "MessageSend");
    if (ev) { const [meta] = deser(Buffer.from(ev.state.value[1].value, "base64"));
      const txScript = Buffer.from((await n3.getRawTransaction(r.hash, true)).script, "base64");
      const { createHash } = await import("node:crypto");
      const entry = createHash("ripemd160").update(createHash("sha256").update(txScript).digest()).digest().reverse().toString("hex");
      const snd = revHex(meta[2].toString("hex"));
      console.log(`  metadata [type ${meta[0]}, timestamp ${meta[1]}, sender ${snd} (display), ${meta[3]}]; signer ${from.scriptHash}; tx sender is ${snd === from.scriptHash ? "" : "NOT "}the metadata sender; metadata sender ${snd === entry ? "==" : "!="} hash160(tx script) ${entry}`); }
  }
}

if (cmd === "to-neox") {
  const s = await state();
  const from = s.neox.neoToEvm.nonce, to = s.n3.neoToEvmNonce;
  if (to <= from) { console.log("nothing to relay"); process.exit(0); }
  // Find the N3 MessageSend events: walk back from the tip (devnet: short chain)
  const msgs: { nonce: bigint; meta: Hex; raw: Hex; n3Hash: string }[] = [];
  const height = await n3.getBlockCount();
  for (let h = height - 1; h >= 0 && msgs.length < Number(to - from); h--) {
    const blk = await n3.getBlock(h, true);
    for (const t of blk.tx ?? []) {
      const log = await n3.getApplicationLog(t.hash);
      for (const n of log.executions[0].notifications) {
        if (n.contract.replace(/^0x/, "") !== N3_MB.replace(/^0x/, "") || n.eventname !== "MessageSend") continue;
        const v = n.state.value as any[]; const nonce = BigInt(v[0].value);
        if (nonce <= from || nonce > to) continue;
        const [m] = deser(Buffer.from(v[1].value, "base64"));          // [type, timestamp, sender(stored order), storeResult|relatedNonce]
        const type = Number(m[0]) as 0 | 1 | 2;
        const sender = ("0x" + revHex(m[2].toString("hex"))) as Address; // display order = EVM address bytes
        const obj: any = { msgType: type, timestamp: m[1], sender };
        if (type === 0) obj.storeResult = m[3]; if (type === 2) obj.relatedMessageNonce = m[3];
        const meta = encodeAbiParameters(META[type] as any, [obj]);
        msgs.push({ nonce, meta, raw: ("0x" + b64hex(v[2].value)) as Hex, n3Hash: b64hex(v[3].value) });
        console.log(`  N3 MessageSend nonce ${nonce} type ${type} timestamp ${m[1]} sender ${sender} ${type === 0 ? "storeResult " + m[3] : type === 2 ? "related " + m[3] : ""} raw ${(v[2].value.length * 3) / 4 | 0} B`);
      }
    }
  }
  msgs.sort((a, b) => Number(a.nonce - b.nonce));
  // Check our metadata translation: the EVM-side packed hash must equal the N3 messageHash
  for (const m of msgs) {
    const [o] = decodeAbiParameters((META as any)[Number(BigInt(m.meta.slice(0, 66)))], m.meta) as any;
    const parts: any[] = [m.nonce, o.msgType, o.timestamp, o.sender]; const types: any[] = ["uint256", "uint8", "uint256", "address"];
    if (o.msgType === 0) { parts.push(o.storeResult); types.push("bool"); } if (o.msgType === 2) { parts.push(o.relatedMessageNonce); types.push("uint256"); }
    parts.push(m.raw); types.push("bytes");
    const h = keccak256(encodePacked(types, parts)).slice(2);
    console.log(`  nonce ${m.nonce}: N3 messageHash ${m.n3Hash} ${h === m.n3Hash ? "==" : "!="} keccak(encodePacked(...)) ${h}`);
  }
  const root = ("0x" + s.n3.neoToEvmRoot) as Hex;
  const SIG = "storeMessages(bytes32,(uint8,bytes32,bytes32)[],(uint256,bytes,bytes)[])";
  const args = [root, `[${await evmValidatorSigs(d, root)}]`, "[" + msgs.map((m) => `(${m.nonce},${m.meta},${m.raw})`).join(",") + "]"];
  const sim = castTry(["call", X_MB, SIG, ...args, "--from", evmAddr(d, "relayer"), "--rpc-url", NEOX_RPC]);
  console.log(`  N3 neoToEvmRoot as is: simulate ${sim.ok ? "OK" : "reverted " + sim.out}`);
  if (!sim.ok) process.exit(1);
  const rc = evmSend(d, "relayer", X_MB, SIG, args);
  console.log(`  sent storeMessages ${rc.transactionHash} status ${rc.status} gasUsed ${BigInt(rc.gasUsed)}`);
}

if (cmd === "exec-neox") {
  const [nonce, value = "0"] = rest;
  const st = castTry(["call", X_MB, "getExecutableState(uint256)((bool,uint256))", nonce, "--rpc-url", NEOX_RPC]);
  console.log(`  getExecutableState(${nonce}): ${st.ok ? st.out : "reverted " + st.out}`);
  const m = await evm.readContract({ address: X_MB, abi, functionName: "getEvmMessage", args: [BigInt(nonce)] });
  console.log(`  stored message: metadata type ${Number(BigInt(m.encodedMetadata.slice(0, 66)))}, raw ${m.rawMessage.length > 80 ? m.rawMessage.slice(0, 80) + "…" : m.rawMessage} ("${Buffer.from(m.rawMessage.slice(2), "hex").toString().replace(/[^\x20-\x7e]/g, ".").slice(0, 40)}")`);
  const sim = castTry(["call", X_MB, "executeMessage(uint256)((bool,bytes))", nonce, "--value", value, "--from", evmAddr(d, "deployer"), "--rpc-url", NEOX_RPC]);
  console.log(`  simulate executeMessage(${nonce}): ${sim.ok ? "OK " + sim.out : "reverted " + sim.out}`);
  if (sim.ok) { const rc = evmSend(d, "deployer", X_MB, "executeMessage(uint256)", [nonce], ["--value", value]);
    console.log(`  sent executeMessage ${rc.transactionHash} status ${rc.status} gasUsed ${BigInt(rc.gasUsed)}`); }
}
if (cmd === "result-neox") {
  const sim = castTry(["call", X_MB, "getEvmExecutionResult(uint256)((bool,bytes))", rest[0], "--rpc-url", NEOX_RPC]);
  console.log(`  getEvmExecutionResult(${rest[0]}): ${sim.ok ? sim.out : "reverted " + sim.out}`);
}
if (cmd === "neo-result-neox") {
  const r = await evm.readContract({ address: X_MB, abi, functionName: "getNeoExecutionResult", args: [BigInt(rest[0])] });
  console.log(`  getNeoExecutionResult(${rest[0]}): ${r}${r !== "0x" ? " = " + JSON.stringify(deser(Buffer.from(r.slice(2), "hex"))[0], (_k, v) => typeof v === "bigint" ? v.toString() : v?.type === "Buffer" ? Buffer.from(v.data).toString("hex") : v) : ""}`);
}

// ---------------- Neo X -> N3
if (cmd === "send-neox") {
  const [kind, ...a] = rest;
  const fee = await evm.readContract({ address: X_MB, abi, functionName: "sendingFee" });
  let rc;
  if (kind === "exec") {
    const [target, method, flags, json, storeResult = "true"] = a;
    const args = (JSON.parse(json) as any[]).map((x) => sc.ContractParam.fromJson(x));
    const ser = await n3Read(N3_EM, "serializeCall", [sc.ContractParam.hash160(target.replace(/^0x/, "")), sc.ContractParam.string(method), sc.ContractParam.integer(flags), sc.ContractParam.array(...args)]);
    const raw = "0x" + b64hex(ser.value);
    console.log(`sendExecutableMessage N3 call ${target}.${method} flags ${flags} args ${json} -> serializeCall ${(raw.length - 2) / 2} B, storeResult ${storeResult}, fee ${fee} wei`);
    rc = evmSend(d, "deployer", X_MB, "sendExecutableMessage(bytes,bool)", [raw, storeResult], ["--value", fee.toString()]);
  } else if (kind === "store") {
    rc = evmSend(d, "deployer", X_MB, "sendStoreOnlyMessage(bytes)", [toHex(Buffer.from(a[0]))], ["--value", fee.toString()]);
  } else if (kind === "result") {
    rc = evmSend(d, "deployer", X_MB, "sendResultMessage(uint256)", [a[0]], ["--value", fee.toString()]);
  }
  if (rc) console.log(`  sent ${rc.transactionHash} status ${rc.status} gasUsed ${BigInt(rc.gasUsed)}`);
}

if (cmd === "to-n3") {
  const s = await state();
  if (s.neox.evmToNeo.nonce <= s.n3.evmToNeoNonce) { console.log("nothing to relay"); process.exit(0); }
  const logs = await evm.getContractEvents({ address: X_MB, abi, eventName: "MessageSend", fromBlock: 0n });
  const ms = logs.map((l) => l.args as any).filter((a) => a.nonce > s.n3.evmToNeoNonce).sort((a, b) => Number(a.nonce - b.nonce));
  const envs: sc.ContractParam[] = [];
  for (const m of ms) {
    const type = Number(BigInt(m.encodedMetadata.slice(0, 66)));
    const [o] = decodeAbiParameters((META as any)[type], m.encodedMetadata) as any;
    // N3 metadata = StdLib.serialize(struct); let the N3 contract build it (its serializeMetadata* helpers are for relayers)
    const sender = sc.ContractParam.hash160(o.sender.slice(2).toLowerCase());   // EVM address bytes = N3 display order
    const ts = sc.ContractParam.integer(o.timestamp.toString());
    const metaN3 = type === 0 ? await n3Read(N3_MB, "serializeMetadataExecutable", [ts, sender, sc.ContractParam.boolean(o.storeResult)])
      : type === 1 ? await n3Read(N3_MB, "serializeMetadataStoreOnly", [ts, sender])
      : await n3Read(N3_MB, "serializeMetadataResult", [ts, sender, sc.ContractParam.integer(o.relatedMessageNonce.toString())]);
    console.log(`  Neo X MessageSend nonce ${m.nonce} type ${type} timestamp ${o.timestamp} sender ${o.sender} raw ${(m.message.length - 2) / 2} B -> N3 metadata ${b64hex(metaN3.value)}`);
    envs.push(sc.ContractParam.array(sc.ContractParam.integer(m.nonce.toString()), sc.ContractParam.array(exactBytes(b64hex(metaN3.value)), exactBytes(m.message.slice(2)))));
  }
  const linked = BigInt((await n3Read(N3_MB, "linkedChainId")).value);
  const root = s.neox.evmToNeo.root.slice(2);
  const relayer = await n3Account(d, "relayer");
  const r = await n3Invoke(N3_MB, relayer, "storeMessages", [exactBytes(root), await n3ValidatorSigs(d, linked, root), sc.ContractParam.array(...envs)]);
  if (r) printEvents(r.log);
}

if (cmd === "exec-n3") {
  const any = await n3Account(d, "deployer");
  const r = await n3Invoke(N3_MB, any, "executeMessage", [sc.ContractParam.integer(rest[0])]);
  if (r) printEvents(r.log);
}
if (cmd === "result-n3") {
  try { console.log(`  getNeoExecutionResult(${rest[0]}): ${JSON.stringify(await n3Read(N3_MB, "getNeoExecutionResult", [sc.ContractParam.integer(rest[0])]))}`); }
  catch (e: any) { console.log(`  getNeoExecutionResult(${rest[0]}): FAULT ${e.message}`); }
}
if (cmd === "evm-result-n3") {
  try { const r = await n3Read(N3_MB, "getEvmExecutionResult", [sc.ContractParam.integer(rest[0])]);
    console.log(`  getEvmExecutionResult(${rest[0]}): ${JSON.stringify(r)}${r.value ? " = abi " + JSON.stringify(decodeAbiParameters([{ type: "tuple", components: [{ name: "success", type: "bool" }, { name: "returnData", type: "bytes" }] }], ("0x" + b64hex(r.value)) as Hex)) : ""}`); }
  catch (e: any) { console.log(`  getEvmExecutionResult(${rest[0]}): FAULT ${e.message}`); }
}
if (cmd === "meta-n3") {
  try { console.log(`  getExecutableState(${rest[0]}): ${JSON.stringify(await n3Read(N3_MB, "getExecutableState", [sc.ContractParam.integer(rest[0])]))}`); }
  catch (e: any) { console.log(`  getExecutableState(${rest[0]}): FAULT ${e.message}`); }
  try { console.log(`  getMetadata(${rest[0]}): ${JSON.stringify(await n3Read(N3_MB, "getMetadata", [sc.ContractParam.integer(rest[0])]))}`); }
  catch (e: any) { console.log(`  getMetadata(${rest[0]}): FAULT ${e.message}`); }
}
