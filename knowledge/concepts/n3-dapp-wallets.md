# Neo N3 dApps: Wallet Connection, Signing and Invocation

**Sources:** NEP-21 (`neo-project/proposals`, Accepted). npm packages inspected 2026-11-18: `@cityofzion/neon-dapi` 5.10.1, `@cityofzion/neon-js` 5.10.1, `@cityofzion/wallet-connect-sdk-core` 3.3.4, `@cityofzion/neon-dappkit` 1.0.0. `CityOfZion/wallet-connect-sdk` `USAGE_GUIDE.md`. NeoLine docs (tutorial.neoline.io).
**Checked:** 2026-11-18; WalletConnect §4 rewritten from a run 2026-12-07. **Browser-tested:** ✅ 2026-12-03, NeoLine 5.9.10 in Chrome on N3 TestNet T5 (`templates/n3-dapp-nep21-probe`, real wallet): discovery (NeoLine announces itself on page load, before any `Neo.DapiProvider.request`; `dapiVersion` "1.0", compatibility NEP-11/17/20/21), `getAccounts`, `getBlockCount`, `call` (GAS `symbol` → HALT, gasconsumed 32802, same as the RPC baseline), `getBalance`, `invoke` of a 0-GAS self-transfer with `abortOnFail` (HALT, gasconsumed 215926, in the next block ≈ 3 s) and `getApplicationLog`; legacy `NEOLineN3`/`NEOLine` globals present and `new NEOLineN3.Init()` works. Findings: **G101** (`hash` has no `0x`; events give the reverse order), **G102** (`getBalance` is raw integer units as a string). Not checked: OneGate, a cancelled request (G39 error shape), and what `accountchanged` passes (the probe logged `{"isTrusted": false}`, i.e. an Event object; the data is probably in `.detail`).
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/dapp-wallets.md`](../gotchas/dapp-wallets.md).
**Full worked example:** `templates/n3-dapp-nep17` + `recipes/n3-dapp-nep17.md` (token page using everything below; run end to end 2026-12-03 with a mock NEP-21 wallet; G105, G106).
For Neo X dApps use normal EVM tooling (viem/wagmi + `neoxMainnet`/`neoxT4`, see `neox-core.md`). NeoLine also exposes an Ethereum provider (`eth_requestAccounts` etc.) for Neo X.

---

## 1. Pick an integration path

| Path | Use when | Wallets |
|---|---|---|
| **NEP-21 dAPI** (browser-injected `IDapiProvider`) | Web dApp, desktop browser | **NeoLine** (NEP-21 since v5.8.1), **OneGate** v2 |
| **WalletConnect** (`@cityofzion/wallet-connect-sdk-*`) | Mobile/desktop wallets, cross-device | Neon Wallet, other WC-enabled N3 wallets |
| **NeoLine legacy API** (`NEOLineN3`) | Only for old NeoLine versions you must still support | NeoLine |
| **Headless / server** (`neon-dappkit` `NeonInvoker`, `neon-js`) | Backends, bots, scripts, tests with your own key | none (you hold the key) |

**Default for new web dApps: NEP-21 first, WalletConnect as the second option** (it's the only way in for phone wallets and desktop Neon; `templates/n3-dapp-nep17` offers both). `neon-dappkit` types are shared with the WalletConnect SDK, so invocation code can be reused across both.

---

## 2. NEP-21: the standard browser provider

### Get the provider
```ts
import type { DapiProvider } from "@cityofzion/neon-dapi";   // types only; dApps don't need the runtime

