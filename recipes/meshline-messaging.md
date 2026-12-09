# Recipe: encrypted messages between two N3 accounts with Meshline (Node)

**Status:** ✅ Tested 2026-12-08 (macOS arm64), unattended: `bash scripts/verify_meshline.sh` with two throwaway accounts and a kept state folder; a second run with the same state reuses every device (2 per account, G166). Tools: Node 24.22.3, `@meshline/sdk` / `storage-node` / `transport-node` **0.1.0-alpha.8**, MainNet RPC `mainnet1.neo.coz.io` (read-only), relay `relay.meshline.neo.builders` (the only one in the MainNet registry). .NET SDK 11.0.100 for the contract part (§5).
**Costs:** nothing. Messaging reads the registry and talks to the relay; **no transaction is sent** on any network.
**Background:** `knowledge/concepts/meshline.md`; gotchas G153–G155, G157, G166 (`knowledge/gotchas/meshline.md`), G156.

## 1. What you need
- Node ≥ 24 (the Node adapters require it).
- **Two throwaway N3 accounts of your own** in NEP-6 files, each with a neo-go `--wallet-config` unlock file (`Path` + `Password`, mode 600), passed to the scripts by path. The scripts' loader (`wallet-config.mjs`) opens the key in the test process, which SKILL.md allows only here: it refuses an account that holds anything on MainNet or more than 0.001 GAS on TestNet. Never funded, never send a transaction, never used for anything else: they only sign Meshline messages. For a real app the user's own wallet signs (§4).
- **Don't use shared public test accounts** (such as NeoGo's `.docker/wallets`): an account holds at most 8 Meshline devices, every new store or browser profile is a new device, and shared accounts fill up from everyone's runs (G166). An old device that signed contact grants can't be removed or replaced until the contacts confirm a grant from a newer device.
- **Keep one device per place:** a fixed store folder in Node, a persistent profile in a browser. The verify script keeps both under `MESHLINE_STATE`; each account then has 2 devices (Node + browser) however often it runs.
- Create the accounts with neo-go (v0.124.0 used; the password prompt needs a terminal):
```sh
umask 077; mkdir -p ~/meshline-accounts
neo-go wallet init -w ~/meshline-accounts/a.json
neo-go wallet create -w ~/meshline-accounts/a.json     # asks for an account name and a new password
{ printf 'Path: "%s"\nPassword: ' ~/meshline-accounts/a.json; python3 -c 'import getpass, json; print(json.dumps(getpass.getpass()))'; } > ~/meshline-accounts/a.yml
neo-go wallet nep17 transfer --wallet-config ~/meshline-accounts/a.yml -r http://127.0.0.1:9 --token GAS --amount 0 --to <a's address>
```
The last line checks the unlock file offline: "connection refused" means the password opened the wallet, "password mismatch" means it didn't. Repeat for `b`. Never fund these accounts; Meshline needs no GAS.
- The Meshline network: **MainNet only** (G155): `neo:860833102:0x5979ba79431672a38a18a32cdc48fd7317818b70`.

## 2. Install
```sh
npm install @meshline/sdk@0.1.0-alpha.8 @meshline/storage-node@0.1.0-alpha.8 @meshline/transport-node@0.1.0-alpha.8
```
Pin the version: it's an alpha and guides on the repo's `main` may be ahead of npm.

## 3. Run it
The whole flow is `scripts/probes/meshline/chat.mjs` (≈ 120 lines):
```sh
cp scripts/probes/meshline/{package.json,chat.mjs,wallet-config.mjs} /tmp/ml && cd /tmp/ml && npm install
export MESHLINE_WALLET_A=~/meshline-accounts/a.yml MESHLINE_WALLET_B=~/meshline-accounts/b.yml
node chat.mjs ~/meshline-state/node
```
Expected (times from the runs): a `DEVICES` line per account (`NEW` the first time, `reused` after), both `established` in 6.5–16 s, `alice sees bob's request` ≈ 4 s after the invite, both contacts `state: "active"`, then each DM `targetAccepted` and received **21–30 s** after sending; three `PASS` lines. Keep `~/meshline-state/node`: a later run reuses the devices and contacts. `node chat.mjs <folder> --devices` only prints the device lists.

