# Gotchas: N3 dApps and wallets (NEP-21, NeoLine, WalletConnect)

Read this when the task involves a web page or app that talks to an N3 wallet. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G12](../gotchas.md#g12), [G30](../gotchas.md#g30), [G111](n3-nodes-rpc.md#g111) (transfer history from RPC nodes).

<a id="g8"></a>
### G8 · Standards
**Gotcha:** NEP-20 (wallet auth, "Sign in with Neo") and NEP-33 (`neoauth://`) are live in NeoLine/OneGate but **their text isn't in `neo-project/proposals` master**: master's README lists both as *Accepted* but links to **open pull requests**. Looking for `nep-20.mediawiki` / `nep-33.mediawiki` on master finds nothing, and some notes say the text is unpublished.

**Fix:** Read the PR branches. **NEP-20** = PR #134, branch `authentication-scheme` (`nep-20.mediawiki`, head `d23eade`, 2026-04-03, Erik Zhang). **NEP-33** = PR #222, branch `dapp-auth-uri-scheme` (`nep-33.mediawiki`, head `66bf71d`, 2026-04-04; `Requires: 20`). Ignore the branches `nep-33` / `nep-33-1` (Shargon, 2025-11, an unrelated earlier draft under the same number). The NEP-21 text on master defines `authenticate()` and the payload types. NEP-20's table lists the signed fields but not the hashing or encoding: use G123 and `concepts/n3-dapp-wallets.md` §2 *NEP-20 login*.

**Confirmed:** 2026-11-17 (not on master). **Located 2026-12-07**: `git ls-remote` of `neo-project/proposals` (`refs/pull/134/head` = `d23eade…`, `refs/pull/222/head` = `66bf71d…`, same as the branch heads), master `README.mediawiki` rows 20 and 33 link to those PRs with status Accepted.

<a id="g38"></a>
### G38 · WalletConnect
**Gotcha:** The official `wallet-connect-sdk` USAGE_GUIDE labels `extraSystemFee: 1000000` as "+1 GAS" and `networkFeeOverride: 3000000` as "3 GAS". Fees are in **datoshi** (1 GAS = 100,000,000), so those are **0.01 and 0.03 GAS**. The same example also uses `scopes: 'Global'`.

**Fix:** Treat SDK fee fields as datoshi. Use `CalledByEntry`/`CustomContracts`, not the guide's `Global`.

**Confirmed:** `CityOfZion/wallet-connect-sdk` USAGE_GUIDE + NEP-28, 2026-11-18

<a id="g39"></a>
### G39 · dApp
**Gotcha:** Error shapes differ by API: **NEP-21** rejects with numeric `code` (`10006` = CANCELED); **NeoLine legacy** uses string `type` (`'CANCELED'`, `'CHAIN_NOT_MATCH'`…). Code checking only one shape misreads the other.

**Fix:** Normalise errors in one adapter: `e.code === 10006 || e.type === 'CANCELED'` means the user declined.

**Confirmed:** NEP-21 spec + NeoLine docs, 2026-11-18

<a id="g40"></a>
### G40 · dApp
**Gotcha:** Witness-rules scope string is **`"WitnessRules"`** in NEP-21 but **`"Rules"`** in the WalletConnect SDK. NeoLine legacy uses **numeric** scopes. WalletConnect `signers[].account` accepts a **script hash only** (not an `N…` address).

**Fix:** Map scopes per API in your adapter. Convert addresses with `wallet.getScriptHashFromAddress`.

**Confirmed:** NEP-21, WC USAGE_GUIDE, NeoLine docs, 2026-11-18

<a id="g41"></a>
### G41 · dApp
**Gotcha:** A `transfer` returning `false` HALTs successfully (G30), and wallets report it as sent.

**Fix:** Set **`abortOnFail: true`** on the invocation (NEP-21, WalletConnect, NeonInvoker). It appends `ASSERT`, so the tx FAULTs instead. **Only on methods that return a boolean** (`transfer`, `vote`, …): on a `void` method the `ASSERT` sees `Null` and the tx always FAULTs (G129).

**Confirmed:** `neon-dapi` 5.10.1 `getScriptBuilder` source, 2026-11-18

<a id="g101"></a>
### G101 · dApp / NeoLine
**Gotcha:** **NeoLine's NEP-21 `getAccounts()` returns `hash` in display order but without the `0x` prefix**, while events and application logs give the same account as a base64 ByteString in **stored** order. Example (one account): `getAccounts` → `ec0e45239745aaadc52093bce91956343454e0c8`; the GAS `Transfer` event's from/to → `yOBUNDRWGem8kyDFrapFlyNFDuw=` = `c8e05434…0eec` (the reverse). NeoLine accepted the unprefixed `hash` unchanged as a `Hash160` arg, as the signer `account` and in `getBalance`. The KB's type note (`UInt160` = `0x`-prefixed) doesn't hold for this field.

**Fix:** Normalise once in your wallet adapter: lowercase, add `0x` if missing. To match events to an account, decode the base64 and reverse it (or convert both to `N…` addresses with neon-js) before comparing; never compare raw strings. G12 for byte order.

**Confirmed:** 2026-12-03 in Chrome, NeoLine 5.9.10 on N3 TestNet T5, `templates/n3-dapp-nep21-probe` steps 2–4 (address decoded with base58check to check the order); tx (tx omitted)

<a id="g102"></a>
### G102 · dApp / NeoLine
**Gotcha:** **NeoLine's NEP-21 `getBalance(asset, account)` returns a string of raw integer units**, not a decimal amount: 100 GAS came back as `"10000000000"` (8 decimals). Showing it as-is is off by 10^8 for GAS.

**Fix:** Divide by `10^decimals` (GAS 8, NEO 0; for other tokens read `decimals` first) using BigInt or a decimal library, never `Number` for large balances.

**Confirmed:** 2026-12-03, NeoLine 5.9.10, N3 TestNet T5, `templates/n3-dapp-nep21-probe` step 3

<a id="g106"></a>
### G106 · dApp / NeoGo RPC
**Gotcha:** **A browser page can't call your own NeoGo node's RPC by default**: NeoGo's `EnableCORSWorkaround` is `false` in every shipped config, so the preflight fails (`Access to fetch at 'http://127.0.0.1:30333/' from origin 'http://127.0.0.1:…' has been blocked by CORS policy: Response to preflight request doesn't pass access control check`) and `fetch` throws `Failed to fetch`. Wallet calls are unaffected (the extension does them), so only the page's own RPC reads break, e.g. `getnep17transfers` history. Public RPCs are fine: COZ `testnet1/2`, `mainnet1` and `seed1t5.neo.org:20332` return `Access-Control-Allow-Origin: *` to the preflight.

**Fix:** On a local NeoGo node set `ApplicationConfiguration.RPC.EnableCORSWorkaround: true`. Neo-Express's RPC already answers cross-origin requests: 3.11.3 sends `Access-Control-Allow-Origin: *` on POST and answers the preflight with 204 (`curl` with an `Origin` header, 2026-12-09); on 3.10.1 a page on another 127.0.0.1 port read it with no proxy and no console errors (2026-12-07). For anything public, put your own proxy in front or use public endpoints: several, with failover on every call (G181 lists the HTTPS + CORS ones).

**Confirmed:** **Run** 2026-12-03: `scripts/verify_dapp_nep17.sh` with `CORS=false` (history check fails with that console error) vs default `true` (passes); public preflights with `curl -X OPTIONS`

<a id="g123"></a>
### G123 · dApp / NEP-20 login
**Gotcha:** **A server-side NEP-20 check that follows the spec's table loosely rejects real wallet signatures** (or, worse, accepts the wrong thing). The NEP-20 text names the signed fields but not how they're encoded, so the usual mistakes are: signing/hashing JSON instead of bytes; putting the script hash in `0x…` display order; leaving out `action` and `domain` (they aren't in the response, but they *are* signed); reading the nonce as a JS number (it's a uint64, the spec's example `13458238842203010919` is above 2^53); comparing the nonce by type (**OneGate writes it as a JSON number when ≤ 2^53−1 and as a string above**, NeoLine always as a string). Also: **NeoLine 5.8.x–5.9.6 (2026-04-02 → 2026-08-27) signed a different layout** (`network ‖ nonce ‖ timestamp ‖ display-order hash`, no action/domain, network always `networks[0]`), so signatures from those versions never verify against the current layout. Symptom in every case: `bad signature` for a user who clicked Approve.

**Fix:** Verify exactly this (NeoLine ≥ 5.9.7 and OneGate agree byte for byte): `uint64_le(nonce) ‖ uint32_le(response.timestamp) ‖ uint32_le(response.network) ‖ UInt160 in serialised order (the 20 bytes inside the address, = reverse of the `0x` form) ‖ VarString(action) ‖ VarString(domain)`, ECDSA secp256r1 over **SHA-256** of those bytes; `signature` = base64 of r‖s (64 bytes; convert to DER for most libraries). Take `action`/`domain`/`networks` from the challenge **you stored**, look it up by nonce (compare as decimal strings), make it single use, 5-minute expiry; check `response.network` is in the challenge's list, `pubkey` → `address` (single-sig verification script `0c21<pubkey>4156e7b327` → RIPEMD160(SHA256)), and the response timestamp is near your clock. Put the **bare hostname** in `domain` (`app.example.com`: NeoLine refuses a URL, a port, or a parent domain of the page's host). Reference code with a self-test: `scripts/probes/nep20/nep20_verify.py`. In browsers, `neon-core`'s `wallet.verify(hex, sigHex, pubkey)` does the SHA-256 + P-256 step (NeoLine's own test uses it). Security review §5.6 lists what to check. **A correct signature check isn't a safe login yet:** where the domain comes from and who may answer a challenge matter as much (G210). Page + server in JavaScript without dependencies: `templates/n3-login`; C#: `templates/godot-neo-game/shared/Nep20.cs`.

