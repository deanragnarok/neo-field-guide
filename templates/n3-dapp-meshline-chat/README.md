# n3-dapp-meshline-chat: private chat between N3 addresses (Meshline)

A static page that adds **end-to-end encrypted chat** between two N3 wallet addresses with [Meshline](https://github.com/meshline-network/protocol), plus a tiny server that serves it and forwards the relay's HTTP calls. Drop the chat into any of our dApp pages (e.g. `templates/n3-dapp-nep17`): it needs only the NEP-21 provider the page already has.

**Status:** ✅ headless e2e on 2026-12-08, re-run 2026-12-12 (18/18, kept profiles: same device, 18 messages in history after reload), also from a fresh install via `verify_meshline.sh 4` (Chromium via Playwright 1.65.2, `@meshline/sdk` + `storage-browser` 0.1.0-alpha.8, Node 24.22.3) against the **real MainNet registry and its public relay**, two stand-in NEP-21 wallets. Not yet clicked through with a real NeoLine. Background: `knowledge/concepts/meshline.md`, gotchas G153–G155, G157.

## What it does
- Connects a NEP-21 wallet (NeoLine ≥ 5.9). The key stays in the wallet: account-level steps are signed with `signMessage(base64(bytes), address, { isBase64Encoded: true })`, which signs the raw bytes (G154). The page first signs a fixed setup message to get the public key and checks it is the connected address's key and that the wallet doesn't add an envelope.
- **Set up private chat:** opens the SDK with IndexedDB storage and a non-extractable AES-GCM key (also in IndexedDB) protecting device secrets, then `establishAccount()` + `start()`. First time in a browser: 4 wallet signatures; after a reload: 1 (the key check). No fee, no transaction.
- **Invite link** (`#invite=` + base64url of `contactInviteCodec.stringify(invite)`; the invite holds bytes, so plain `JSON.stringify` breaks it), **contact request**, **Accept**, **messages** with send status ("sending… can take ~30 s" → "delivered to their relay").
- Tells the user what happens: encrypted, through a third-party relay, not on chain, free, the other side must accept, delivery time.

## Why there's a server (G157)
The public relay (`relay.meshline.neo.builders`, the only one in the registry on 2026-12-08) sends **no CORS headers**, so a browser can't call it from your page. `server.mjs` serves `web/` and forwards `/meshline-relay/<host>/meshline/...` to `https://<host>/meshline/...` for **allow-listed hosts only** (`RELAY_HOSTS`, default the public relay), dropping cookies, Origin and Referer. The page's `RelayClientPool` gets a `fetch` that rewrites relay URLs to that path (`relayProxy` in `config.json`). The relay's WebSocket works directly. Messages stay end-to-end encrypted, but the server sees session tokens and metadata (who talks to whom, when): run it yourself, never use someone else's. `config.direct.json` (no proxy) is kept so the e2e notices if the relay adds CORS.

## Run
```sh
cd test && npm install && npm run vendor   # builds web/vendor/meshline.js (≈ 733 KB)
cd .. && node server.mjs 8013               # then open http://127.0.0.1:8013/ (localhost counts as a secure origin)
```
Meshline is **MainNet-only** (G155): `config.json`'s `meshlineNetwork` is MainNet's registry whatever network the rest of your dApp uses; `meshlineRpc` is only read.

## Test
```sh
cd test && MESHLINE_WALLET_A=~/meshline-accounts/a.yml MESHLINE_WALLET_B=~/meshline-accounts/b.yml node e2e.mjs
```
Uses **two throwaway N3 accounts of your own**, never funded, each with a neo-go `--wallet-config` unlock file (how to make them: `recipes/meshline-messaging.md` §1). **This test opens the keys in its own process** (`test/wallet-config.mjs` reads the unlock file and decrypts the account for the SDK's `Nep6AccountSigner`). It's the one named exception to SKILL.md's headless-test rule: only for accounts made just for Meshline tests, only while they're unfunded, and only for signing messages. The loader refuses an account that holds anything on MainNet or more than 0.001 GAS on TestNet. Never use these accounts for builds, payments or other tests. Don't use shared public test accounts: their device lists fill up (max 8 devices, G166). alice and bob are persistent browser profiles in `MESHLINE_PROFILES` (default `test/.profiles`, git-ignored) with stand-in NEP-21 wallets whose `signMessage` is signed in Node by the SDK's `Nep6AccountSigner`. Keep that folder and `PORT` (IndexedDB belongs to the origin): then every run reuses the same device per account. Checks: setup on both, invite → request → accept, a message each way received and decrypted (3–5 s) and marked delivered (another 15–30 s), reload keeps the device and history (the page fills contacts and then history from IndexedDB after it says "ready", so a test waits for the list instead of counting at once), wallet cancel, an envelope-signing wallet refused (G154), no proxy → CORS refusal (G157), no page errors. The cancel, envelope and no-proxy checks use throwaway contexts that stop before registering a device.

## Adapting
- Add the chat block to your page and reuse your wallet object: you need `getAccounts()` and `signMessage`.
- Put `server.mjs`'s forwarding route in your own backend if you have one; keep the allow-list.
- The G153 clock workaround is in `chat.js`; remove it when the SDK fixes `#watchAuthorization`.
