// A stand-in for Agentory's managed-metadata API, to check what agentory-cli signs. It answers
// POST /api/registration-metadata/challenge with one challenge per request, taken in order from MODES:
//   foreign       a login-style text for another site (what a wrong or hostile origin could send)
//   wrong-agent   Agentory's statement, but for another agentId
//   wrong-content Agentory's statement, but for other metadata (content hash)
//   expired       Agentory's statement, already expired
//   good          Agentory's statement for exactly this request
// Every other request (the upload) is logged with whether it carries an Authorization header (= the CLI
// signed), then refused with 503, so nothing is ever published. Run it against a project whose
// AGENTORY_API_BASE_URL is http://127.0.0.1:<port> (the CLI accepts http only for localhost).
//   node fake-agentory-api.mjs <port> foreign,wrong-agent,wrong-content,expired,good
import { createServer } from "node:http";
const port = Number(process.argv[2] ?? 18648);
const modes = (process.argv[3] ?? "foreign,good").split(",");
let n = 0;
const log = (o) => console.log(JSON.stringify(o));
const statement = (b, over = {}, issued = new Date(), expires = new Date(Date.now() + 5 * 60_000)) => {
  const f = { Version: "1", Challenge: `fake-${n}`, Signer: b.signerAddress, Chain: b.chainId, Registry: b.agentRegistry,
    Agent: b.agentId, Content: `sha256:${b.contentHash}`, Issued: issued.toISOString(), Expires: expires.toISOString(), ...over };
  return { challengeId: f.Challenge, expiresAt: f.Expires,
    message: ["Agentory managed registration metadata upload", ...Object.entries(f).map(([k, v]) => `${k}: ${v}`)].join("\n") };
};
createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "POST" && req.url === "/api/registration-metadata/challenge") {
      const b = JSON.parse(body || "{}");
      const mode = modes[Math.min(n, modes.length - 1)]; n++;
      let ch;
      if (mode === "foreign") ch = { challengeId: `fake-${n}`, expiresAt: new Date(Date.now() + 300_000).toISOString(),
        message: "example.com wants you to sign in with your Ethereum account:\n" + b.signerAddress + "\n\nNonce: 12345678" };
      else if (mode === "wrong-agent") ch = statement(b, { Agent: String(BigInt(b.agentId) + 1n) });
      else if (mode === "wrong-content") ch = statement(b, { Content: "sha256:" + "ab".repeat(32) });
      else if (mode === "expired") ch = statement(b, {}, new Date(Date.now() - 600_000), new Date(Date.now() - 300_000));
      else ch = statement(b);
      log({ event: "challenge", mode, agentId: b.agentId, signer: b.signerAddress });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ch));
      return;
    }
    log({ event: "other-request", method: req.method, url: req.url, signed: Boolean(req.headers.authorization) });
    res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "fake API: upload refused on purpose" }));
  });
}).listen(port, "127.0.0.1", () => log({ event: "listening", port, modes }));
