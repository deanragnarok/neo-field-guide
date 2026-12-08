// NeoFS REST gateway (neofs-rest-gw v0.21) write path with v2 auth, as a browser dApp would do it with a wallet:
//   1. POST /v2/auth/session (CONTAINER_PUT + CONTAINER_SET_EACL)  -> unsigned token + lock  -> user signs -> /v2/auth/session/complete
//   2. POST /v1/containers  with  Authorization: Bearer <session token>   (container owned by the USER, not the gateway)
//   3. POST /v2/auth/bearer (PUT+GET allow for OTHERS) -> user signs -> /v2/auth/bearer/complete
//   4. POST /v1/objects/<cid> with Authorization: Bearer <bearer token>, then GET it back without auth.
//   5. A stranger's DELETE (no token) is refused and the object is still there (the eACL denies PUT and DELETE to OTHERS).
// Signing = the WALLETCONNECT scheme, which is byte-for-byte the NEP-21 / NeoLine `signMessage` format:
//   message = base64(token); salt = 16 random bytes; signed bytes = 01 00 01 f0 ‖ varint(len) ‖ hex(salt) ‖ message ‖ 00 00
//   (SHA-256, secp256r1), signature sent = r‖s (64 bytes) ‖ salt (16 bytes) = NeoLine's `data + salt`, key = compressed pubkey.
// The "user" is the neofs-aio S3 gateway's PUBLIC test wallet (checked into nspcc-dev/neofs-aio, password "s3"): no keys are created.
// Usage: npx tsx rest.ts <neofs-aio dir> [gateway URL, default http://localhost:8090]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { wallet, u } from "@cityofzion/neon-js";

const [aio, GW = "http://localhost:8090"] = process.argv.slice(2);
if (!aio) { console.error("usage: rest.ts <neofs-aio dir> [gateway]"); process.exit(2); }

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(GW + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" || body instanceof Uint8Array ? body as any : JSON.stringify(body) });
  const text = await r.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  return { status: r.status, json, headers: r.headers };
}

// NEP-21 signMessage(message) equivalent: returns { data: r‖s hex, salt: hex } like NeoLine.
function signMessageLikeNeoLine(acct: wallet.Account, message: string) {
  const salt = randomBytes(16).toString("hex");                    // 32 hex chars
  const salted = salt + message;                                    // hex(salt) ‖ base64 text, as ASCII
  const lenHex = u.num2VarInt(salted.length);
  const msgHex = "010001f0" + lenHex + u.str2hexstring(salted) + "0000";
  const data = wallet.sign(msgHex, acct.privateKey);               // sha256 + secp256r1, 64-byte r‖s hex
  return { data, salt, publicKey: acct.publicKey };
}