**Confirmed:** **Run 2026-12-28** in a page with a stand-in wallet that applies NeoLine's checks and signs with neon-js 5.10.1: `templates/n3-login` accepts it, and refuses the old layout, another domain and a rounded nonce (`scripts/verify_login.sh`). **From source, 2026-12-07**, **not run against a live wallet**: NEP-20 PR #134 `d23eade` (field table); NeoLine `NeoNextClub/neoline` v5.9.10 `cross-runtime/neo3-sign-data.ts` (layout, introduced in `cc83b11` 2026-08-27, first tag v5.9.7 2026-08-28; the old layout in `cc83b11^` `neo3-authenticate.component.ts`) and its test vector in `src/app/popup/_lib/neo3-sign-data.spec.ts`; OneGate `neoorder/OneGateApp` `a03c17e` (2026-11-08) `Models/AuthenticationChallengePayload.cs` (`BinaryWriter`: `ulong`, `uint`, `uint`, `UInt160`, `WriteVarString` ×2, then Neo `Crypto.Sign`) and `Services/RPC/Converters/UlongConverter.cs` (number vs string). **Reproduced offline:** `python3 -I scripts/probes/nep20/nep20_verify.py` rebuilds NeoLine's vector independently (sign bytes, SHA-256 `3927aa5a…9ec7`, pubkey → `NVHt5YtAnadMwntAVAJLUy36M2nLYKHUeK`, signature verifies; changed domain/timestamp/network/address refused) with Python 3, `cryptography` 50.0.1. Still to do: a real NeoLine `authenticate()` on a page, checked by this script.

