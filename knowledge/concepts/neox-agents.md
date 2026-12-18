# Agents on Neo X: session wallets, x402 gateways, ERC-8004 registration tools

Three tools that agent builders on Neo X meet, and how they fit with what this knowledge base already covers (x402 in `neox-core.md` §10 and G125, ERC-8004 in `recipes/neox-erc8004-agent.md`, account abstraction in `neox-core.md` §7). Checked 2026-12-08 and 2026-12-09; Agentory CLI 2026-12-17.

| Section | Tool | What was checked |
|---|---|---|
| §1 | **onesig** (City of Zion): one signature → a session wallet | **Run** (v0.2.0) on Anvil and live T4 with a keystore owner, and in a page in headless Chromium (`scripts/verify_onesig_t4.sh`, `recipes/neox-onesig-session-wallet.md`). Real MetaMask click-through not done yet. |
| §2 | **Launa** (AxLabs): hosted x402 gateway, SDKs, CLI, MCP server | **Buyer side run on live T4** through Launa's public testnet facilitator, no account (`scripts/verify_launa_t4.sh`, `recipes/neox-x402-launa.md`). Seller side not run (needs a Launa account). |
| §3 | **Agentory CLI** (AxLabs): scaffold and register ERC-8004 agents | **Run** at 1.4.3 (`a59d7e3`): generated, registered on live T4 and listed on Agentory staging; key saving, the placeholder refusal and the challenge check run on an Anvil fork of T4; the generated A2A server checked locally (`scripts/verify_agentory_t4.sh`, `recipes/neox-agentory-register.md`). |

---

## 1. Session wallets from one signature: onesig

**Source:** github.com/CityOfZion/onesig, tag **v0.2.0** = `8e1f323` (2026-10-29), MIT. Not on npm (checked 2026-12-09). Peer dependency viem ^2; optional React hook. `README.md` and `SPEC.md` (v1) are short and worth reading whole.

### 1.1 What it does
The owner signs one fixed, human-readable message with their normal wallet (`personal_sign`). The library hashes the **signature** into a secp256k1 key and returns a viem account. The same owner, app, version and index give the same wallet every time, so nothing has to be stored. Built on Neo X for the WhisperDark agent game; works on any EVM chain.

```
message    = "<app> session wallet v<version> · <owner lower-case>[ #<index>]\n\n<consent line>"
privateKey = keccak256(signature bytes)   (re-hashed until it is a valid key)
```

| Export | Use |
|---|---|
| `deriveSessionWallet({ app, owner, provider \| signMessage, version?, index?, consent? })` | one signature → `{ address, privateKey, account }` |
| `deriveFromSignature(sig, params)` | pure derivation from a signature you already have |
| `buildMessage(params)` | the exact text the owner signs (validates `owner`, `index`, control characters, the ` · ` separator) |
| `assertDeterministic(params)` | signs twice and throws `NonDeterministicWalletError` if the two wallets differ |
| `useSessionWallet(opts)` from `@cityofzion/onesig/react` | caches `{ privateKey, … }` in `localStorage` per (owner, app, version, index) unless you pass `storage: null` (G175); on a cold start signs **twice** by default (`verifyOnFirstDerive: true`) |

Install, pinned: `npm i github:CityOfZion/onesig#v0.2.0 viem`. The package has no committed `dist/`; npm builds it with the `prepare` script during install, so an install with scripts turned off gives an empty package (G168). npm 11.19 prints `install-scripts … not yet covered by allowScripts` for it and still builds it.

