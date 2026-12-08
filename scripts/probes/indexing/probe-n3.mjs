// Read-only probe (2026-12-07): getblocknotifications, block-trigger app logs and WebSocket on public N3 TestNet nodes.

const GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf";
const call = async (url, method, params) => { const t = Date.now(); try { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15000) }); const j = await r.json(); return { ms: Date.now() - t, ...j }; } catch (e) { return { ms: Date.now() - t, error: String(e) }; } };
for (const url of ["https://testnet1.neo.coz.io:443", "http://seed1t5.neo.org:20332"]) {
  const v = await call(url, "getversion", []); console.log("\n==", url, v.result?.useragent ?? v.error);
  const h = (await call(url, "getblockcount", [])).result - 1;
  const bn = await call(url, "getblocknotifications", [ (await call(url,"getblockhash",[h])).result, { contract: GAS, name: "Transfer" }]);
  console.log("getblocknotifications:", bn.error ? JSON.stringify(bn.error).slice(0,150) : Object.fromEntries(Object.entries(bn.result).map(([k, v]) => [k, v.length])), bn.ms + "ms");
  const blk = await call(url, "getblock", [h, true]);
  console.log("block", h, "txs", blk.result.tx.length);
  const bl = await call(url, "getapplicationlog", [blk.result.hash]);
  console.log("getapplicationlog(block hash): triggers", bl.result?.executions?.map((e) => `${e.trigger}:${e.notifications.map(n=>n.eventname).join(",")}`), bl.error?.message ?? "");
}
// WebSocket
for (const ws of ["wss://testnet1.neo.coz.io:443/ws", "ws://seed1t5.neo.org:20332/ws"]) {
  await new Promise((res) => {
    let got = { blocks: 0, notes: 0, other: [] }, t0 = Date.now(), s;
    try { s = new WebSocket(ws); } catch (e) { console.log(ws, "ERR", e.message); return res(); }
    const done = (why) => { console.log("\n==", ws, why, JSON.stringify(got), Date.now() - t0 + "ms"); try { s.close(); } catch {} res(); };
    const timer = setTimeout(() => done("after 25 s"), 25000);
    s.onerror = (e) => { clearTimeout(timer); done("error " + (e.message ?? "")); };
    s.onopen = () => {
      s.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "subscribe", params: ["block_added"] }));
      s.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "subscribe", params: ["notification_from_execution", { contract: GAS.slice(2), name: "Transfer" }] }));
    };
    s.onmessage = (m) => { const j = JSON.parse(m.data); if (j.method === "block_added") { got.blocks++; got.lastBlock = j.params[0].index; } else if (j.method === "notification_from_execution") got.notes++; else got.other.push(JSON.stringify(j).slice(0, 120)); };
  });
}