<a id="g129"></a>
### G129 · dApp / NEP-21 `abortOnFail`
**Gotcha:** **`abortOnFail: true` on a method that returns nothing (`void`) makes the transaction FAULT** with `ASSERT is executed with false result`. The wallet appends `ASSERT` after the call, and a `void` method leaves `Null` on the stack, which `ASSERT` treats as false. G30's advice to set `abortOnFail` on transfers is right, but setting it on every call breaks admin and setup methods.

**Fix:** set `abortOnFail: true` only on calls that return a boolean that means success (`transfer`, approvals). For `void` methods leave it off and check the VM state / application log instead, or have the method return `true`.

**Confirmed:** 2026-12-07: NEP-21 stand-in wallet (neon-dappkit script builder, the same `ASSERT` NeoLine appends) on Neo-Express 3.10.1; `addTeamMember` (void) with `abortOnFail` → FAULT "ASSERT is executed with false result", without it → HALT.

<a id="g135"></a>
### G135 · WalletConnect (N3 SDK)
**Gotcha:** **`wcSdk.connect(network, methods)` from `@cityofzion/wallet-connect-sdk-core` never shows a QR code or returns the pairing URI.** It calls `window.open("https://neon.coz.io/connect?uri=…")` in a new tab and waits. A page built from the KB's old §4 example (`if (!wcSdk.isConnected()) await wcSdk.connect(…)`) opens a Neon web page (or a blocked pop-up) instead of letting a phone scan anything.