const providers: DapiProvider[] = [];
window.addEventListener("Neo.DapiProvider.ready", (e: any) => {
  providers.push(e.detail.provider);          // e.g. provider.name === "NeoLine"
});
// ask wallets that loaded before your listener to announce themselves
window.dispatchEvent(new CustomEvent("Neo.DapiProvider.request", { detail: { version: "1.0" } }));
```
- **Several wallets can respond.** Let the user choose. Check `provider.compatibility.includes("NEP-21")` and `provider.dapiVersion === "1.0"`.
- Check `provider.network` against `860833102` (MainNet) or `894710606` (TestNet) **before** sending anything. Listen for `networkchanged` and `accountchanged` with `provider.on(...)`.

### Methods (all return Promises)
| Read (no signature) | Write (wallet prompts user) |
|---|---|
| `getAccounts()`, `getBalance(asset, account)`, `call(invocation)` (test-invoke), `getBlock`, `getBlockCount`, `getTransaction`, `getApplicationLog`, `getStorage`, `getTokenInfo` | `send(asset, from, to, amount, data?)`, `invoke(invocations[], signers?, attributes?, options?)`, `makeTransaction(...)` (build, don't relay), `sign(context)`, `relay(context)`, `signMessage(message, account?, options?)`, `authenticate(challenge)` (NEP-20 login), `pickAddress(prompt?)` |

### Invoke example (GAS transfer, safe defaults)
```ts
const GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf";
const [acct] = await provider.getAccounts();
const txid = await provider.invoke(
  [{
    hash: GAS,
    operation: "transfer",
    args: [
      { type: "Hash160", value: acct.hash },
      { type: "Hash160", value: recipientHash },
      { type: "Integer", value: "100000000" },       // 1 GAS = 10^8 datoshi; pass big numbers as strings
      { type: "Any" },
    ],
    abortOnFail: true,                                // ← transaction FAULTs if transfer returns false (fixes G30)
  }],
  [{ account: acct.hash, scopes: "CalledByEntry" }],
  { validUntilBlock: height + 40 },   // height = getblockcount from your RPC node; about 2 min to sign (G216)
);
```
- Types: `UInt160` = `0x`-prefixed hex hash (but NeoLine's `getAccounts().hash` has no prefix and is accepted as-is, G101), `Address` = `N…` string, **`Integer` = number | string** (use strings above 2^53).
- **`abortOnFail: true`** appends an `ASSERT` after the call (verified in `neon-dapi` `getScriptBuilder`). Use it on every call whose boolean result matters (transfers, approvals), and **not** on `void` methods: there the `ASSERT` sees `Null` and the transaction FAULTs (G129).
- Scopes are **strings**: `"None"`, `"CalledByEntry"`, `"CustomContracts"`, `"CustomGroups"`, `"WitnessRules"`, `"Global"`, or comma combos like `"CalledByEntry, CustomContracts"`. Add `allowedContracts` / `allowedGroups` / `rules` as needed. **Never default to `"Global"`.**
- `options`: `suggestedSystemFee` (replaces the calculated fee), `extraSystemFee` (adds to it), `validUntilBlock` (a block height; NeoLine's default is the current one + 200, ≈ 11 min; set about 40 blocks, ≈ 2 min, more for multi-signature accounts and hardware wallets, because a page can't replace a waiting transaction; before allowing a second send, wait for the real `validuntilblock` from `getrawtransaction` and for nodes past it that don't know the transaction, G216). WalletConnect has no such option. There is no option for the network fee.
- `invoke` returns a **txid only**. Confirm by polling `getApplicationLog(txid)`: check VM state `HALT`, the stack, and the expected notifications.

### Errors (reject value `{ code, message, data? }`)
`10000 UNKNOWN` · `10001 UNSUPPORTED` · `10002 INVALID` · `10003 NOTFOUND` · `10004 FAILED` (`data` = InvocationResult: read `exception`) · `10005 TIMEOUT` · **`10006 CANCELED`** (user rejected, so don't show it as an error) · `10007 INSUFFICIENT_FUNDS` · `10008 RPC_ERROR`.

### NEP-20 login (`authenticate`)
NEP-21 `authenticate()` takes a NEP-20 challenge payload: the wallet signs a server-issued challenge, so you get "Sign-in with Neo". **Start from `templates/n3-login`** (page + server, no dependencies). Layout and wallet behaviour are from source (2026-12-07); the whole flow ran 2026-12-28 with a stand-in wallet signing through neon-js, not yet with a real one. Gotchas: G8 (where the text is), G123 (verification traps), G210 (attacks a correct signature check doesn't stop). WalletConnect has no `authenticate`, so Neon can't sign in this way.

**Where the specs are (G8):** not on proposals master; master's README lists both as Accepted and links to open PRs. NEP-20 *Authentication Scheme* = PR #134, branch `authentication-scheme`, `nep-20.mediawiki` (head `d23eade`, 2026-04-03). NEP-33 *Application Authentication URI Scheme* = PR #222, branch `dapp-auth-uri-scheme` (head `66bf71d`, 2026-04-04). Types: NEP-21 on master (`AuthenticationChallengePayload`, `AuthenticationResponsePayload`), same in `@cityofzion/neon-dapi` 5.10.1 `dist/types.d.ts`.

**Flow (plug-in mode, NEP-20 §Scene modes):** server issues a challenge and stores it → page calls `provider.authenticate(challenge)` → wallet checks the domain against the page, the user approves, the wallet returns the response → page sends the response to the server → **server verifies** (never trust the page's word). QR-code mode: the challenge must carry `callback` and the wallet POSTs the response there. NEP-33 (mobile/desktop apps): `neoauth://wallet/authenticate?payload=<urlencoded challenge JSON>&dapp=<id>`, the wallet answers `dapp://<id>/auth?result=<urlencoded response JSON>` or `?error=<urlencoded {code,message,data?}>` (JSON-RPC error object); `callback` in the challenge is ignored; the callback URI is **not** proof of anything, verify the result.

