# n3-login: "Sign in with Neo"

A login page that uses a Neo N3 wallet instead of a password, and the small server that checks it (NEP-20, through the wallet's NEP-21 `authenticate`). Signing in sends no transaction and costs nothing. The server has no dependencies.

**Status:** ✅ Verified 2026-12-28 with `scripts/verify_login.sh` (Node 24.22.3, neon-js 5.10.1, Playwright 1.65.2 Chromium), with a stand-in wallet that applies NeoLine 5.9.10's checks (read from its source). Over HTTPS it ran behind a small local TLS proxy (the `__Host-` cookies hold in Chromium). **Not yet run with a real wallet, or behind Caddy or nginx.**

## Run it
```bash
npm start
```
Open `http://localhost:8787` in a browser with NeoLine 5.9.7 or later. The default network is TestNet.

For real use, put an HTTPS reverse proxy in front (the server listens on 127.0.0.1 only) and set:

| Variable | Meaning |
|---|---|
| `ORIGIN` | The exact address users see: `https://app.example.com`, nothing after it. Its hostname is what the wallet shows and signs |
| `NETWORKS` | Network magics you accept, comma-separated: `860833102` MainNet, `894710606` TestNet (default) |
| `PORT` | Local port (default 8787) |

Caddy, for example:
```
app.example.com {
	reverse_proxy 127.0.0.1:8787
}
```

## How it works
1. The page asks for a challenge. The server also puts it, signed, in a cookie that lasts 5 minutes.
2. The wallet checks that the challenge names the site it's on, asks the user, and signs.
3. The server checks the answer against the challenge in **that browser's** cookie, then starts a 12-hour session.

`server/nep20.mjs` is the signature check, `server/server.mjs` the sessions, `web/` the page. The "private note" stands in for your app's own data: replace `/api/note`, and keep looking data up by the session's address, never by one the page sends.

## What it protects against
Each has a test in `test/login.test.mjs`:

| Attack | Stopped by |
|---|---|
| A fake site passes your challenge to its visitor | The signature covers the domain, the server takes the domain from `ORIGIN`, never from the `Host` header (G210), **and the wallet refuses a domain that isn't the page's**. NeoLine does (from its source); see *Limits* for the case that isn't stopped |
| Somebody signs you in to **their** account, to read what you save there | The answer only counts in the browser that asked for the challenge (G210) |
| A recorded sign-in is sent again | Each challenge works once, for 5 minutes |
| Another site's page posts to your server | `Origin` must be your own site |
| A page script or another subdomain steals or plants the session | `HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-` cookie; strict Content-Security-Policy |

## Limits
- **A fake site can still get through with a QR code or a `neoauth://` link.** OneGate checks the domain in its built-in browser, but for a scanned or linked request it only shows the domain and the callback address (from its source, not run). A fake site can show your real challenge with its own callback; if the visitor approves, the attacker is signed in as them. The server can't tell. So a login alone must never move value or change who controls an account: ask for a fresh wallet approval (a transaction) for that. Tell users to approve a scanned sign-in only if the callback address is yours too. This template doesn't use QR codes.
- **Signing in proves who signed, not what they hold.** To unlock something for token or NFT holders, read the chain each time it matters.
- **Single-signature accounts only.** Multi-signature and contract accounts have no single key, and NeoLine refuses hardware wallets.
- **Wallets:** any that offer NEP-20 through NEP-21 (NeoLine; OneGate from its source). Neon and other WalletConnect wallets can't: WalletConnect has no `authenticate`. Offer those users another way in.
- **Sessions are in memory.** A restart signs everybody out, and several server processes would need shared storage (see the comment in `createApp`).
- **Set a rate limit in the proxy**, for example 10 requests a minute per IP on `/api/login`. An address keeps at most 10 sessions, and a full store (50,000) drops the oldest one. New keys are free, so without a rate limit somebody can push everybody else's sessions out: they can sign in again at once, but not stay signed in. Caddy needs a plugin for this; nginx has `limit_req`.
- Don't host the page on a shared NeoFS gateway address: other people's pages there have the same origin (G177). Use your own domain.

## Tests
```bash
npm test
npm ci && npx playwright install chromium && npm run e2e
```
