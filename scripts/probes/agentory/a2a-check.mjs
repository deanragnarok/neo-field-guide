// Checks the A2A server an Agentory project generates (agentory-cli 1.4.3 or later), started without OPENAI_API_KEY:
// A2A v0.3 shapes in and out, the older parts[].type shape, contextId, tasks/get, error codes, and the card.
//   PORT=18647 PUBLIC_URL=https://agent.example.org OPENAI_API_KEY= npx tsx src/a2a-server.ts &
//   node a2a-check.mjs http://127.0.0.1:18647 https://agent.example.org
// The server of agentory-cli 1.4.2 and earlier fails most checks (it reads only parts[].type: G174).
const base = process.argv[2] ?? "http://127.0.0.1:18647";
const publicUrl = process.argv[3];
let failed = 0;
const check = (ok, m, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${m}${extra ? " — " + extra : ""}`); if (!ok) failed++; };
const call = (id, method, params) => fetch(`${base}/a2a`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }).then((r) => r.json());
const replyText = (r) => r.result?.status?.message?.parts?.find((p) => p.kind === "text")?.text;
const msg = (text, extra = {}) => ({ kind: "message", messageId: `m-${Math.random().toString(16).slice(2)}`, role: "user",
  parts: [{ kind: "text", text }], ...extra });

const card = await fetch(`${base}/.well-known/agent-card.json`).then((r) => r.json());
check(card.protocolVersion === "0.3.0" && card.preferredTransport === "JSONRPC", "card declares A2A 0.3.0 over JSONRPC",
  JSON.stringify({ protocolVersion: card.protocolVersion, preferredTransport: card.preferredTransport }));
if (publicUrl) check(card.url === `${publicUrl}/a2a`, "PUBLIC_URL sets the card's url", card.url);

const res1 = await call(1, "message/send", { message: msg("v0.3 ping") });
check(res1.result?.kind === "task" && res1.result.status?.state === "completed", "v0.3 message/send returns a completed Task",
  JSON.stringify(res1.result?.status?.state ?? res1.error));
check(/v0\.3 ping/.test(replyText(res1) ?? ""), "v0.3 text (parts[].kind) reaches the agent", JSON.stringify(replyText(res1)));
check(/LLM not configured/.test(replyText(res1) ?? ""), "no OPENAI_API_KEY: the agent answers itself (no OpenAI call)");
check(res1.result?.status?.message?.kind === "message" && !!res1.result.status.message.messageId, "reply is a v0.3 Message with messageId");

const ctx = res1.result?.contextId;
const res2 = await call(2, "message/send", { message: msg("again", { contextId: ctx }) });
check(res2.result?.contextId === ctx, "message.contextId continues the conversation");

const res3 = await call(3, "message/send", { message: { role: "user", parts: [{ type: "text", text: "old shape" }] } });
check(/old shape/.test(replyText(res3) ?? ""), "older parts[].type message is still read");

const res4 = await call(4, "tasks/get", { id: res1.result?.id });
check(res4.result?.id === res1.result?.id && res4.result?.status?.state === "completed", "tasks/get {id} returns the task");
const res5 = await call(5, "tasks/get", { id: "no-such-task" });
check(res5.error?.code === -32001, "unknown task: error -32001", JSON.stringify(res5.error));
const res6 = await call(6, "no/such/method", {});
check(res6.error?.code === -32601, "unknown method: error -32601", JSON.stringify(res6.error));

console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