```jsonc
// challenge (server → wallet). nonce: uint64 as a decimal STRING. timestamp: unix seconds (server clock).
{ "action": "Authentication", "grant_type": "Signature", "allowed_algorithms": ["ECDSA-P256"],
  "domain": "app.example.com", "networks": [860833102], "nonce": "13458238842203010919",
  "timestamp": 1616131368, "callback": "https://…" /* optional, QR mode */ }
// response (wallet → server). timestamp: the WALLET's clock at signing. signature: base64 r||s.
{ "algorithm": "ECDSA-P256", "network": 860833102, "pubkey": "03…", "address": "N…",
  "nonce": "13458238842203010919", "timestamp": 1616131369, "signature": "…==" }
```
Network magics: MainNet 860833102, TestNet T5 894710606.

**What is signed** (NeoLine ≥ 5.9.7 `cross-runtime/neo3-sign-data.ts` and OneGate `Models/AuthenticationChallengePayload.cs` agree; matches the NEP-20 field table):
`uint64_le(nonce) ‖ uint32_le(response.timestamp) ‖ uint32_le(response.network) ‖ UInt160 (serialised order: the 20 bytes inside the address, reverse of the 0x form) ‖ VarString("Authentication") ‖ VarString(domain)`, then ECDSA secp256r1 over SHA-256 of those bytes (neon-core `wallet.sign` / Neo `Crypto.Sign`). VarString = VarInt byte length + UTF-8.

**Server checks:** `domain` from your configuration, never from the request, and the answer from the same browser that got the challenge (G210); challenge found by nonce (compare as decimal strings: OneGate sends a small nonce as a JSON number, G123), unexpired (NEP-20 recommends 5 min), unused (delete it now); `algorithm` allowed; `network` ∈ challenge `networks`; response `timestamp` near your clock; `pubkey` → `address` (`0c21<pubkey>4156e7b327` → RIPEMD160(SHA256) → base58check with version 0x35); signature over the bytes above with `action`/`domain` **from your stored challenge**. Python reference with NeoLine's test vector: `scripts/probes/nep20/nep20_verify.py` (`python3 -I …` runs its self-test; needs `cryptography`). In JS: neon-core `wallet.verify(signHex, sigHex, pubkey)` (hashes with SHA-256 itself) + `wallet.getAddressFromScriptHash(wallet.getScriptHashFromPublicKey(pubkey))`.

**Wallet behaviour (from source):** NeoLine refuses a `domain` that isn't exactly the page's hostname (no scheme, port, path, or parent domain; `app.x.com` page with `x.com` domain fails), challenges more than 5 min off its clock, nonces that aren't exact uint64 (a JS number above 2^53 → `INVALID`), and Ledger accounts (`UNSUPPORTED`); it signs the network you're on if the challenge lists it, else the first shared one. OneGate refuses a wrong domain only in its built-in browser; for a QR code or `neoauth://` link it just shows the domain and the callback, so a fake site can pass a real challenge on (G210). It signs only with the network it's on (must be in the list) and refuses challenges whose timestamp is more than 5 min off. NeoLine 5.8.x–5.9.6 used an older layout that doesn't verify (G123). NeoLine reports itself as supporting NEP-20 in `compatibility` (seen 2026-12-03, G101 run).