### 1.2 Properties checked
Verified 2026-12-09 with `scripts/verify_onesig_t4.sh` (onesig v0.2.0, viem 2.58.10, @noble/curves 1.9.1, Foundry 1.10.1, Node 24.22.3). The owner is a Foundry keystore signing `personal_sign` through `cast wallet sign`: RFC-6979, like MetaMask and Ledger. `scripts/probes/onesig/onesig-run.mjs` runs onesig itself; `spec-probe.mjs` re-implements SPEC §3–§4 with viem alone and agrees.
- **Re-derivation is stable.** `assertDeterministic` passes for the keystore owner, a later `deriveSessionWallet` gives the same wallet, and the wallet is `keccak256(signature)` exactly. `app` and `index` each give a different wallet. The EIP-1193 path (`provider`, `personal_sign`) gives the same wallet as a local signer.
- **A random-nonce signer is refused.** `assertDeterministic` throws `NonDeterministicWalletError` for a signer that returns a valid but different signature each time (what ERC-1271 smart wallets do).
- **The message names no chain.** `personal_sign` has no chain ID, so the owner gets **the same session wallet on T4, Neo X MainNet and every other EVM chain** (G167).
- **The bytes decide the wallet.** The same signature with `v` = 0/1 instead of 27/28, or its high-`s` twin, still verifies for the owner but derives a different wallet: onesig v0.2.0 doesn't normalise (SPEC §8; G167).
- **The derivation never checks who signed.** `deriveFromSignature` accepts another account's signature and derives a wallet; `verifyMessage` against `owner` catches it (G167).
- **Payments work on Neo X.** On Anvil and on live T4 the owner funded the session wallet, the session wallet paid a payee with viem's default fees, a fresh derivation found the same funded wallet, and the rest was swept back. viem's `estimateFeesPerGas` gave tip 20 gwei, cap 44 gwei on T4, which meets G7. `cast send` to fund it needs `--priority-gas-price 20gwei` (G7: cast's default tip is 1 wei and T4 refuses it).

### 1.3 Using it on Neo X
- **Separate test and real funds by name:** put the network in `app` (e.g. `"MyGame T4"` / `"MyGame"`) or in `version`. Otherwise a session wallet funded on T4 has the same key as the user's MainNet session wallet.
- **Verify the signer** before deriving from a signature you didn't request yourself: `verifyMessage({ address: owner, message: buildMessage(p), signature })`.
- **Determinism once per device:** `useSessionWallet` with the default `verifyOnFirstDerive: true`, or `assertDeterministic` before the first funding. Smart-contract wallets (Safe, ERC-4337 accounts, Argent: ERC-1271 signatures) are unsupported by design.
- **Gas:** the session wallet is an ordinary EOA and needs native GAS for its own transactions (fund it from the owner with a small amount). As an x402 buyer it needs none: it signs EIP-3009 authorizations for xGAS and the facilitator pays the gas (§2). So "a session wallet holding pocket-change xGAS" pays per request with no popups and no gas.
- **Pocket change only.** The signature is the key: anyone who gets the owner to sign that exact message, on any site, can derive and drain the wallet. The React hook's default cache is the plaintext key in `localStorage`, readable by any script on the origin (G175). There is no on-chain revocation: "rotation" is a new `version` and a manual sweep. Sweep with a legacy-type transaction so the wallet ends at 0; an EIP-1559 send of `balance − gas × maxFeePerGas` strands the difference between cap and price paid (G192).
- **Cap payments in the app.** The session wallet signs without popups, so the page or agent must refuse amounts above its own cap.
- **Your own domain.** Never serve a session-wallet page from a shared NeoFS gateway origin: another site there can request the same signature under the same origin, and reads the same `localStorage` (G177, G175).

### 1.4 Page example
`scripts/probes/onesig/page/` is a static page (`index.html`, `app.js`, ~150 lines) for MetaMask or any EIP-1193 wallet: connect → create the session wallet → fund it from the owner → pay from it with no popup → return what's left to the owner (a legacy send, so it ends at 0: G192). Its choices: the network in the `app` string; `assertDeterministic` (two signatures) the first time on a device, then one signature compared with the cached **address**; the key kept only in memory; payments capped at 0.01 GAS; Neo X fees (tip ≥ 20 gwei, cap 2 × base + tip). `cd page/test && npm install && npm run vendor` bundles onesig and viem into `page/vendor/` (esbuild, ~400 KB); serve `page/` over http (wallets don't inject into `file://`). Defaults to T4; `?rpc=…&chainId=…&app=…` for other chains.

`page/test/e2e.mjs` drives it in headless Chromium (Playwright 1.65.2) on Anvil with a stand-in EIP-1193 wallet, verified 2026-12-09: two signatures on the first visit and one after a reload, the page's wallet equals the one derived in Node, `localStorage` holds the address and no key, funding through the wallet with tip 20 gwei, a payment from the session wallet with no wallet request, a payment above the cap refused, "Return what's left" leaving exactly 0 (checked 2026-12-16), cancel (4001) handled quietly, and a random-nonce wallet refused with nothing cached. A real MetaMask click-through has not been done yet.


### 1.5 onesig vs session keys
| You need | Use | On Neo X |
|---|---|---|
| A throwaway or agent wallet with no backend, any chain, today | onesig | Works with MetaMask/Ledger-style EOAs; nothing to deploy |
| Scoped, revocable authority over the user's real account | EIP-7702 or ERC-4337 session keys | EntryPoints v0.6–v0.9 and `Simple7702Account` are deployed; GovPaymaster can sponsor UserOps (`neox-core.md` §7). Not run in this knowledge base. |
| Custody, recovery, policies | embedded-wallet services | not covered here |

