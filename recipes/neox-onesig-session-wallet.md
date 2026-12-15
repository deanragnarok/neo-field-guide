# Recipe: a session wallet from one signature on Neo X (onesig)

**Status:** ✅ Tested 2026-12-09 (macOS arm64) with `bash scripts/verify_onesig_t4.sh` (Anvil, live T4 with `T4=1`, and the page in headless Chromium). Tools: Node 24.22.3, `@cityofzion/onesig` **v0.2.0** (GitHub tag, `8e1f323`), viem 2.58.10, @noble/curves 1.9.1, Foundry 1.10.1 (`anvil`, `cast`), esbuild 0.28.2, Playwright 1.65.2. Not yet tested with a real MetaMask click-through.
**Costs on T4:** the session wallet's payment plus three plain transfers (fund, pay, sweep back): about 0.003 GAS in gas. T4 transactions: fund `0x735c8fccd2df55955be4b2d78541caf6eb5dff8cbd80c48a9da97367adc7e7a5`, payment from the session wallet `0x5d00a8691c14d83b7d47a8ba32cc0f60e557e8aaf37726073bb8ba2b33031836`, sweep `0x629694a316cafe0e4dfadbf873cb3118493d3939fda27c94fb951389bbeda81c`.
**Live demo (TestNet):** <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/onesig/index.html> (the page from `scripts/probes/onesig/page`, on T4). This is the marked TestNet-demo exception to G177 (security review §8.5): use an account that holds no funds on any network, not your normal account switched to TestNet: another page on the shared NeoFS gateway can reuse your MetaMask connection, switch it to MainNet and ask for a real transfer (G177). Checked 2026-12-10 in headless Chromium with a stand-in wallet (`scripts/verify_neofs_demos.sh`).
**Background:** `knowledge/concepts/neox-agents.md` §1 (what onesig is, when to use it instead of session keys), `knowledge/security-review.md` §6.5, gotchas G167, G168, G175, G192.
**Page "Return what's left":** added and checked 2026-12-16 on Anvil (`page/test/e2e.mjs`: the session wallet ends at exactly 0); the legacy send it uses was checked on T4 the same day with `scripts/probes/neox-sweep/sweep-probe.mjs` (G192).

## 1. What you get, and the rules
The owner signs one human-readable message in their normal wallet; `keccak256(signature)` becomes the key of a new wallet. The same owner and app always get the same wallet back, so nothing has to be stored. The app then pays from that wallet with no more wallet popups.

Use it only for pocket change. Before you build:
- **The signature is the key.** Anyone who gets the owner to sign that exact message, on any site, gets the wallet.
- **Put the network in `app`** (`"MyGame T4"`): the message names no chain, so without it a T4 session wallet is also the owner's MainNet one (G167).
- **Deterministic wallets only.** MetaMask, Ledger, Rabby and other RFC-6979 EOAs work; smart-contract wallets (Safe, ERC-4337, ERC-1271) give a new signature each time and are refused by `assertDeterministic`.
- **Moving the account to another wallet app can change the session wallet** (v 0/1 vs 27/28, high-s: G167). Tell users the session wallet belongs to this wallet app.
- **Cap payments in your code**, because nothing asks the user any more.

## 2. Install
onesig is not on npm. Install the tag with scripts on (its `prepare` script builds `dist/`; G168):
```sh
npm i github:CityOfZion/onesig#v0.2.0 viem
ls node_modules/@cityofzion/onesig/dist/index.js     # must exist
```
npm 11 prints `install-scripts … not yet covered by allowScripts` for it and builds it anyway.

## 3. Derive in Node (any signer)
`scripts/probes/onesig/onesig-run.mjs` does this with a Foundry keystore owner; the key stays in the keystore and `cast` signs:
```js
import { buildMessage, deriveSessionWallet, assertDeterministic, deriveFromSignature } from "@cityofzion/onesig";
import { verifyMessage } from "viem";

const params = { app: "MyGame T4", owner };          // owner = the signer's address
const signMessage = async (message) => /* personal_sign by the owner, e.g. */
  execFileSync("cast", ["wallet", "sign", "--account", NAME, "--password-file", PW, message]).toString().trim();

const sw = await assertDeterministic({ ...params, signMessage });   // signs twice; throws NonDeterministicWalletError
// later, on any device:
const again = await deriveSessionWallet({ ...params, signMessage }); // signs once; same sw.address
// a signature someone handed you: check who signed it first (onesig doesn't)
if (!(await verifyMessage({ address: owner, message: buildMessage(params), signature }))) throw new Error("not the owner");
const w = deriveFromSignature(signature, params);
```
`sw.account` is a viem local account. Never print or log `sw.privateKey`.