---

## 3. NeoLine legacy API (only if needed)
```js
window.addEventListener("NEOLine.N3.EVENT.READY", () => {
  const neolineN3 = new NEOLineN3.Init();            // N3 methods
});
window.addEventListener("NEOLine.NEO.EVENT.READY", () => {
  const neoline = new NEOLine.Init();                // common methods: getAccount, getNetworks, events
});
```
- `neolineN3.invoke({ scriptHash, operation, args, fee?, extraSystemFee?, overrideSystemFee?, broadcastOverride?, signers })`. **`fee` is in GAS as a decimal string** (e.g. `"0.0001"`). Signer `scopes` are **numbers**, the protocol `WitnessScope` values (`1` CalledByEntry, `16` CustomContracts, `128` Global). NeoLine's page only shows `16`; the others are inferred from the protocol. Arg types include `'Address'`. Returns `{ txid, nodeURL }` (or `signedTx` with `broadcastOverride: true`).
- Errors are objects with a string **`type`**: `NO_PROVIDER`, `CONNECTION_DENIED`, `RPC_ERROR`, `MALFORMED_INPUT`, `CANCELED`, `INSUFFICIENT_FUNDS`, `CHAIN_NOT_MATCH`, `SCRIPT_ERROR`, `FAIL`. These differ from NEP-21's numeric `code` (G39).
- Other methods: `invokeRead`, `invokeReadMulti`, `invokeMultiple`, `send`, `signMessage(V2)`, `signTransaction`, `switchWalletNetwork`, `switchWalletAccount`, `getBalance`, `getStorage`, `pickAddress`, `AddressToScriptHash`, `ScriptHashToAddress`.

---