Security rules: `knowledge/security-review.md` §6.5; `scripts/review.py` rule `SESSION-WALLET-UNCHECKED`.

---

## 2. x402 on Neo X with Launa

**Launa** (formerly Ax402, by AxLabs) is a hosted x402 gateway: a seller wraps an upstream API, buyers pay the gateway URL with any x402 client, and the gateway verifies and settles through a facilitator before it forwards the request. Protocol: x402 v2 (x402-foundation/x402). Sources: github.com/AxLabs/launa-sdks (`b50f5cc`, 2026-12-01), npm `@launaio/*` **0.0.7** (published 2026-10-13), the public endpoints below (read 2026-12-08).

### 2.1 What Launa offers on Neo X (from `GET https://api.launa.io/config/platform`, public, 2026-12-08)
| Network | CAIP-2 | Enabled | Tokens Launa lists | Batch settlement |
|---|---|---|---|---|
| Neo X MainNet | `eip155:47763` | yes | **xGAS** `0x9a50C8804dC885F118835cD96d3Ea4D4A5131A01` (EIP-3009, domain `"Extended GAS"`/`"1"`), **USDC** `0x028447684F3fFb6d27042D6c3Da7B088332c6576` (EIP-3009, `"USD Coin"`/`"2"`, 6 decimals), **WETH** "BridgedETH" `0xCFB6EE7f9E42f4A3406221FA5B5578b026EB08Cf` (Permit2; on-chain symbol `ETH`) | yes |
| Neo X T4 | `eip155:12227332` | yes | **none** | no |

Checked on chain the same day: the xGAS address and domain match `neox-core.md` §8 (`eip712Domain()` on MainNet = `"Extended GAS"`, `"1"`, 47763). Neo X USDC answers `name()` `"USD Coin"`, `version()` `"2"` and `authorizationState(…)` (EIP-3009) but has no `eip712Domain()`, so clients need the `extra` name/version from the offer.

Other platform facts: gateway hosts are `https://{slug}.launa.dev/…` (custom domains supported); **Sandbox** is a Base-mainnet fork (`eip155:845320402`, USDC only), so Neo X can't be tried in Launa's sandbox; the public sandbox demo `https://sandbox-demo.dev.launa.dev/get` answers 402 for 0.001 fork USDC.

**Testnet facilitator:** `https://testnet.facilitator.launa.dev` (published in the platform config). `GET /supported` lists `exact` on `eip155:12227332` (x402 v2) with signer `0xf76B635055973b73348163f893606f138acb5A9f`; `/verify` and `/settle` take requests **without an API key**. It settled the probe's T4 xGAS payments and paid the gas (≈ 65,900 gas, 0.0026 GAS per settlement). No MainNet facilitator URL is published; on MainNet the gateway settles.

**Fees** (`GET https://api.launa.io/config/billing`, public, 2026-12-08): 1,000 free settlements a month; packages $49 / 10k, $349 / 100k, $2,499 / 1M settlements; pay-as-you-go 0.65 % (first $10k GMV) down to 0.15 %, with a per-settlement minimum and a $29 platform minimum. Buyers pay only the price; the facilitator pays the gas.

