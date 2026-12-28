# Meshline: encrypted messaging on N3 identities

**Status:** source read + **run** 2026-12-08: two accounts messaged each other through the public relay, the registry contract was rebuilt byte-identical to MainNet's and tested on devpack 3.10.0 and 3.11.3, and wallet signing formats were checked against the SDK's verifier (`scripts/verify_meshline.sh`, `recipes/meshline-messaging.md`). **Browser page run** 2026-12-08: `templates/n3-dapp-meshline-chat` (NEP-21 signer, IndexedDB, invite link, chat), headless e2e against the public relay **through a same-origin forwarder, because the relay has no CORS (G157)**. **Not run:** groups, channels, push gateways, the Expo adapter, the .NET SDK, the `meshline` CLI (no macOS build), a real NeoLine as signer.

**Sources (checked 2026-12-08):** github.com/meshline-network: `protocol` (`e293e37`, spec "Meshline Protocol 1.0, specification draft"), `sdk` (`05cba0f`; .NET `Meshline.Sdk` **1.8.0** on NuGet = released; TypeScript `@meshline/sdk` **0.1.0-alpha.8** on npm, 2026-11-04 = alpha), `client` (`6d43308`, CLI **v0.3.0**, development preview, Windows x64 + Linux x64 only), `contracts` (`fbcbdd3`, no tags). Online: meshline.org (protocol reader, SDK guides). Launched 2026-11-17 (Erik Zhang; NNT Week in Review 16–22 Nov).

## 1. What it is
An open protocol for end-to-end encrypted messaging where **a Neo N3 address is the long-term identity**. Devices hold their own keys; **public relays** store and forward ciphertext; an on-chain **`MeshlineRegistry`** lists the relays. Features: contacts (invite → request → accept), direct messages, groups (admins, invitations, secret rotation, key recovery), public channels (posts, follows), profiles, multi-device, push notifications via gateways, encrypted backups.

```
Client ──read──▶ MeshlineRegistry (N3 contract: relay id, HTTPS endpoint, status)
   │ HTTPS/WSS /meshline/v1
   ▼
Home relay ──DHT (/meshline/kad/1.0.0)──▶ finds the recipient's home relay
   └──relay RPC (/meshline/relay/1.0.0)──▶ recipient's relay ──▶ recipient's devices (sync, optional push gateway)
```
- The registry holds **relays only**: no user identities, contacts, routes or messages (spec `v1/en/README.md`). **Using Meshline sends no N3 transactions** and costs no GAS; only relay operators and the registry owner sign transactions.
- Clients are not DHT nodes; relays connect directly once the route is resolved.

**A wallet that chats itself:** OneGate has had a Meshline client built in since 2.2.0 (2026-12-24; .NET SDK 1.8.0, same MainNet registry; read from its source 2026-12-29, not run against our page). Its dAPI has no chat methods, so a dApp can't use the wallet's messages or devices: a chat inside your page still needs its own client and device keys (§3 onwards). The same N3 address can then have two devices, the wallet's and your page's; tell users which one shows their messages.

## 2. Networks and the registry
A Meshline network = **network magic + registry hash**, written `neo:<magic>:<registry>` (lower-case hex, no leading zeros; the spec says compare full strings, never normalise). Every signature and hash binds this string as `$context`, so a signature made for one network/registry is useless on another.

| Network | Context string | Registry | Relays (2026-12-08) |
|---|---|---|---|
| **N3 MainNet** | `neo:860833102:0x5979ba79431672a38a18a32cdc48fd7317818b70` | `MeshlineRegistry`, contract id 612, updatecounter 3, owner `NeCgaNjtQYvLbg665fdxHoN1p6ZBH9T8hL` | **1:** `NYL3hQqrCMRa2mQnqwB5tA4UosfwpBbNm4` (`0x55c76168…2f88`) → `https://relay.meshline.neo.builders/meshline/v1`, active since 2026-09-29 |
| N3 TestNet | **none** (no contract at that hash; no other deployment published) | – | – |