**Fix:** Call **`createConnection(network, methods)`**: it returns `{ uri, approval }`. Draw `uri` as a QR code (and offer it as a copyable link), then `await approval()`. The URI ends with CoZ's `&wccv=3`, which CoZ wallets check. `templates/n3-dapp-nep17/web/walletconnect.js` does this.

**Confirmed:** `@cityofzion/wallet-connect-sdk-core` 3.3.4 `dist/index.js` (`connect` → `window.open`, `createConnection` → `{ uri, approval }`), 2026-12-07; the template's e2e (`scripts/verify_dapp_nep17.sh` step 4b) pairs a scripted wallet from the URI the page shows and decodes the on-screen QR code back to the same URI, over the real relay.

<a id="g136"></a>
### G136 · WalletConnect (N3 SDK)
**Gotcha:** **With `@walletconnect/sign-client` ≥ 2.21 the chain the dApp asks for is only a suggestion, so a wallet can connect on another network.** The CoZ dApp SDK still sends `requiredNamespaces: { neo3: { chains: ["neo3:testnet"], … } }`; current sign-client logs "requiredNamespaces are deprecated and are automatically assigned to optionalNamespaces" and sends `requiredNamespaces: {}`. CoZ's wallet SDK (`wallet-connect-sdk-wallet-core`, what Neon builds on) approves with whatever chain and account the wallet picks, and never reads the request. A page that trusts `connect()`'s chain then sends TestNet-only calls to a MainNet wallet (or the other way round). With sign-client 2.13.0 (the version the SDK pins) the chain is still `required`, but the wallet SDK ignores it there too.

**Fix:** After connecting, compare the session's account chain (`session.namespaces.neo3.accounts[0]` = `neo3:<chain>:<N-address>`) with the one you asked for, and ask `getNetworkVersion` (auto-accepted by CoZ wallets, no prompt) for the wallet node's network magic. Refuse to send on a mismatch and offer Disconnect. Ask for `getNetworkVersion` in the `methods` list. Security review §5.4 (rule `WC-NO-NETWORK-CHECK`).

**Confirmed:** 2026-12-07, over the real relay (`wss://relay.walletconnect.org`): CoZ dApp SDK 3.3.4 with sign-client **2.26.1** (npm override) and with the pinned **2.13.0**, against `wallet-connect-sdk-wallet-core` 4.4.2 (web3wallet 1.12.3, core 2.13.3) in Node: 2.26.1 sent `required {}` / `optional { neo3: … }`, 2.13.0 sent them as required; both paired, both got the wallet's chosen chain. The template e2e has the wallet approve `neo3:testnet` for a `neo3:private` page, and report another magic for the right chain; the page refuses both. A real **Neon Wallet** (on a phone, 2026-12-07) accepted the optional-only proposal from sign-client 2.26.1 and signed (TestNet tx `0xacdc7893…b861`).

<a id="g137"></a>
### G137 · WalletConnect (N3 SDK)
**Gotcha:** **A user who taps Reject in a CoZ WalletConnect wallet comes back as `{ code: 1, message: "rejected by the user" }`**, not NEP-21's `10006`/`CANCELED` (G39) and not WalletConnect's standard `5000` (`USER_REJECTED`). A cancel check written for NEP-21 shows it as an error. A request that fails in the wallet (for example its test run FAULTs under `abortOnFail`) comes back as `{ code: -32000, message: "Execution state is FAULT. Exception: …" }`. A rejected **session** (the connection itself) gives `code: 1, "Rejected by the user"` too. sign-client also logs every error answer to the browser console as a pino object (`{time, level: 50, msg}`).

**Fix:** Treat `code 1`, `code 5000` and NEP-21's `10006`/`CANCELED` as "cancelled" in one helper (`isCancel` / `isWcCancel` in `templates/n3-dapp-nep17/web/nep17.js`); show `-32000` messages as errors. Don't count sign-client's console lines as page errors in tests.

