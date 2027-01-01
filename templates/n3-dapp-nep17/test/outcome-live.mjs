// Read-only TestNet check of the page's "earlier send" check (G181, G177): the functions web/app.js runs before every
// send, against the public TestNet nodes in web/config.testnet-demo.json. Nothing is signed or sent.
// Uses a public TestNet GAS transfer (the NeoFS deposit in G181) and reads its sender, recipient and amount from the
// chain itself; then checks that recentSends finds it on the merged node histories, txStatus finds it and calls an
// unknown hash "absent", and pendingFrom runs on every node's mempool.
// Usage: node test/outcome-live.mjs [txid]
import fs from "node:fs/promises";
import { txStatus, goneForGood, pendingFrom, recentSends, transferEvents, hashToAddress, GAS_HASH, rpcAll } from "../web/nep17.js";

const TX = process.argv[2] ?? "0xf793fcdb9a40eb4045a5eb875fbdd7ae7b9af349423d3631dcbd996bdd8de9a9";
const cfg = JSON.parse(await fs.readFile(new URL("../web/config.testnet-demo.json", import.meta.url), "utf8"));
const urls = [cfg.rpc].flat();
let failed = 0;
const check = (ok, m, extra = "") => { console.log(`  ${ok ? "✅" : "❌"} ${m}${!ok && extra ? " — " + extra : ""}`); if (!ok) failed = 1; };

async function rpcAt(url, method, params) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20000) });
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw Object.assign(new Error(`${method}: ${body.error.message}`), { rpc: true, code: body.error.code });
  return body.result;
}

console.log(`== outcome-live: ${urls.map((u) => new URL(u).host).join(", ")} | tx ${TX}`);
const versions = await rpcAll(urls, "getversion", [], rpcAt);
for (const v of versions) console.log(`    ${new URL(v.url).host}: ${v.result ? `${v.result.useragent} magic ${v.result.protocol.network}` : `no answer (${v.error.message})`}`);
check(versions.every((v) => !v.result || v.result.protocol.network === cfg.network), "every answering node is on TestNet (magic matches the config)");

const st = await txStatus(urls, TX, rpcAt);
check(st.state === "halt", `txStatus(public tx) = halt`, st.state);
const raw = (await rpcAll(urls, "getrawtransaction", [TX, true], rpcAt)).find((r) => r.result)?.result;
const sender = raw.sender, t = transferEvents(st.log, GAS_HASH).find((e) => e.from && e.to);
const to = await hashToAddress(t.to), when = raw.blocktime;
console.log(`    sender ${sender}, GAS transfer of ${t.amount} to ${to}, block time ${new Date(when).toISOString()}`);

const r = await recentSends(urls, sender, GAS_HASH, to, t.amount, when - 60_000, rpcAt, when + 60_000);
check(r.answered >= 1 && r.sends.some((s) => s.txid === TX), `recentSends finds it (${r.answered}/${urls.length} nodes gave a history)`, JSON.stringify(r.sends));
const perNode = await Promise.all(urls.map((u) => recentSends([u], sender, GAS_HASH, to, t.amount, when - 60_000, rpcAt, when + 60_000)
  .then((x) => `${new URL(u).host}: ${x.answered ? (x.sends.some((s) => s.txid === TX) ? "listed" : "NOT listed") : "no history"}`)));
for (const line of perNode) console.log(`    ${line}`);
const other = await recentSends(urls, sender, GAS_HASH, to, t.amount + 1n, when - 60_000, rpcAt, when + 60_000);
check(!other.sends.length, "a different amount doesn't match");

const absent = await txStatus(urls, "0x" + "00".repeat(31) + "07", rpcAt);
check(absent.state === "absent", "txStatus(unknown hash) = absent (every node answered 'unknown', G195)", absent.state);
const GHOST = "0x" + "00".repeat(31) + "07", tip = Math.max(...(await rpcAll(urls, "getblockcount", [], rpcAt)).map((r) => r.result ?? 0));
check(await goneForGood(urls, GHOST, tip - 100, rpcAt), "goneForGood: unknown tx, last valid block 100 blocks ago → yes (real -103 answers)");
check(!await goneForGood(urls, GHOST, tip + 20, rpcAt), "goneForGood: last valid block not there yet → no");
check(!await goneForGood(urls, TX, raw.validuntilblock, rpcAt), "goneForGood: a mined tx, long past its last valid block → no");
const { txids: pend, complete } = await pendingFrom(urls, sender, rpcAt);
const pools = await rpcAll(urls, "getrawmempool", [], rpcAt);
check(pools.some((p) => Array.isArray(p.result)), `pendingFrom ran on the mempools (${pools.map((p) => `${new URL(p.url).host} ${Array.isArray(p.result) ? p.result.length : "-"}`).join(", ")}): ${pend.length} pending from the sender, ${complete ? "all" : "not all"} looked at`);
console.log(failed ? "OUTCOME-LIVE: FAILED" : "OUTCOME-LIVE: ALL PASSED");
process.exit(failed);