## 4. WalletConnect (`@cityofzion/wallet-connect-sdk-core`)
The session lives in the page origin's storage. Serve the page from your own domain, not a shared NeoFS gateway origin: wallets keep approvals and sessions per origin, so every other site on that gateway would share them (G177, security review §8.5).
**Run 2026-12-07**: `templates/n3-dapp-nep17` has it next to NEP-21, tested over the real relay with a scripted wallet on CoZ's wallet SDK (the one Neon builds on): pairing from the on-screen QR code, network guard, cancel, a real transfer, over-balance FAULT, session restore after a reload, disconnect from either side, rejected session (`scripts/verify_dapp_nep17.sh` step 4b, `recipes/n3-dapp-nep17.md` §6). **Real Neon Wallet ✅ 2026-12-07** (phone, TestNet T5): paired by QR, self-send `Done`, tx `0xacdc7893…b861` (HALT, `CalledByEntry` + ASSERT).
```ts
import WcSdk from "@cityofzion/wallet-connect-sdk-core";   // 3.3.4; bundled with sign-client 2.26.1 (npm override)
const wcSdk = await WcSdk.init({
  projectId: "<WalletConnect/Reown project id>",            // from cloud.reown.com; keep it out of git (config file)
  relayUrl: "wss://relay.walletconnect.org",
  metadata: { name: "MyDapp", description: "…", url: location.origin, icons: [] },
});
await wcSdk.manageSession();                                  // restores a stored session; clears it on session_delete
if (!wcSdk.isConnected()) {
  // Not wcSdk.connect(): that opens neon.coz.io in a new tab and never gives you the URI (G135).
  const { uri, approval } = await wcSdk.createConnection("neo3:testnet", ["invokeFunction", "getNetworkVersion"]);
  showQr(uri);                                                // ends with &wccv=3 (CoZ's version tag)
  await approval();                                           // rejects with { code: 1 } if the user says no (G137)
}
const [ns, chain, address] = wcSdk.session.namespaces.neo3.accounts[0].split(":");   // "neo3:testnet:N…"
// Network guard (G136): `chain` may not be the one you asked for; also compare the node's magic.
const magic = (await wcSdk.getNetworkVersion()).protocol.network;   // auto-accepted by CoZ wallets
const txid = await wcSdk.invokeFunction({
  invocations: [{ scriptHash: GAS, operation: "transfer", abortOnFail: true,
    args: [{ type: "Hash160", value: fromHash }, { type: "Hash160", value: toHash },
           { type: "Integer", value: "100000000" }, { type: "Any", value: null }] }],
  signers: [{ account: fromHash.slice(2), scopes: "CalledByEntry" }],   // script hash, not an address (G40)
});
```
- Chains: **`neo3:mainnet`, `neo3:testnet`, `neo3:private`** (any other magic). Request **every method you'll use** at connect time; unlisted methods are refused. The template asks for only `invokeFunction` + `getNetworkVersion`.
- **The chain is a request, not a guarantee (G136).** sign-client ≥ 2.21 turns `requiredNamespaces` into optional ones and CoZ wallets approve with their own network and account. Check the session account's chain and `getNetworkVersion().protocol.network`; refuse to send on a mismatch.
- **Reads:** do them through your own RPC (`invokefunction`, `getapplicationlog`), not the wallet: every wallet call is a relay round trip and the wallet's node is its choice. `testInvoke` exists (auto-accepted) but the template doesn't need it.
- Signer `account` takes a **script hash, not an address** (a `0x` prefix is stripped). The scope string for rules is **`"Rules"`** here vs **`"WitnessRules"`** in NEP-21 (G40). Arguments: `Hash160` with `0x…` hashes works (run 2026-12-07); `Address` (`N…`) too per `neon-dappkit` `ARGUMENTS.md`.
- **Errors:** user rejection `{ code: 1, message: "rejected by the user" }` (CoZ wallets) or `5000` (other WalletConnect wallets); a FAULTing request (e.g. over-balance with `abortOnFail`) `{ code: -32000, message: "Execution state is FAULT. …" }`; nothing is sent then (G137).
- Fee options: `systemFeeOverride` | `extraSystemFee`, `networkFeeOverride` | `extraNetworkFee`, **all in datoshi (1 GAS = 100,000,000)**. ⚠️ The official usage guide's comments are wrong by 100× (G38). Leave them out and the wallet calculates the fees (the template does; privnet transfer: sysfee 0.0364–0.0604, netfee 0.0032 GAS, same as through NEP-21).
- **Sessions** live in the browser (sign-client's IndexedDB/localStorage); `manageSession()` restores one after a reload without a QR code. `disconnect()` ends it at both ends; when the wallet ends it, `wcSdk.emitter` emits `session` with `null`.
- Needs a **WalletConnect (Reown) project ID** (free, cloud.reown.com). Not secret but tied to one account: read it from a config file outside git (template: `web/walletconnect.local.json`, written by `npm run wc-config` from `~/.config/neo-dev-kb/walletconnect-project-id`). If the project lists allowed domains, add yours (and `localhost` for testing).
- **Packages (checked 2026-12-07):** core 3.3.4 (May 2025, still the latest) pins `@walletconnect/sign-client` 2.13.0 (deprecated: "Reliability and performance improvements"). An npm `overrides` entry to **2.26.1** (latest) works with CoZ's wallet SDK 4.4.2 (Neon's) in both directions; 2.13.0 works too. The SDK is a thin 350-line wrapper, so either is fine. In a no-build page, bundle it once with esbuild (`--platform=browser`; ~470 KB with a QR library) and `import()` it only when WalletConnect is chosen.
- Neon Wallet: the SDK's own `connect()` hands the URI to `https://neon.coz.io/connect?uri=…` (CoZ's web hand-off). On a computer + phone, show the QR code for the phone's Neon to scan; also show the URI as a copyable link for a wallet on the same device.

---

