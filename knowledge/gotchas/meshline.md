# Gotchas: Meshline (encrypted messaging on N3 identities)

Read this when the task involves Meshline: private chats, groups or channels in a dApp, the Meshline SDKs, CLI or registry. Read the core list in [`../gotchas.md`](../gotchas.md) first. Background: [`../concepts/meshline.md`](../concepts/meshline.md).

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

<a id="g153"></a>
### G153 · Meshline TypeScript SDK
**Gotcha:** **`client.start()` always fails in `@meshline/sdk` 0.1.0-alpha.8** (and on `main` at `05cba0f`) with `RangeError: An individual delay must be between zero and 60000 milliseconds.` `establishAccount()` succeeds first, so it looks like a relay problem. Cause: `MeshlineClient#watchAuthorization` sleeps until the device/route authorisation expires (`(expires − now) × 1000` ms, days away), but `systemClock.delay` refuses anything above 60 000 ms. The .NET SDK has no such limit.

**Fix:** Pass your own clock to `MeshlineClient` that splits long waits:
```js
import { systemClock } from '@meshline/sdk';
const clock = { ...systemClock, async delay(ms, signal) {
  while (ms > 60000) { await systemClock.delay(60000, signal); ms -= 60000; }
  return systemClock.delay(ms, signal);
} };
new MeshlineClient({ ...deps, store, relayClients: pool, clock });
```
Remove it once a release fixes `#watchAuthorization` (`scripts/verify_meshline.sh` step 3 reports when the stock clock stops failing).

**Confirmed:** **Run** 2026-12-08 (`scripts/probes/meshline/chat.mjs`, Node 24.22.3, public relay `relay.meshline.neo.builders`): without the clock every run failed at `start()` (stack: `clock.js:12` ← `client.js:208 #watchAuthorization`); with it, the client established, exchanged contacts and delivered DMs both ways. Source: `typescript/packages/sdk/src/runtime/clock.ts:19`, `client.ts:179` on `main` `05cba0f`. Reviewed 2026-12-08: the README, quick start and examples call `start()` with the default clock (so it's the intended path), and the SDK's own `start()` tests use test clocks with no 60 s limit (`tests/portable/clock.ts`, `tests/support/clock.ts`), which is why they pass. Re-run 2026-12-09 (`verify_meshline.sh` step 3, alpha.8): messaging passes with the split clock, `start()` still fails without it.

<a id="g154"></a>
### G154 · Meshline signing / dApp wallets
**Gotcha:** **Meshline account signatures must cover the exact bytes** (P-256 over SHA-256 of the canonical JSON, no envelope). NeoLine's long-standing `signMessage` (salted `01 00 01 f0 … 00 00` envelope, the format NeoFS's REST auth uses, `n3-services.md` §3), `signMessageWithoutSalt` and `signMessageV2` (magic + SHA-256 of a transaction-like envelope) all produce signatures Meshline **rejects**, so a dApp that reuses its NeoFS signing code gets "invalid signature" from the relay. Conversely, people assume no browser wallet can sign Meshline objects and ask users for a key file.

**Fix:** Use the **NEP-21 provider's** `signMessage(base64(bytes), account, { isBase64Encoded: true })`: NeoLine 5.9.x sends it to `SignMessageV3`, which signs the decoded bytes as they are (`wallet.sign(hex)` = P-256/SHA-256). Wrap it as the SDK's `AccountSigner` (`accountId`, compressed `publicKey`, `sign(input)` → base64-decode the returned `signature` to 64 bytes). Otherwise use `Nep6AccountSigner.fromJson` with a NEP-6 file the user loads. Never ask for a WIF. Check any other wallet's format with `scripts/probes/meshline/sigcheck.mjs` first.

**Confirmed:** **Run** 2026-12-08 (`scripts/probes/meshline/sigcheck.mjs`, SDK 0.1.0-alpha.8 `verifyAccount`, a throwaway NEP-6 account): raw bytes ACCEPTED; legacy salted, without-salt and V2 envelopes REJECTED (`verify_meshline.sh` step 2). NeoLine source (`neoline` `609071d`, 2026-11-25): `extension/dapi/neo3-v2.ts` `signMessage` → `SignMessageV3`; `neo3-signature-v3.component.ts` signs `encodeNep21MessagePayload(message, isBase64Encoded).hex` with neon-core `wallet.sign` (5.10.1 `signing.js`: `sha256(hex)` then secp256r1). **Not yet run with NeoLine itself.**

<a id="g155"></a>
### G155 · Meshline networks
**Gotcha:** **Meshline exists on N3 MainNet only.** The `MeshlineRegistry` (`0x5979ba79431672a38a18a32cdc48fd7317818b70`) is deployed on MainNet (one active relay); TestNet has no registry, and **no relay server is open source**, so there is no TestNet or local Meshline network to point a TestNet dApp at, and `neo:894710606:<hash>` contexts fail (no contract, no relays). Building the context from the dApp's own network config breaks chat on TestNet.

**Fix:** Keep a separate Meshline context constant: `neo:860833102:0x5979ba79431672a38a18a32cdc48fd7317818b70`, with a MainNet RPC for `RpcRelayRegistry`. Messaging sends **no transactions** (the registry is only read), so a TestNet dApp can use it without spending anything; account IDs then read `neo:860833102:N…`. For tests use two throwaway accounts of your own, never funded, on the public relay (G166: shared public test accounts have full device lists), and say on the page that messages pass through a third-party relay. Re-check for a TestNet deployment or relay release in the release check.

