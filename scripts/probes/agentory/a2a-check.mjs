// Sends A2A JSON-RPC `message/send` to a generated Agentory agent (with an echo in place of the LLM) in two
// shapes: the one its server reads (parts[].type) and the A2A v0.3 shape (kind, messageId, parts[].kind).
//   node a2a-check.mjs http://127.0.0.1:18647
const base = process.argv[2] ?? "http://127.0.0.1:18647";
let failed = 0;
const check = (ok, m, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${m}${extra ? " — " + extra : ""}`); if (!ok) failed++; };
const call = (id, method, params) => fetch(`${base}/a2a`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }).then((r) => r.json());
const reply = (r) => r.result?.messages?.at(-1)?.parts?.[0]?.text;

const card = await fetch(`${base}/.well-known/agent-card.json`).then((r) => r.json());
check(card.name && Array.isArray(card.skills), "agent card served", `url in card: ${card.url}`);
check(!card.protocolVersion, "card has no protocolVersion / preferredTransport (pre-0.3 card)", JSON.stringify(Object.keys(card)));
const res1 = await call(1, "message/send", { message: { role: "user", parts: [{ type: "text", text: "ping" }] } });
check(reply(res1) === "echo (0 earlier): ping", "parts[].type message gets an answer", reply(res1));
const res2 = await call(2, "message/send", { message: { role: "user", parts: [{ type: "text", text: "again" }] }, configuration: { contextId: res1.result.contextId } });
check(reply(res2) === "echo (1 earlier): again", "configuration.contextId continues the conversation", reply(res2));
const res3 = await call(3, "tasks/get", { taskId: res1.result.id });
check(res3.result?.id === res1.result.id && res3.result.status === "completed", "tasks/get returns the task (status is a plain string)");
const res4 = await call(4, "message/send", { message: { kind: "message", messageId: "m-1", role: "user", parts: [{ kind: "text", text: "v0.3 ping" }] } });
check(reply(res4) === "echo (0 earlier): ", "A2A v0.3 message (parts[].kind) reaches the agent as EMPTY text", JSON.stringify(reply(res4)));
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