## 5. Headless and server-side (`neon-dappkit`)
```ts
import { NeonInvoker, NeonParser } from "@cityofzion/neon-dappkit";
import { wallet } from "@cityofzion/neon-js";

const invoker = await NeonInvoker.init({
  rpcAddress: NeonInvoker.TESTNET,                       // = https://testnet1.neo.coz.io:443, one node (see below)
  // account: omit for read-only. A server that signs (a game server, a relayer) loads its key from a file or
  // env var its operator controls; never in the repo, never in test code (SKILL.md, headless tests).
});
const r = await invoker.testInvoke({ invocations: [{ scriptHash: GAS, operation: "symbol", args: [] }] });
const symbol = NeonParser.parseRpcResponse(r.stack[0]);
// invoker.invokeFunction({ invocations, signers }) → txid (same shape as WalletConnect)
```
- Components: **NeonInvoker** (test-invoke and invoke), **NeonParser** (stack ↔ JS types, address ↔ hash), **NeonSigner** (sign/verify messages), **NeonEventListener** (wait for tx and notifications).
- `neon-dappkit` 1.0.0 depends on **`neon-js` 5.7.0** (current is 5.10.1). Check for duplicate neon-js copies if you use both.
- **Vite:** add `define: { global: "globalThis", process: { version: "globalThis" } }` (from the README).
- Server-side requests to COZ RPCs: see G15 (403 with some default user agents; browser and Node fetch untested).
- **One `rpcAddress` per invoker.** A public node can refuse connections for minutes (G181): keep a list, and on a connection error re-create the invoker with the next node for reads. After `invokeFunction` returned a txid, a failed read means the outcome is unknown: check the txid on another node, never send again before its ValidUntilBlock has passed.
- **Headless page tests don't use this with a key.** They sign through neo-go (`scripts/n3_multicall.py` + `neo-go wallet sign`) or with NeoGo's public test account (SKILL.md, *Headless page tests*).

---

## 6. Patterns every dApp needs
1. **Test-invoke before invoking.** `call` / `testInvoke` gives `state`, `exception`, `gasconsumed` and the return stack for free. Show the user the expected outcome. ⚠️ NEP-21 **`call(invocation)` takes no signers** (neon-dapi 5.10.1 types), so methods that check a witness (e.g. `transfer`) return `false` or FAULT in `call`. Test those with WalletConnect/NeonInvoker `testInvoke` (which accept signers) or rely on the wallet's own simulation. Or, with an RPC node in the page's config, `invokescript` with the user's hash as signer (CheckWitness passes in a test run), which is also the system fee to show before signing (G182). A test run shows what your own contract will do; an unknown contract can detect it and behave differently in the block (G214).
2. **Abort on false.** Set `abortOnFail: true` on transfers and any boolean-returning write.
3. **Narrow scopes.** `CalledByEntry` for direct calls; `CustomContracts` with an explicit list when your contract calls tokens on the user's behalf.
4. **Amounts as integers** in the token's smallest unit: GAS ×10^8, NEO ×1, others ×10^decimals. Use strings for big values.
5. **Confirm via application log**, not txid alone: VM state `HALT`, stack result, expected `Transfer`/custom notifications. Blocks are ~3 s, and N3 has single-block finality.
6. **Network guard.** Refuse to act if the wallet's network ≠ your contract's network.
7. **Handle CANCELED quietly** (code `10006` / type `CANCELED`). It's the user saying no.
8. **Hashes vs addresses.** NEP-21 `Hash160` args take `0x…` hashes. WalletConnect/legacy NeoLine also accept `Address` (`N…`) as an arg type. Convert with `neon-js` `wallet.getScriptHashFromAddress` / `wallet.getAddressFromScriptHash` and mind byte order (G12).
9. **Show the fee before the wallet opens.** System fee from that test run; network fee from `calculatenetworkfee` priced with a stand-in single-signature signer, because NEP-21 gives the page no verification script (G182; `templates/n3-dapp-nep17`).
10. **More than one RPC node.** Public TestNet nodes drop out for minutes; fail over on every read, mid-session too (G181).
11. **Your own origin.** Serve a page with a wallet connection from your own domain, not a shared NeoFS gateway origin: NeoLine keeps approvals per hostname and a WalletConnect session lives in the origin's storage, so every other site on that gateway would share them (G177, security review §8.5).