- **MainNet only (G155).** A dApp on TestNet still uses the MainNet context for messaging; account IDs then carry MainNet's magic (`neo:860833102:N…`) even for a TestNet user. That is harmless (no transactions), but don't build the context from the dApp's own network.
- **No relay server is open source** (2026-12-08: the four repos have clients, SDKs, spec and contract; the SDK tests use in-process fake relays). So you can't run a private Meshline network today: tests go through the public relay. A self-hosted network would need its own registry deployment *and* a relay implementation written from the spec.
- Read the registry without a wallet: `getRelayRegistrationFee` (**100 GAS** = `10000000000`, default and current), `getOwner`, `getRelay(hash160)`, `hasRelay`, `listRelays` (iterator of `[relayId, endpoint, status, updatedAtMs]`; use sessions or `templates/n3-rpc-iterator-client`). `status` ∈ `active` / `disabled` / `suspended`; only `active` relays are candidates, and the client still checks each relay's signed descriptor.
- Relay registration (operators only): `registerRelay(relayId, endpoint)` pulls the fee itself via a GAS transfer, so the signer needs **`CustomContracts` [registry, GAS]**; neo-cli's `invoke` (CalledByEntry) can't do the paid flow (contracts `docs/operations.md`; not run here). Boolean methods: require HALT **and** `true` (G151 pattern).

## 3. Identities and keys
- **Account ID** = CAIP-10 `neo:<magic>:<N3 address>`; the address must be the standard single-sig address of the account key (multisig, watch-only and contract accounts are refused by `Nep6AccountSigner`).
- **Account key** = the user's N3 key. It is needed only for **account-level actions**: establishing the account on a relay, authorising a new device, recovery, route changes. Day-to-day messaging uses **device keys** the SDK creates and keeps (Ed25519 signing and X25519 encryption keys in its store, wrapped by your `SecretProtector`).
- **Account signatures:** secp256r1 (P-256) ECDSA over **SHA-256 of the exact bytes** (canonical JSON with `$context`), 64-byte r‖s, no envelope (spec `general.md` "Account signatures"). **Which wallets can sign (G154):**

