// Read-only probe (2026-12-07): latest/safe/finalized tags and WebSocket newHeads + logs on public Neo X T4 nodes.

const RPC = "https://neoxt4seed1.ngd.network", WSS = ["wss://neoxt4wss1.ngd.network", "wss://neoxt4wss2.ngd.network"];
const call = async (method, params) => { const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); return r.json(); };
for (const tag of ["latest", "safe", "finalized"]) { const r = await call("eth_getBlockByNumber", [tag, false]); console.log(tag, r.result ? parseInt(r.result.number) : JSON.stringify(r.error)); }
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
for (const ws of WSS) await new Promise((res) => {
  const got = { heads: 0, logs: 0, errs: [] }, t0 = Date.now(); let s;
  try { s = new WebSocket(ws); } catch (e) { console.log(ws, e.message); return res(); }
  const done = (w) => { console.log("==", ws, w, JSON.stringify(got), Date.now() - t0 + "ms"); try { s.close(); } catch {} res(); };
  const t = setTimeout(() => done("after 30 s"), 30000);
  s.onerror = (e) => { clearTimeout(t); done("error"); };
  s.onopen = () => { s.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_subscribe", params: ["newHeads"] })); s.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "eth_subscribe", params: ["logs", { topics: [TRANSFER] }] })); };
  s.onmessage = (m) => { const j = JSON.parse(m.data); if (j.error) got.errs.push(j.error.message); if (j.method === "eth_subscription") { if (j.params.result.parentHash) { got.heads++; got.last = parseInt(j.params.result.number); } else { got.logs++; if (j.params.result.removed) got.removed = (got.removed ?? 0) + 1; } } };
});