## 4. Fund it and pay from it on Neo X
```sh
cast send --rpc-url https://neoxt4seed1.ngd.network --account <owner keystore> \
  --priority-gas-price 20gwei --value 0.02ether <session wallet address>
```
`--priority-gas-price 20gwei` is required: cast's default tip is 1 wei and Neo X refuses it (G7).
```js
const w = createWalletClient({ account: sw.account, chain: neoxT4, transport: http("https://neoxt4seed1.ngd.network") });
await w.sendTransaction({ to: payee, value: parseEther("0.005") });   // no popup
```
viem's default fees on T4 were tip 20 gwei, cap 44 gwei (meets G7); set them explicitly in production code as everywhere on Neo X.

To give the rest back, send it as a **legacy** transaction so the session wallet ends at 0 (G192). An EIP-1559 send of `balance − 21000 × maxFeePerGas` leaves `21000 × (cap − price paid)` behind (0.00042 GAS on T4), too little to ever send:
```js
const pub = createPublicClient({ chain: neoxT4, transport: http("https://neoxt4seed1.ngd.network") });
const bal = await pub.getBalance({ address: sw.address });
const base = (await pub.getBlock()).baseFeePerGas;            // Neo X: at least 20 gwei
const gasPrice = base + base / 8n + 20_000_000_000n;          // next block's highest base fee + tip (≥ 40 gwei, G7)
if (bal > 21000n * gasPrice)
  await w.sendTransaction({ to: owner, value: bal - 21000n * gasPrice, gas: 21000n, gasPrice, type: "legacy" });
```

As an x402 buyer the session wallet needs no GAS at all: it signs EIP-3009 authorizations for xGAS and the facilitator pays the gas (`recipes/neox-x402-launa.md`).

## 5. In a page
`scripts/probes/onesig/page/` (`index.html`, `app.js`) works with MetaMask or any EIP-1193 wallet:
```js
const params = { app: "MyGame T4", owner, provider: window.ethereum };
const cached = localStorage.getItem(key);                  // an ADDRESS, never the key
const w = cached ? await deriveSessionWallet(params)        // one popup
                 : await assertDeterministic(params);       // first time on this device: two popups
if (cached && w.address !== cached) throw new NonDeterministicWalletError(owner);
localStorage.setItem(key, w.address);
```
The key stays in memory until the tab closes. Payments go through `createWalletClient({ account: w.account, transport: http(RPC) })` with no popup, capped at 0.01 GAS, with tip ≥ 20 gwei and cap 2 × base + tip. Funding goes through the owner's wallet (`custom(window.ethereum)`) with the same fees. **Return what's left** sends the whole balance back to the owner from the session wallet (no popup) as a legacy transaction, as in §4, so it ends at exactly 0 (G192); with an empty wallet it says so and sends nothing.

onesig's React hook does the same flow but caches the **private key** in `localStorage` unless you pass `storage: null` (G175).

Build and serve it:
```sh
cd scripts/probes/onesig/page/test && npm install && npm run vendor   # bundles onesig + viem into ../vendor/
cd .. && python3 -m http.server 8003 --bind 127.0.0.1                  # then open http://localhost:8003/
```
It opens on T4; `?rpc=<url>&chainId=<id>&app=<name>` points it elsewhere.

## 6. Run it all
```sh
OWNER=<keystore> PAYEE=<keystore or 0x…> bash scripts/verify_onesig_t4.sh                     # Anvil + page, no spend
OWNER=<keystore> PAYEE=<keystore or 0x…> T4=1 FUND=0.02 PAY=0.005 bash scripts/verify_onesig_t4.sh   # plus live T4
```
Step 1 checks the SPEC with viem alone. Step 2 runs onesig: re-derivation, `assertDeterministic` passing for the keystore and refusing a random-nonce signer, the provider path, the G167 quirks, a payment on Anvil and with `T4=1` on T4 (funded, paid, re-derived, swept back to 0). Step 3 drives the page in headless Chromium on Anvil with a stand-in wallet: 2 signatures then 1, address-only cache, funding with tip 20 gwei, a payment with no wallet request, the cap, "Return what's left" (a legacy send, no wallet request, the session wallet ends at exactly 0, the owner gets balance − fee), cancel, a random-nonce wallet refused.

## 7. Problems seen
- `cast send` to fund the session wallet failed with `transaction gas price below minimum: … gasTipCap 1`: add `--priority-gas-price 20gwei` (G7).
- `npm install --ignore-scripts` leaves onesig without `dist/` (`ERR_MODULE_NOT_FOUND`): install with scripts on (G168).