| How the page signs | Accepted? |
|---|---|
| NEP-21 provider `signMessage(base64(bytes), account, { isBase64Encoded: true })` (NeoLine 5.9.x routes this to `SignMessageV3`: `wallet.sign(hex)` = P-256 over SHA-256 of the raw bytes) | **yes** (format checked with the SDK's `verifyAccount`; the chat page runs on it with stand-in wallets; not yet with NeoLine itself) |
| NeoLine legacy `signMessage` (salted `01 00 01 f0 … 00 00` envelope, the format NeoFS uses), `signMessageWithoutSalt`, `signMessageV2` (magic + SHA-256 of a tx-like envelope) | **no** (`verifyAccount` false) |
| `Nep6AccountSigner.fromJson(walletJson, password, { context })` (SDK, decrypts a NEP-6 file in the app) | yes (run) |

  So a browser dApp can keep the user's key in their wallet: implement `AccountSigner { accountId, publicKey, sign(input) }` with NEP-21 `signMessage` + `isBase64Encoded: true`, decode the returned base64 `signature` to 64 bytes, and take `publicKey` from the wallet (NeoLine's result has `pubkey`, compressed by neon-core's default; the spec requires the compressed form). The wallet prompts once per account-level action, not per message.
- WalletConnect (CoZ SDK) and Neon: their message-signing formats weren't checked for Meshline; test with `scripts/probes/meshline/sigcheck.mjs`'s method before relying on them.

## 4. SDKs
| SDK | Package | Runtimes | Status |
|---|---|---|---|
| .NET | `Meshline.Sdk` 1.8.0 (NuGet) | .NET 10 | Released; used by the CLI (1.6.0) |
| TypeScript | `@meshline/sdk` + `@meshline/storage-node` + `@meshline/transport-node` (Node ≥ 24), `@meshline/storage-browser` (secure origin, IndexedDB, Web Locks), `@meshline/expo` (Expo 57, RN 0.86) — all `@alpha`, 0.1.0-alpha.8 | Node, browser, Expo | **Alpha**; Node run here |

The application supplies four things (`ApplicationDependencies`): the trusted `NetworkContext` (`NetworkContext.parse(...)`, from your config, never from a relay), `accountId`, a `RelayRegistry` (`new RpcRelayRegistry({ context, rpcUrl })` reads the contract; checks the node's magic; needs RPC sessions or inline iterator results), a **persistent** `SecretProtector` (`protect/unprotect(bytes, purpose)`; must still decrypt after a restart), and an `AccountSigner` for account-level actions. Then: `store.migrate()` → `client.initialize()` → `client.establishAccount()` (first run, new device, or resume) → `client.start()` → managers (`messageManager`, `groupManager`, `channelManager`, `profileManager`) → `dispose()` client, pool, store in that order.

**TypeScript alpha.8 needs a clock workaround (G153):** `start()` fails with `RangeError: An individual delay must be between zero and 60000 milliseconds` unless you pass `clock:` with a `delay()` that splits long waits (see the recipe).

## 5. Messaging flow (run 2026-12-08, Node, public relay)
1. Both sides `establishAccount()` (≈ 6.5–16 s each against `relay.meshline.neo.builders`; idempotent on later runs).
2. Contacts: A `messageManager.createInvite(expiresAtUnixSeconds)` (a signed ≈ 690-byte JSON object; share it any way you like: link, QR, your dApp's own storage) → B `addContact(invite)` → A sees `contactRequestChanged` (direction `incoming`, ≈ 4 s) → A `acceptContactRequest(B)` → both contacts `state: "active"`. `addContact` on an existing contact throws `ProtocolError: The account is already a contact`, so check `getContact(id)?.state === 'active'` first.
3. DM: `sendMessage(peer, { body: { contentType: 'text/plain', text } })` → `waitForSendStatus(id, 'targetAccepted')`; the peer gets `messageReceived` with the decrypted body. **Delivery took 21–30 s** each way (polling + relay hops), so a chat UI must show "sending…" and must not treat a slow send as failed.
4. Events: `contactRequestChanged`, `contactChanged`, `messageReceived`, `sendStatusChanged`, `conversationChanged`; background failures via `component.onLifecycle('backgroundError', …)`.

## 6. What a dApp adds to offer private chat
- A **Meshline context constant** (MainNet string above) separate from the dApp's chain config.
- **Signer:** NEP-21 `signMessage` with `isBase64Encoded: true` (§3), or a NEP-6 file the user loads; never ask for a WIF.
- **Storage + secret protection:** browser `@meshline/storage-browser` (one IndexedDB per network/account/device) and a `SecretProtector` that survives reloads (e.g. a non-extractable WebCrypto AES key kept in IndexedDB). Losing it means re-establishing the device (account signature again).
- **Contact exchange** through the app (show the invite as a link/QR, or publish it somewhere the other user can fetch). There is no global user directory (spec: out of scope).
- **Explain on the page** (SKILL.md rule): messages are end-to-end encrypted and go through a public relay run by a third party, cost nothing and are not on chain; a first-time setup asks the wallet to sign once; delivery takes up to ~30 s; the other person must accept the contact request before messages flow.
- Groups/channels are hosted by a chosen relay (`createGroup(relayId, …)`, `createChannel(relayId, …)`); not run here.

### Browser specifics (run 2026-12-08, `templates/n3-dapp-meshline-chat`)
- **CORS (G157):** the public relay sends no CORS headers, so relay HTTP must go through your own origin: `new RelayClientPool({ …, socketFactory: browserSocketFactory, fetch: (url, init) => fetch(rewrite(url), init) })` plus a forwarder for allow-listed relay hosts. The WebSocket and registry reads work directly.
- **Invite links:** the invite contains bytes; use `contactInviteCodec.stringify(invite)` / `.parse(text)` (exported by `@meshline/sdk`), not `JSON.stringify` (that gives `Expected a Uint8Array.` on `addContact`).
- **Wallet prompts:** first setup in a browser = 4 signatures (the page's key check + 3 for establishment); after a reload = 1 (the key check; the device is reused because the store and the protector key survive in IndexedDB). Wallet cancel → NEP-21 code 10006.
- **Timings in the browser:** received **3–5 s** after send (WebSocket push), the sender's status turns `targetAccepted` 15–30 s after send. Node (polling) took 21–30 s for both.
- Bundle: esbuild of `@meshline/sdk` + `@meshline/storage-browser` = 733 KB minified ESM; no build step for the page itself.

## 7. Building the registry contract
- Repo pins **.NET SDK 10.0.401 with `rollForward: disable`** in `global.json`, `nccs` 3.10.0, Framework 3.9.1. On a machine with only SDK 11: replace `global.json` with `{ "test": { "runner": "Microsoft.Testing.Platform" } }` (keep the test-runner line or `dotnet test --project` fails with `MSB1001: Unknown switch`) and `export DOTNET_ROLL_FORWARD=Major` (G24). Then the 100 tests pass and the NEF is **byte-identical to MainNet** (checksum 2606299563).
- **Devpack 3.11.3** (nccs + Framework + `Neo` 3.11.3): the contract compiles (2342-byte NEF vs 2376); the tests need one change, `iterator.Value(engine.ReferenceCounter)` → `iterator.Value(out _)` (G156); then they pass.