async function main() {
  const wj = JSON.parse(readFileSync(join(aio, "s3-gw/wallet.json"), "utf8"));
  const acct = new wallet.Account(wj.accounts[0]);
  await acct.decrypt("s3");
  console.log(`user ${acct.address} (neofs-aio s3-gw public test wallet)`);
  const gw = (await call("GET", "/v1/gateway")).json.address;
  console.log(`gateway ${gw}`);
  console.log(`network-info ${JSON.stringify((await call("GET", "/v1/network-info")).json)}`);

  // 1. Session token v2 for CONTAINER_PUT
  const sess = (await call("POST", "/v2/auth/session", { issuer: acct.address, targets: [gw], contexts: [{ verbs: ["CONTAINER_PUT", "CONTAINER_SET_EACL"] }], "expiration-duration": "1h" })).json;
  const s1 = signMessageLikeNeoLine(acct, sess.token);
  const sessDone = (await call("POST", "/v2/auth/session/complete", { token: sess.token, lock: sess.lock, signature: s1.data + s1.salt, key: s1.publicKey, scheme: "WALLETCONNECT" })).json;
  console.log(`session token: ${JSON.stringify(sessDone).slice(0, 60)}…`);
  const sessTok = sessDone.token ?? sessDone;

  // 2. Container owned by the user
  const t0 = Date.now();
  const cr = await call("POST", "/v1/containers", { containerName: `kb-${Date.now()}`, placementPolicy: "REP 1", basicAcl: "eacl-public-read-write",
    // eacl-public-read (0x0FBF8CFF) has no bearer bit for PUT, so no bearer token can ever authorise an upload to it.
    // Pattern (G108): public-read-write basic ACL (bearer bit set for every op) + an eACL that denies PUT **and DELETE**
    // to OTHERS; the bearer token's ALLOW PUT then replaces the eACL for requests that carry it. PUT alone would leave
    // DELETE open: public-read-write gives OTHERS every op, so anyone could delete the stored objects.
    eacl: [{ operation: "PUT", action: "DENY", filters: [], targets: [{ role: "OTHERS", keys: [] }] },
           { operation: "DELETE", action: "DENY", filters: [], targets: [{ role: "OTHERS", keys: [] }] }] }, { Authorization: `Bearer ${sessTok}` });
  const cid = cr.json.containerId;
  console.log(`container ${cid} (${Date.now() - t0} ms)`);
  const ci = (await call("GET", `/v1/containers/${cid}`)).json;
  console.log(`  owner ${ci.ownerId} acl ${ci.cannedAcl} ${ci.basicAcl} policy ${ci.placementPolicy}`);
  if (ci.ownerId !== acct.address) throw new Error("container owner is not the user");
  console.log(`  eACL ${JSON.stringify((await call("GET", `/v1/containers/${cid}/eacl`)).json.records)}`);

  // 3. Bearer token: allow PUT for OTHERS (the gateway acts as "others" on the user's container)
  const bt = (await call("POST", "/v2/auth/bearer", { issuer: acct.address, records: [
    { operation: "PUT", action: "ALLOW", filters: [], targets: [{ role: "OTHERS", keys: [] }] },
    { operation: "GET", action: "ALLOW", filters: [], targets: [{ role: "OTHERS", keys: [] }] },
  ], lifetime: 100 })).json;
  const s2 = signMessageLikeNeoLine(acct, bt.token);
  const btDone = (await call("POST", "/v2/auth/bearer/complete", { token: bt.token, signature: s2.data + s2.salt, key: s2.publicKey, scheme: "WALLETCONNECT" })).json;
  const bearer = btDone.token ?? btDone;

  // Upload without the token must fail (proves the token is what authorises the write)
  try { await call("POST", `/v1/objects/${cid}`, "x", { "content-type": "application/octet-stream" }); console.log("UNEXPECTED: upload without bearer accepted"); }
  catch (e) { console.log(`upload without bearer refused: ${String(e).slice(0, 160)}`); }

  // 4. Upload + read back
  const payload = `hello from neo-dev-kb ${new Date().toISOString()}`;
  const up = await call("POST", `/v1/objects/${cid}`, payload, { "content-type": "application/octet-stream", Authorization: `Bearer ${bearer}`, "X-Attributes": JSON.stringify({ FileName: "hello.txt", "Content-Type": "text/plain" }) });
  const oid = up.json.object_id ?? up.json.objectId;
  console.log(`object ${cid}/${oid} ${JSON.stringify(up.json)}`);
  const r = await fetch(`${GW}/v1/objects/${cid}/by_id/${oid}`);
  const body = await r.text();
  console.log(`GET ${r.status} content-type ${r.headers.get("content-type")} owner ${r.headers.get("x-owner-id")} body-match ${body === payload}`);
  // A stranger's DELETE (no token: the gateway's own key, OTHERS on the user's container) must be refused and the object kept
  const del = await fetch(`${GW}/v1/objects/${cid}/${oid}`, { method: "DELETE" });
  const delText = (await del.text()).trim().slice(0, 160);
  const kept = (await fetch(`${GW}/v1/objects/${cid}/by_id/${oid}`)).status === 200;
  const delRefused = del.status === 403 && kept;
  console.log(`stranger DELETE ${del.status === 403 ? "refused" : "NOT refused"}: ${del.status} ${delText} | object still there: ${kept}`);
  const bal = (await call("GET", `/v1/accounting/balance/${acct.address}`)).json;
  console.log(`balance ${JSON.stringify(bal)}`);
  console.log(`RESULT ${body === payload && ci.ownerId === acct.address && delRefused ? "OK" : "FAIL"} cid=${cid} oid=${oid}`);
}
main().catch((e) => { console.error(String(e)); process.exit(1); });