The pieces, in order:
1. **Dependencies per account:** `NetworkContext.parse(ctx)`, `new RpcRelayRegistry({ context, rpcUrl })`, `await Nep6AccountSigner.fromJson(json, password, { context })` (its `accountId` = `neo:860833102:N…`; `wallet-config.mjs` reads the wallet path and password from the unlock file), `new NodeSqliteStore(path)` (one DB per account and device), `new RelayClientPool({ context, accountId, fetch: createNodeRelayFetch(), socketFactory: createNodeSocketFactory() }, registry)`, a **persistent** `SecretProtector` (the probe uses AES-256-GCM with a random key file next to the DB, the purpose string as AAD).
2. **Client:** `new MeshlineClient({ context, accountId, registry, secretProtector, accountSigner, store, relayClients: pool, clock })`, with **`clock` = the G153 workaround** (without it `start()` throws `RangeError … 60000 milliseconds`):
   ```js
   const clock = { ...systemClock, async delay(ms, signal) {
     while (ms > 60000) { await systemClock.delay(60000, signal); ms -= 60000; }
     return systemClock.delay(ms, signal); } };
   ```
   Then `await store.migrate(); await client.initialize(); await client.establishAccount(); await client.start();`.
3. **Contact:** A `createInvite(nowSeconds + 3600)` → send the invite object to B any way → B `addContact(invite)` → A waits for `contactRequestChanged` (`direction: 'incoming'`) → A `acceptContactRequest(B.accountId)`. Skip if `getContact(peer)?.state === 'active'` (`addContact` on an existing contact throws `ProtocolError: The account is already a contact`).
4. **Message:** `sendMessage(peer, { body: { contentType: 'text/plain', text } })` → `waitForSendStatus(messageId, 'targetAccepted')`; the peer's `messageReceived` event carries the decrypted body.
5. **Shut down:** dispose client, pool, store (in that order), then `signer.dispose()`.

## 4. In a dApp page (run: `templates/n3-dapp-meshline-chat`)
Same flow with `@meshline/storage-browser` and an `AccountSigner` backed by the user's NEP-21 wallet: `sign(input)` = `provider.signMessage(base64(input), account, { isBase64Encoded: true })`, then base64-decode `signature` (64 bytes). Only that call signs the raw bytes; NeoLine's older `signMessage`/`signMessageWithoutSalt`/`V2` add envelopes and are refused (G154; check with `scripts/probes/meshline/sigcheck.mjs`). The wallet signs only for account-level steps (first setup, a new device), not per message. **The public relay has no CORS headers (G157)**, so the page's relay HTTP calls go through a same-origin forwarder (the template's `server.mjs`); invites travel as `contactInviteCodec.stringify(invite)`. Headless e2e with two stand-in wallets and persistent browser profiles passes (`bash scripts/verify_meshline.sh 4`). Tell the user on the page: end-to-end encrypted, passes through a third-party relay, nothing on chain and no fee, the other side must accept the contact request, delivery takes up to ~30 s.

## 5. The registry contract (build, test, compare with MainNet)
`bash scripts/verify_meshline.sh 1`: clones `meshline-network/contracts` at `fbcbdd3`, replaces its `global.json` (pins SDK 10.0.401 with `rollForward: disable`) by `{ "test": { "runner": "Microsoft.Testing.Platform" } }`, sets `DOTNET_ROLL_FORWARD=Major` (G24), builds and runs the 100 tests as pinned (nccs 3.10.0) and on devpack **3.11.3** (one test change, G156), and compares the pinned NEF with MainNet: **checksum 2606299563 on both, ABI identical**.

## 6. Checks the verify script makes
```sh
MESHLINE_WALLET_A=~/meshline-accounts/a.yml MESHLINE_WALLET_B=~/meshline-accounts/b.yml bash scripts/verify_meshline.sh
```
Step 1 (contract, above), step 2 (signature formats: raw accepted, 3 envelopes rejected), step 3 (the §3 flow, then a run without the clock fix to show G153; that check runs after the normal run because an account without a device doesn't reach `start()`), step 4 (the chat page, `templates/n3-dapp-meshline-chat`), step 5 (each account lists exactly 2 devices and the Node one is reused; `MESHLINE_EXPECT_DEVICES` if yours differ). State stays in `MESHLINE_STATE` (default `~/neo-work/meshline-state`); keep it and `PAGE_PORT`. Checked 2026-12-08: a second run with the kept state reuses the same 4 device IDs, and its browser setup signs once instead of four times.
