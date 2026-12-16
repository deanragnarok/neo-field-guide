// Tests for ../web/nft.js (Node ≥ 20, no dependencies).
//   node nft-test.mjs                                          offline checks
//   node nft-test.mjs <rpc> <contract> <owner> <count> [name]   plus listNfts against a chain: exactly <count> tokens,
//                                                              and one named [name] if given
import { createHash } from "node:crypto";
import { SYSCALLS, accountBytes, tokensOfScript, mediaUrl, parseProperties, listNfts, rpcClient, b64 } from "../web/nft.js";

let failed = 0;
const check = (ok, m, extra = "") => { console.log(`  ${ok ? "✅" : "❌"} ${m}${extra ? " — " + extra : ""}`); if (!ok) failed++; };
const hex = (b) => Buffer.from(b).toString("hex");

console.log("== offline");
for (const [name, bytes] of Object.entries(SYSCALLS))
  check(hex(bytes) === createHash("sha256").update(name).digest("hex").slice(0, 8), `syscall id ${name}`);
// NeoGo's public test account: address and script hash (big-endian display) from the neo-go docs.
const le = await accountBytes("NbTiM6h8r99kpRtb428XcsUk1TzKed2gTc");
check(hex(le) === hex(await accountBytes("0x" + hex(Buffer.from(le).reverse()))), "address and 0x hash give the same bytes");
let bad = false; try { await accountBytes("NbTiM6h8r99kpRtb428XcsUk1TzKed2gTd"); } catch { bad = true; }
check(bad, "a bad checksum is refused");
const s = tokensOfScript("0x50ac1c37690cc2cfc594472833cf57505d5f46de", le, 20);
check(s[0] === 0x57 && s.includes(0x41) && s.at(-1) === 0x40, "tokensOf script: INITSLOT … RET", `${s.length} bytes`);
let capErr = false; try { tokensOfScript("0x" + "00".repeat(20), le, 101); } catch { capErr = true; }
check(capErr, "max above 100 refused");
check(mediaUrl("https://rest.t5.fs.neo.org/v1/objects/x/by_id/y", null) === "https://rest.t5.fs.neo.org/v1/objects/x/by_id/y", "https picture kept");
for (const u of ["javascript:alert(1)", "data:image/svg+xml,<svg onload=alert(1)>", "http://x.example/a.png", "ipfs://Qm", "", null])
  check(mediaUrl(u, "https://gw") === null, `not loaded: ${String(u).slice(0, 24)}`);
const cid = "CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s", oid = "2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6";
check(mediaUrl(`neofs:${cid}/${oid}`, "https://rest.t5.fs.neo.org/") === `https://rest.t5.fs.neo.org/v1/objects/${cid}/by_id/${oid}`, "neofs:<cid>/<oid> → gateway URL");
const enc = (t) => ({ type: "ByteString", value: b64(new TextEncoder().encode(t)) });
const props = parseProperties({ type: "Map", value: [{ key: enc("name"), value: enc("Piece 1") }, { key: enc("n"), value: { type: "Integer", value: "7" } }] });
check(props.name === "Piece 1" && props.n === "7", "properties map parsed");
// One token whose properties FAULTs doesn't fail the list.
const stub = async (method, params) => method === "invokescript"
  ? { state: "HALT", stack: [{ type: "Array", value: [{ type: "ByteString", value: "AQ==" }, { type: "ByteString", value: "Ag==" }] }] }
  : params[2][0].value === "Ag==" ? { state: "FAULT", exception: "boom" } : { state: "HALT", stack: [{ type: "Map", value: [{ key: enc("name"), value: enc("ok") }] }] };
const r = await listNfts(stub, "0x" + "11".repeat(20), "NbTiM6h8r99kpRtb428XcsUk1TzKed2gTc", { max: 2 });
check(r.items.length === 2 && r.items[0].props.name === "ok" && r.items[1].error === "boom" && r.capped, "a FAULTing token is reported, the rest listed; capped flag");

const [url, contract, owner, count, name] = process.argv.slice(2);
if (url) {
  console.log(`== listNfts on ${url}`);
  const out = await listNfts(rpcClient(url.split(",")), contract, owner, { max: 20 });
  for (const it of out.items) console.log(`     ${it.tokenId.slice(0, 16)}… ${JSON.stringify(it.props).slice(0, 100)}${it.error ? " ERROR " + it.error : ""}`);
  check(out.items.length === Number(count), `${count} token(s) listed`, `${out.items.length}`);
  if (name) check(out.items.some((it) => it.props.name === name), `one is named ${name}`);
}
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