**Confirmed:** 2026-12-07, `wallet-connect-sdk-wallet-core` 4.4.2 `rejectRequest`/`rejectProposal` (`ResponseErrorCode.REJECT = 1`) and its `approveRequest` error path (`formatJsonRpcError`), seen at the dApp over the real relay with sign-client 2.26.1 and 2.13.0 (spike + `scripts/verify_dapp_nep17.sh` step 4b: cancel, over-balance FAULT, rejected session).

<a id="g145"></a>
### G145 · NNS (names in dApps)
**Gotcha:** **NNS has no address record, and `resolve` FAULTs for a name nobody registered.** The N3 NameService (`0x50ac1c37690cc2cfc594472833cf57505d5f46de`, same hash on MainNet and TestNet) stores only A, CNAME, TXT and AAAA records. Wallets and dApps put the N3 address in a **TXT** record (type 16), so `resolve(name, 16)` can return any text, or `null` for a registered name without one (`neo.neo`). For a top-level name that was never registered the test run **FAULTs** instead of returning null (a missing sub-name of a registered name, `alice.neodevkb.neo`, HALTs with null: records live under the registered name, G146; both node types): NeoGo says `invalid conversion: Null/ByteString`, C# says ``The argument `data` can't be null.``. An expired name FAULTs `The name has expired.` (in `resolve`, `properties` and `ownerOf`; `tokensOf` still lists it), and upper-case input FAULTs `The format of the name is incorrect.` (only `a-z0-9` and inner `-` are accepted).

**Fix:** Lower-case the input and strip a trailing dot. Call `resolve(name, 16)` read-only and treat FAULT as "not registered / expired / invalid" (match `expired`/`format` in the exception, else "not registered"). Treat `null` as "no address record". **Check the TXT is a valid N3 address** (version byte + checksum) before you use it. Show the resolved address next to the name before the user signs, and resolve again at send time because records can change: **if the address differs from the one shown, show the new one and don't send**. `resolve` follows a CNAME up to 2 hops (`www.x.neo` → `x.neo`). `templates/n3-dapp-nep17/web/nep17.js` `nnsName`/`nnsAddressFrom` does all of this. **When reading several names at once** (an account's names, a list of recipients), make each `resolve`/`properties` its own read-only call and catch its FAULT: one expired name otherwise rejects a whole `Promise.all`, or FAULTs a single script that resolves them all. `templates/n3-rpc-iterator-client/nns_names.py` lists an account's names this way (`recipes/n3-nns.md` §5).

**Confirmed:** **Run-confirmed** 2026-12-07 on N3 TestNet: registered `neodevkb.neo` (tx `0xfbd148d0…5289`), TXT = `<agent N3 address>` (`0xa192f8ae…0520`), CNAME `www.neodevkb.neo` → `neodevkb.neo` (`0xda8bfc58…c951`). Read through COZ (NeoGo 0.124.0) and seed1t5 (Neo 3.11.3): both names → the address; `neo.neo` → null; `nosuchname-kb.neo` → FAULT (messages above); `NeoDevKB.neo` → FAULT format. Page check: `templates/n3-dapp-nep17/test/nns-live.mjs` against both nodes. Source: `neo-project/non-native-contracts` `src/NameService/NameService.cs` (`Resolve`, `SplitAndCheck`, `CheckFragment`; `NameState.EnsureNotExpired`), last change `8d72b92` (2022-09-28); the deployed NEF says `Neo.Compiler.CSharp 3.4.0`, update counter 0 on both networks. **Expired names, 2026-12-16** (read-only, `testnet2.neo.coz.io`): `neolinedev.neo` and `a222223.neo` FAULT `The name has expired.` in `properties` and `ownerOf`; `tokensOf` of `neolinedev.neo`'s holder (owner read from the NNS token record, storage key `0x21` + RIPEMD-160 of the name) still lists it.

<a id="g146"></a>
### G146 · NNS records
**Gotcha:** **An NNS `A` record must be a public IPv4 address.** `setRecord(name, 1, "127.0.0.1")` FAULTs `The format of the A record is incorrect.`: `CheckIPv4` refuses 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, ≥ 224, and a last byte of 0 or 255. AAAA has similar checks, and TXT allows at most 255 characters. `neo-go contract invokefunction --force` **sends the transaction even though its test run FAULTed**, so you pay the fee for nothing (0.0004 GAS here).