### 2.2 Packages
| Package | Version | Use | Notes |
|---|---|---|---|
| `@launaio/sdk` | 0.0.7 | control-plane client (`LaunaClient`, seller API) | `@launaio/sdk/buyer`: `BuyerClient`, `payAndFetch`, `createPaymentFetch`, signers from a private key or a browser wallet. x402 packages are *optional* dependencies (`^2.12.0`; the repo's lockfile has 2.14.0, a fresh install gets 2.33.0) |
| `@launaio/cli` | 0.0.7 | `launa` command: seller automation; `launa inspect url`, `launa pay url` | buyer key only from `LAUNA_EVM_PRIVATE_KEY` |
| `@launaio/mcp-server` | 0.0.7 (reports `0.0.5`) | stdio MCP server, 44 tools | buyer tools `launa_inspect_url` (no key) and `launa_pay_url` (inputs: `url`, `method`; no amount limit). `launa_platform_config` asks for `LAUNA_API_KEY` although the HTTP endpoint is public |
| `@launaio/react-paywall` | 0.0.7 | in-browser paywall for humans | knows both Neo X CAIP-2 ids; not run |
| Go `github.com/AxLabs/launa-sdks/go`, Python `launa-sdk` | repo `b50f5cc` | same, EVM buyers | Python not on PyPI yet; not run |

### 2.3 Paying from an agent (run on T4)
`recipes/neox-x402-launa.md` has the steps. What `scripts/verify_launa_t4.sh` showed (2026-12-08; `@launaio/sdk` 0.0.7, `@x402/*` 2.33.0 and 2.14.0, viem 2.58.8, Node 24.22.3):
- **Launa's buyer helpers can't pay xGAS safely** (G169). They create a bare `x402Client` with no way to pass spend controls. With `@x402` 2.33.0 (what `npm install` resolves) they refuse xGAS before signing (G125's error). With the lockfile's 2.14.0 they pay **any asset and any amount** the 402 asks: a route priced at 10× was paid without a question. `launa pay url` and the MCP `launa_pay_url` use the same client.
- **What works:** `@x402/fetch` directly, with `spendControls.allowedAssets` for T4 xGAS, an atomic `maxAmountPerPayment`, and a policy that pins network, asset and `payTo` (G125). The buyer signs one EIP-712 message (EIP-3009 `transferWithAuthorization`) and **spends no native GAS**; the paid request took 10–12 s because the facilitator settles before the response; the receipt carries xGAS `Transfer` buyer → payee and `AuthorizationUsed`.
- **Replaying** a used `PAYMENT-SIGNATURE` gets 402. An offer above the cap is refused **before signing**.
- **After signing, an unreachable facilitator or RPC means "unknown", not "failed"** (from the EIP-3009 rules, not run): the signed authorization stays valid until its `validBefore`, and a retry through the x402 client signs a **new** nonce, so both can settle and the agent pays twice. Before paying again, read xGAS `authorizationState(<buyer>, <nonce of the first authorization>)` (true = it was used), or wait until its `validBefore` has passed. Same rule as N3's G181.
- **Keys:** Launa's buyer examples take a raw `LAUNA_EVM_PRIVATE_KEY`. A wallet file or keystore works through any object with `address` + `signTypedData`; the probes use `cast wallet sign --data` on a Foundry keystore (`scripts/probes/launa/keystore-signer.mjs`), so the script never sees the key.

### 2.4 Selling through Launa (read, not run)
Sign up and verify the email (dashboard or `POST /auth/signup`), create an API key (`launa_live_…`, preset `apiManager`; `launa_sandbox_…` keys select the Base-fork sandbox), then `POST /apis` (name, slug, upstream URL, `pay_to_mode`, `pay_to_address(es)`) and `POST /apis/{id}/endpoints` (`method`, `path_pattern`, `accepts[]`, optional `ttl`). Buyers find the offer at `https://{host}/.well-known/x402.json` and `/openapi.json`. Because the platform lists no T4 token, whether a gateway endpoint accepts a custom asset (T4 xGAS `0x3eE9…7958`) is unconfirmed. On MainNet the listed xGAS/USDC work as presets.

### 2.5 Simple Agent Wallet (`saw`)
github.com/AxLabs/simple-agent-wallet **v0.3.1** (`829ff1b`, 2026-09-11), Go CLI and an agent skill: EVM `exact` (EIP-3009 and Permit2) and `batch-settlement`, Solana, Hedera. `saw inspect <url>`, `saw pay <url> --confirm` (checks the token balance first), `saw approve-permit2`. Keys only through stdin or prompts, stored in `~/.config/saw/wallet.json` (0600). Its code has no Neo X entries (generic `eip155:*`); the website lists Neo X. Not run here.

### 2.6 Which facilitator
| | Self-hosted facilitator | Launa testnet facilitator | Launa gateway |
|---|---|---|---|
| Account | none | none | Launa account + API key |
| Who pays settlement gas | your facilitator key | Launa | Launa |
| Networks | whatever you configure | T4 (and other testnets) | Neo X MainNet + others |
| Assets on Neo X | any EIP-3009 token (T4 xGAS run, G125) or Permit2 | T4 xGAS run | MainNet xGAS, USDC, WETH |
| Fees | gas only | none seen | §2.1 |
| Control | you verify and settle (pin asset/network before spending gas) | trust Launa to settle what it verifies | Launa also proxies the upstream API |
| Code | `x402Facilitator` + `@x402/evm/exact/facilitator` `ExactEvmScheme` behind `/supported`, `/verify`, `/settle` (G125) | point `HTTPFacilitatorClient({ url })` at it (`scripts/probes/launa/seller.mjs`) | no seller code; wrap the API in the dashboard/API |

Security rules: `knowledge/security-review.md` §6.6; `scripts/review.py` rule `X402-NO-CAP`.

---

## 3. Registering agents: Agentory CLI

**Source:** github.com/AxLabs/agentory-cli, release 1.4.3 at `a59d7e3` (2026-12-15, the head on 2026-12-17), MIT. Use 1.4.3 or later: 1.4.2 and earlier lose a generated Neo X key (G170), sign any challenge text (G171), register the placeholder endpoint silently (G173) and generate an A2A server that misreads v0.3 messages (G174). Not on npm: `git clone`, `npm ci`, `npm run build` (TypeScript 5, ~275 packages; `npm ci` reports 30 audit findings in the CLI's own dependencies, which don't go into generated projects). AxLabs' runbook: `docs/neox-t4-demo.md` in the repo. Agentory is AxLabs' discovery and trust layer for agents; **Neo X T4 = Agentory staging** (`https://staging.agentory.xyz`), **Neo X MainNet = production** (`https://agentory.xyz`).

### 3.1 What it generates
`node dist/index.js` (wizard) or `node dist/index.js --config <file.json> --skip-install` (non-interactive: `projectDir`, `agentName`, `agentDescription`, `chain: "neox-t4" | "neox-mainnet"`, `features: ["a2a","mcp"]`, `metadataStorage: "managed" | "uri" | "inline" | "neofs"`, optional endpoints and OASF skills/domains). A Neo X project has `src/agent-config.ts` (chain, registry, services), a copied viem library under `src/neox/`, `.env.example` (plus `.agent-key` and `.env` when the CLI generated the key, §3.3), and the scripts `npm run preflight` (read-only: chain id, registry, balance, gas estimate, placeholder endpoints), `npm run register` (resumable; `.registration-state.json` stops a second mint) and `npm run verify` (writes a secret-free `registration-result.json`). Optional A2A server (`/.well-known/agent-card.json`, JSON-RPC at `/a2a`) and stdio MCP server. A generated project installs from npm only (viem, tsx, express, openai, dotenv).
- **Edit `src/agent-config.ts` before registering.** With A2A on, `services` holds `https://YOUR_PUBLIC_HOST/.well-known/agent-card.json` and `active` is `true`. Preflight warns and `register` refuses while the `YOUR_PUBLIC_HOST` text is there (G173), but any other endpoint, `localhost` included, is published as written. Put your real public endpoint there, or `services: []` and `active: false` for an agent nobody serves yet.
- **The generated A2A server** speaks A2A v0.3 over JSON-RPC (`message/send`, `tasks/get`, `tasks/cancel`; `message/stream` when streaming is on), reads both `kind` and the older `type` text parts, and its card declares `protocolVersion: "0.3.0"`, `preferredTransport: "JSONRPC"` and a url from `PUBLIC_URL` (G174). Its agent (`src/agent.ts`) calls OpenAI `gpt-4o-mini` only when `OPENAI_API_KEY` is set; without one it replies "LLM not configured … You said: …". It has no authentication or rate limit: with a key set, anyone who finds the public endpoint spends your OpenAI credit.

### 3.2 Neo X details
Registered on live T4 on 2026-12-09 (1.4.2) and 2026-12-17 (1.4.3, agent 7) following AxLabs' runbook (`recipes/neox-agentory-register.md`); the rest from source.
- Registries: T4 `0x8004A818BFB912233c491871b3d84c89A494BD9e` (`AgentIdentity` 2.0.0 by preflight), MainNet `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`: the canonical ERC-8004 IdentityRegistry addresses in `neox-core.md` §8. RPCs `neoxt4seed1.ngd.network`, `mainnet-1.rpc.banelabs.org`.
- Writes require `eth_chainId` to match the project's chain; MainNet writes also need `NEOX_MAINNET_WRITES=yes` in the environment for that run.
- Fees: tip = max(`eth_maxPriorityFeePerGas`, 20 gwei), cap = max(`eth_gasPrice`, base + tip): 20 / 40 gwei on T4, meets G7. Cost on T4: `register()` ~109k gas and `setAgentURI` ~126k gas, about 0.0095 GAS together.
- Registration: `register()` mints with the signing key as owner (and as `getAgentWallet`); the registration document (with the minted `agentId` and `registrations[]` = `eip155:<chain>:<registry>`) is uploaded, then `setAgentURI`. **Managed storage** posts it to `AGENTORY_API_BASE_URL` + `/api/registration-metadata` after signing Agentory's upload statement with the same key; the CLI signs it only when it names this signer, chain, registry, agent id and metadata hash and hasn't expired (G171). `AGENTORY_API_BASE_URL` has no default: `https://staging.agentory.xyz` for T4, `https://agentory.xyz` for MainNet. The returned URI is `neofs:<containerId>/<objectId>`; **for a T4 agent the object is on NeoFS MainNet**, readable at `https://rest.fs.neo.org/v1/objects/<containerId>/by_id/<objectId>` (not on the testnet gateway).
- `verify` checks `ownerOf`, `tokenURI`, `getAgentWallet`, the public metadata against the project's, and the registration reference. `register` run again on a finished project prints "Registration already complete … Refusing to mint another identity" and only re-verifies.
- **Your own registration file (`metadataStorage: "uri"`, G202):** the CLI checks the URI's syntax only (`https://`, `ipfs://`, `neofs:`; no `data:`) and sends `setAgentURI` right after minting, before a file naming the new id can exist. Agentory reads the file once per URI update and doesn't retry, so publish the file and send `setAgentURI` again yourself (`scripts/probes/agentory/set-agent-uri.mjs`, recipe §11). The CLI's document has fixed fields; extra ones (an N3 address) need this mode or a `data:` URI. A T4 agent's file on the NeoFS **TestNet** gateway wasn't read (observed, cause not confirmed). A `data:` URI is stored on chain (≈ 690 gas a byte) and public for good. `agentWallet` in the config only skips key generation: the signer (`PRIVATE_KEY_FILE`) becomes owner and `getAgentWallet`.
- **The owner key vs the agent's wallet:** the registering key owns the NFT (`ownerOf`) and can repoint the URI, so keep it off the server. An agent that plays or pays with its own key names that key with `setAgentWallet` (an EIP-712 signature from that wallet, sent by the owner within 5 minutes); `getAgentWallet` then returns it, and a transfer of the NFT clears it (G202, recipe §11 step 2b).
- **Agentory staging lists the agent within minutes** at `https://staging.agentory.xyz/agents/neox-t4/<agentId>`, including one with `active: false` and no services, and its search finds it by name. Registration on T4 is public.
- **x402 in Agentory projects is not available on Neo X** (its providers are PayAI and 4mica, USDC on other chains). For Neo X payments use §2 or G125's self-hosted facilitator.

### 3.3 Keys
`PRIVATE_KEY` or `PRIVATE_KEY_FILE` in the project's `.env`. With no wallet given (wizard or `--config`), the CLI generates a key, saves it to `.agent-key` (mode 600, gitignored), writes `.env` (mode 600) with `PRIVATE_KEY_FILE=.agent-key` and prints only the address and the file's path; it won't overwrite an existing `.agent-key` (G170). Back that file up before funding. With your own key, use a dedicated throwaway key in a file (`chmod 600`, gitignored) as `PRIVATE_KEY_FILE`, never the user's main wallet (G171); `scripts/probes/agentory/new-key-file.mjs` writes one and prints only its address. Fund it with a little more than preflight's estimate for two transactions (0.03 GAS is plenty on T4), and sweep the rest back afterwards with a legacy-type transaction (G192). The key owns the agent's NFT: keep the file if you'll want to update the agent (`setAgentURI`) later, **but not inside the project**: the project is also the A2A/MCP server you deploy, and `.gitignore` covers only git, so Docker, `rsync`/`scp`, PaaS and NeoFS uploads ship it. After registering, move it to an absolute `PRIVATE_KEY_FILE` path outside the project (the server doesn't read it) and keep a backup offline (G170, rule `AGENT-KEY-IN-DEPLOY`).

### 3.4 Compared with `templates/neox-erc8004-agent`
| | `templates/neox-erc8004-agent` | Agentory CLI |
|---|---|---|
| Registration file | `data:` URI on chain, or any URI | Agentory-managed NeoFS object (fixed fields), or your URI set after minting (G202) |
| Signing | keystore via `cast` (no raw key) or a local node | raw key from `.env` or a key file |
| Feedback, summaries, responses, revoke | yes (ReputationRegistry) | no |
| Discovery | read the chain yourself (`resolve.ts`) | Agentory staging / production index |
| Resumable registration, preflight | no | yes |
| Payments | x402 with xGAS (G125, §2) | not on Neo X |
| Run in this knowledge base | Anvil T4 fork + live T4 | live T4 + Agentory staging (2026-12-17), Anvil T4 fork for the refusals |
