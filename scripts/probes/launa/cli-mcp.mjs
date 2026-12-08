// Launa CLI and MCP server against the local T4 seller, with no Launa account and no wallet key:
//   `launa inspect url` (reads the 402), MCP tools/list, launa_inspect_url, launa_platform_config,
//   and launa_pay_url without LAUNA_EVM_PRIVATE_KEY (must refuse, nothing signed).
//   PAYEE=0x… node cli-mcp.mjs
import { spawn, execFileSync } from "node:child_process";
import { startSeller } from "./seller.mjs";

let failed = 0;
const check = (ok, m) => { console.log(`  ${ok ? "✅" : "❌"} ${m}`); if (!ok) failed = 1; };
const seller = await startSeller({ payTo: process.env.PAYEE });
const url = `${seller.url}/api/quote`;
// A clean environment: no Launa key, no wallet key.
const env = { PATH: process.env.PATH, HOME: process.env.HOME, LAUNA_BASE_URL: "https://api.launa.io" };

console.log("1. launa inspect url");
const run = (args) => new Promise((res) => { const p = spawn("node", ["node_modules/@launaio/cli/dist/index.js", ...args], { env });
  let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d)); p.on("close", (code) => res({ code, out, err })); });
const ins = await run(["inspect", "url", "--url", url, "--json"]);
console.log(ins.out.slice(0, 900) || ins.err.slice(0, 400));
check(ins.code === 0 && /12227332/.test(ins.out) && /0x3eE9da67D85475a250423138cBf56aF511277958/i.test(ins.out), "inspect shows the T4 xGAS offer, no key needed");
const pay = await run(["pay", "url", "--url", url, "--json"]);
console.log(`  launa pay url without a key → exit ${pay.code}: ${(pay.err || pay.out).trim().slice(0, 200)}`);
check(pay.code !== 0, "pay url refuses without LAUNA_EVM_PRIVATE_KEY");

console.log("2. MCP server over stdio");
const mcp = spawn("node", ["node_modules/@launaio/mcp-server/dist/index.js"], { env, stdio: ["pipe", "pipe", "pipe"] });
let buf = ""; const waiters = new Map(); let id = 0; let stderr = "";
mcp.stderr.on("data", (d) => (stderr += d));
mcp.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1);
  try { const m = JSON.parse(line); waiters.get(m.id)?.(m); } catch { console.log("  non-JSON on stdout: " + line.slice(0, 100)); failed = 1; } } });
const rpc = (method, params) => new Promise((res, rej) => { const n = ++id; waiters.set(n, res);
  setTimeout(() => rej(new Error(`timeout ${method}`)), 60000); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "1" } });
mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
console.log(`  server ${init.result?.serverInfo?.name} ${init.result?.serverInfo?.version}`);
const tools = (await rpc("tools/list", {})).result?.tools ?? [];
console.log(`  ${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);
check(tools.some((t) => t.name === "launa_pay_url") && tools.some((t) => t.name === "launa_inspect_url"), "buyer tools listed");
const call = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); return { isError: r.result?.isError, text: (r.result?.content ?? []).map((c) => c.text).join("\n") || JSON.stringify(r.error) }; };
const pi = await call("launa_inspect_url", { url });
console.log("  launa_inspect_url → " + pi.text.slice(0, 400).replace(/\n/g, " "));
check(!pi.isError && /12227332/.test(pi.text), "launa_inspect_url reads the T4 offer");
const pc = await call("launa_platform_config", {});
console.log("  launa_platform_config → " + pc.text.slice(0, 300).replace(/\n/g, " "));
// The docs call this tool public, but the MCP server asks for a key first; the HTTP endpoint itself is public.
check(/LAUNA_API_KEY required/.test(pc.text), "launa_platform_config wants LAUNA_API_KEY in the MCP server (GET /config/platform needs none)");
const pub = await (await fetch("https://api.launa.io/config/platform")).json();
check(pub.evm_networks.some((n) => n.network === "eip155:12227332" && n.enabled) && !pub.payment_tokens.some((t) => t.network === "eip155:12227332"),
  "GET /config/platform: Neo X Testnet enabled, but no payment token listed for it");
check(pub.testnet_facilitator_external_url === "https://testnet.facilitator.launa.dev", "testnet facilitator URL published there");
const pp = await call("launa_pay_url", { url });
console.log("  launa_pay_url without a key → " + pp.text.slice(0, 200).replace(/\n/g, " "));
check(pp.isError || /key|LAUNA_EVM_PRIVATE_KEY|signer/i.test(pp.text), "launa_pay_url refuses without a wallet key");
const desc = tools.find((t) => t.name === "launa_pay_url");
console.log(`  launa_pay_url input schema: ${JSON.stringify(desc?.inputSchema?.properties ?? {}).slice(0, 400)}`);
mcp.kill(); seller.close();
if (stderr.trim()) console.log(`  (server stderr: ${stderr.trim().slice(0, 200)})`);
console.log(failed ? "RESULT FAIL" : "RESULT PASS");
process.exit(failed);