**Fix:** Test-invoke `setRecord` first and send only on HALT (Tools that send a FAULTing transaction and charge for it: `neoxp contract run` (G172), `neoxp policy set` on Neo-Express 3.10.1 (G65), neo-mamba `facade.invoke` (G83), `neo-go contract invokefunction --force` (G112, G146)); don't put test or LAN addresses in A records (use a TXT record for anything else). Records live under the registered name: `setRecord("www.x.neo", …)` needs the owner/admin of `x.neo`, and there are no separately registered subdomains. Security review §0 step 5 (rule `SEND-FORCE-UNTESTED`).

**Confirmed:** TestNet 2026-12-07: tx `0x91b1c445…60a6` FAULT `The format of the A record is incorrect.` (sysfee 0.00031442 + netfee 0.00006831). Source: `NameService.cs` `CheckIPv4`, `SetRecord`.

<a id="g182"></a>
### G182 · N3 dApp / fees
**Gotcha:** **A NEP-21 page can't ask `calculatenetworkfee` for its own transaction before the wallet opens.** The RPC needs the transaction with the sender's verification script, and `getAccounts` gives only the hash and address. A made-up verification script under the user's hash doesn't help: NeoGo nodes check that the script hashes to the signer (G80: neow3j's dummy key fails that way). So "get fees from `calculatenetworkfee`, don't hand-roll" (G18) can't be followed as is, and pages either show no fee or guess. A flat guess is far off: 0.002 GAS was 20× too high for a game move. The exact network fee of a **standard single-signature** account is **FeePerByte × size + the cost of one CheckSig**, and that cost depends on the network's hardforks: **2,331 datoshi on MainNet and TestNet** (since Huyao, G69; it was 32,784 on MainNet before 2026-12-24, so a page with that number built in shows a fee about five times too high). Size = script + **158 bytes** for one `CalledByEntry` signer and no attributes (**160** once the script reaches 253 bytes).

**Fix:** Price the transaction with a **stand-in signer**: the same script and scope, signed by a standard account whose verification script is known. `PUSHDATA1 <secp256r1 generator point> SYSCALL CheckSig` (`DCEDaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZBVuezJw==`, account `0x7efe7ee0d3e349e085388c351955e5172605de66`) works: nobody can sign for it, and a key's value doesn't change the price. Unlike G80's dummy key, the stand-in is the signer too, so its script hashes to the signer and NeoGo nodes accept it. `calculatenetworkfee` on that unsigned tx returns the user's exact network fee on any network, before or after a hardfork. The system fee is `invokescript` of the wallet's exact script (the calls, plus ASSERT after each `abortOnFail` one) with the user's hash as signer; CheckWitness passes in a test run. Show both before the wallet opens, say "about", and say the wallet shows the exact amount (it may add a margin; a multi-signature or contract account pays more network fee). A test run that FAULTs means the transaction would FAULT and still cost its fees, so stop there. `templates/n3-dapp-nep17` does this (`walletScript`, `feeProbeTx`, `feeSummary` in `web/nep17.js`, `previewFee` in `web/app.js`; needs `config.rpc`). `scripts/n3_multicall.py` uses the same stand-in for scripts. Without an RPC, compute `FeePerByte × (script + 158) + CheckSig cost` from the live `Policy.getFeePerByte`, with the CheckSig cost of the network you're on. Security review §5.4 (rule `FEE-NO-STANDIN`, `FEE-HARDCODED`).

**Confirmed:** 2026-12-09.
- **Formula:** recent single-signer txs and `calculatenetworkfee` on stand-in transactions with 63- and 363-byte scripts, on NeoGo (`testnet1`, `mainnet1`) and C# nodes (`n3seed1` TestNet and MainNet). TestNet 20 × 221 + 2,331 = 6,751 and 20 × 523 + 2,331 = 12,791. MainNet that day 37,204 and 43,244 (+ 32,784, before its Huyao); on 2026-12-25 6,751 and 12,791 on `seed1.neo.org`, `mainnet1` and `rpc10`, the same as TestNet.
- **Real txs:** a project's TestNet transactions (e.g. 20 × 339 + 2,331 = 9,111) and a fresh two-call tx sent with `neo-go wallet sign` (`0x27b885895f7901dbe0d7572943f62140368a697720e073ae942b220dc9d4260c`: 20 × 351 + 2,331 = 9,351).
- **Template:** `scripts/verify_dapp_nep17.sh` (NeoGo privnet; the stand-in wallet signs with neon-dappkit and the real key). The preview's network fee (318,911 datoshi) and system fee (6,044,666) equalled the sent tx's, and an over-balance transfer showed "the test run fails" before the wallet opened.

<a id="g210"></a>
### G210 · Wallet login / security
**Gotcha:** **A wallet login can check the signature perfectly and still let an attacker in**, in ways that the byte layout in G123 doesn't cover. They apply to NEP-20 on N3 and to EIP-4361 (SIWE) on Neo X.
- **The signed `domain` taken from the request.** A server that fills in `domain` from the `Host` or `X-Forwarded-Host` header lets the caller choose it. A fake site asks the real server for a challenge with `Host: fake.example`, its visitor approves it (the wallet compares the domain with the page it's on, and they match), and the fake site hands the answer to the real server with the same header. The signature is valid, and the attacker is signed in as the visitor.
- **A challenge that any browser may answer.** Looking the challenge up by nonce proves only that the server issued it, not to whom. If the login sets a cookie, an attacker can ask for a challenge, sign it with their own wallet and make the victim's browser post it. The victim is now signed in to the attacker's account and may save private data there.
- **A wallet that doesn't compare the domain with the page.** The signed domain stops a fake site only if the wallet refuses a mismatch; the server can't see how an answer was made. NeoLine refuses. OneGate refuses in its built-in browser, but for a challenge from a QR code or a `neoauth://` link it only shows the domain, and sends the answer to the challenge's `callback`, which isn't signed. A fake site can show a real challenge with its own callback. MetaMask shows a red "Suspicious sign-in request" alert for a SIWE mismatch, which the user can confirm anyway. A script or agent that signs challenges with its own key checks nothing unless you write it.

**Fix:** (1) Take the domain from the server's own configuration, and refuse to start without `https://` outside localhost. (2) Tie the challenge to the browser that asked: put it in a short-lived `HttpOnly` cookie signed by the server (nothing to store for people who never finish), or in the pre-login session. **Still remember each used nonce until it expires, shared by all server processes:** clearing the cookie isn't enough, because somebody who recorded the cookie and the answer can send both again. A signing key that survives a restart needs a list that does too. (3) Refuse any POST whose `Origin` isn't your own site. (4) On success, issue a new random session token in a cookie with `HttpOnly`, `Secure`, `SameSite=Lax` and the `__Host-` prefix, so another subdomain can't plant one; delete it on the server at sign-out. (5) Limit sessions per address and drop the oldest when the store is full; if new ones are refused instead, one free key can lock everybody out. (6) Because of the third point, never let a login alone move value or change who controls an account: ask for a fresh wallet approval (a transaction). Tell users to approve a scanned sign-in only if the callback address is the site's too. Code that signs challenges compares `domain` with the host it really talks to. A game or app that gets its token in the response body and sends it back itself (`templates/godot-neo-game`) isn't open to the second attack, but the others apply. Working code with each attack as a test: `templates/n3-login`. Security review §5.6 (rule `LOGIN-DOMAIN-FROM-REQUEST`).

**Confirmed:** **Run** 2026-12-28 with `scripts/verify_login.sh` (Node 24, local server). Both attacks are refused by the template; the answer to a challenge with a domain taken from a forged `Host` passes the signature check; with the browser check or the `Origin` check taken out of the server, its attack test fails. One key filled 50,000 session slots in 18 s on a version that refused new sessions when full. **From source, not run:** NeoLine v5.9.10 (exact hostname of the page); OneGate `f912af4` (2026-12-27: `LaunchDAppPage.xaml.dAPI.cs` compares the domain, `ScanPage.xaml.cs` and `AuthenticatePage.xaml.cs` do not); MetaMask `useDomainMismatchAlerts.ts` (`Severity.Danger`, read 2026-12-28).