**Confirmed:** 2026-12-08: `getcontractstate` on `mainnet1.neo.coz.io` (id 612, `MeshlineRegistry`) and `testnet1.neo.coz.io` (`Unknown contract`); every context string in the four `meshline-network` repos uses magic 860833102 with that registry (test-only variants aside); `listRelays` on MainNet: 1 relay, active. Repos list: `protocol`, `sdk`, `client`, `contracts` (no relay). Run: messaging on MainNet's relay, no transactions sent.

<a id="g157"></a>
### G157 · Meshline in the browser
**Gotcha:** **A web page can't reach the public Meshline relay directly.** `relay.meshline.neo.builders` (the only relay in the MainNet registry) sends **no `Access-Control-Allow-Origin`** for any origin and answers CORS preflight `OPTIONS` with 400, so the browser blocks every relay HTTP call. The SDK then fails `establishAccount()` with the vague `Account state or authorization could not be obtained. Local data and p…`; only the console shows the CORS error. Node and native clients are unaffected, which is why the Node probe works and the page doesn't. Reading the registry from the browser is fine (COZ's RPC allows CORS), and the relay's WebSocket connects directly.

**Fix:** Route relay HTTP through your own origin: give `RelayClientPool` a `fetch` that rewrites `https://<relay>/meshline/...` to `/meshline-relay/<relay>/meshline/...`, and forward that path server-side to **allow-listed relay hosts only**, dropping cookies, Origin and Referer (`templates/n3-dapp-meshline-chat/server.mjs`). Messages stay end-to-end encrypted, but that server sees session tokens and metadata, so the dApp operator runs it. Or ask the relay operator to send CORS headers. Serve the chat page from your own domain: its device keys and store live in the origin's IndexedDB, which every site on a shared NeoFS gateway origin can read (G177). The template's e2e also runs once without the proxy and expects the CORS refusal, so it notices when this changes.

**Confirmed:** **Run** 2026-12-08: `curl -i -H "Origin: …"` on `/meshline/v1/relay/descriptor` (200, no `access-control-*` headers, origins `http://127.0.0.1:8013` and `https://meshline.org`) and `OPTIONS` (400); headless Chromium: direct config → CORS errors in the console and the establishment error above; with the proxy, `templates/n3-dapp-meshline-chat` e2e passes (67–88 relay calls forwarded per run). Re-checked 2026-12-08 from 5 origins (incl. `https://meshline.org` and `null`): same; `OPTIONS` is 400 even without an `Origin` (IIS + ARR, no cookies). **Not known to be a bug:** the SDK's browser test relay (`typescript/tests/support/tls-peer.ts`) sends full CORS headers, but the platform guide says browser behaviour depends on "origin policy" and doesn't guarantee "deployed relay integration", and every first-party client is native, so it is unclear whether browser clients are meant to reach the relay directly.

<a id="g166"></a>
### G166 · Meshline devices
**Gotcha:** **A Meshline account holds at most 8 devices, and a new store or browser profile is a new device.** Setup then fails with `The device list is full; explicitly choose a device to replace.` (`DeviceAuthorizationError` `deviceSelectionRequired`; the error's `deviceSelection.devices` lists the 8). Device certificates last 365 days by default, so the list doesn't clear itself. Freeing a slot is blocked for any old device that signed contact grants: `deviceManager.removeDevice(id)` throws `ProtocolError: Device removal cannot guarantee contact authorization continuity.` (and `establishAccount({ replaceDeviceId })` runs the same check), until each contact has confirmed a grant signed by a remaining device. Shared accounts, such as NeoGo's public test wallets (`.docker/wallets`), fill up from everyone's test runs.

**Fix:** Test with **two throwaway accounts of your own** (never funded; Meshline needs no transaction), not shared public test accounts. Keep one device per place: in Node keep the store folder and the secret-protector key between runs; in a browser keep the profile (IndexedDB holds the device keys and the store) and the page's origin (same host and port). A test that opens a fresh browser context for each run adds a device each time; use a persistent profile (Playwright `launchPersistentContext`). Check the list with `client.deviceManager.refreshDeviceState()` (`certificates.length`). If a list is already full, use other accounts, or replace a device that has no contacts (`establishAccount({ replaceDeviceId })`, choosing from `deviceSelection.devices`). A failed `removeDevice` stays staged in the local store and blocks the next `establishAccount` (`operationParametersConflict`), so don't try it on a device with contacts.

**Confirmed:** 2026-12-08, `@meshline/sdk` 0.1.0-alpha.8 on the MainNet registry's relay. With NeoGo's public test wallets 2/3: a test with fresh Playwright contexts got the full-list error for both accounts, and `removeDevice` of the oldest device threw the continuity error. With two throwaway accounts, a kept Node store and persistent browser profiles: `scripts/verify_meshline.sh` run a second time with the same store and profiles: each account still lists 2 devices (Node + browser) with the same device IDs (step 5). Source: `src/components/device.ts` (`deviceLimit = 8`, the continuity check), `src/client/account-operations.ts` (365-day default validity).
