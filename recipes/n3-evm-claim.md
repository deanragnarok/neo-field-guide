# Recipe: claim an N3 token with a MetaMask signature

**Goal:** people on a list of Neo X (Ethereum-style) addresses claim a NEP-17 token on N3 by signing a text. They need no GAS if you run the relayer.
**Status:** ✅ Tested 2026-12-29 with `bash scripts/verify_evm_claim.sh` (NeoGo private chain with live fees, headless page). The same contract ran as a free test run on TestNet and MainNet, on a NeoGo and a C# node each. Not deployed on a public network, and not run with a real MetaMask or NeoLine.
**Tested on:** macOS arm64 · .NET SDK 11.0.100 · devpack and nccs 3.11.6 · NeoGo 0.125.0 · Node 24.22.3 · viem 2.58.8.
**Template:** `templates/n3-evm-claim/` (its README explains the design). **Read first:** G211 (signatures in contracts), G214 (test runs and relayers), G71 (addresses).

## 1. Build and test
```bash
cd templates/n3-evm-claim/contract
```
```bash
dotnet build -m:1 AllowClaim.sln
```
```bash
dotnet test --no-build AllowClaim.sln
```
Expected: 14 tests pass. Output in `AllowClaim/bin/sc/`.

## 2. Try it on the live network, free
Name any address that holds at least 1 GAS on that network. Nothing is signed for it or sent.
```bash
cd ../test && npm ci && npm run vendor
```
```bash
node dryrun-live.mjs <N… address> http://seed1t5.neo.org:20332
```
Expected: `✅ … claim HALT, paid 0.5 GAS, claim gas 0.00713472; second claim FAULT … already claimed`.

## 3. Deploy
Deploy data is `[owner, token, site]`. The site is the host name (and port, if any) people see in the address bar; it goes into the text they sign, and the page refuses to sign anywhere else. The token is its script hash as `getcontractstate` shows it, without `0x`. The contract reads the token's symbol and decimals once, here.
```bash
neo-go contract deploy -r <rpc> --wallet-config <wallet-config.yml> -a <owner> -i AllowClaim.nef -m AllowClaim.manifest.json --await '[' <owner> hash160:<token hash> string:claim.example.org ']'
```
A deploy costs at least 10 GAS on TestNet and MainNet.

## 4. Fill the list, then fund the contract
Addresses go in as `bytes:` without `0x`, in the order Ethereum writes them; the amount is in the token's smallest unit (10 tokens with 8 decimals = 1000000000).
```bash
neo-go contract invokefunction -r <rpc> --wallet-config <wallet-config.yml> -a <owner> --await <contract> allow '[' bytes:f39fd6e51aad88f6f4ce6ab8827279cfffb92266 ']' int:1000000000 -- <owner>:CalledByEntry
```
**To correct a wrong amount after you have funded the contract:** `withdraw` the tokens first, correct the list, then fund it again. Otherwise people can still claim the wrong amount before the correction is in a block. Addresses that have already claimed are skipped.

Get the contract's address from the chain, never by converting the hash by hand (G71):
```bash
python3 scripts/n3_contract.py address <rpc> 0x<contract>
```
```bash
neo-go wallet nep17 transfer -r <rpc> --wallet-config <wallet-config.yml> --from <owner> --to <that address> --token <token> --amount <total> --await
```
The contract refuses every token except the one it pays out. If it runs dry, claims fail and stay open until you top it up.

## 5. Page and relayer
Set `web/config.json` (`network`, `contract`, `rpc`). Without a relayer, serve `web/` as a static site and leave `"relayer": null`. With one, use a separate account with a little GAS:
```bash
RPC=<rpc> CONTRACT=0x<contract> RELAYER_ADDRESS=<N…> RELAYER_WALLET_CONFIG=<wallet-config.yml> PAGE_RPC=<https node>,<https node> node relayer/relayer.mjs
```
It serves the page on `http://127.0.0.1:8788` and takes the network and contract from its own settings. `PAGE_RPC` is what browsers read through: HTTPS nodes with CORS (G181). Without it the page gets the `rpc` list from `web/config.json`; your own `RPC` is never handed out.

## What can go wrong
| Symptom | Cause |
|---|---|
| `wrong signature` for every claim after you change the text | The contract and `web/claim.js` must build it byte for byte the same; the page says "expects a different text" first. It says the same when the page isn't on the site named at deploy |
| Every signature fails in your own C# contract | `"\x19Ethereum…"` in C# is one wrong character: write `"\x19" + "Ethereum…"` (G211) |
| `not on the list` for an address you added | Passed as `hash160:` or with reversed bytes (G12) |
| The relayer refuses with "costs more than the relayer pays" | The chain runs genesis fees (a new private chain), about 30 times live ones; set live policy values (G65) or raise `MAX_FEE_GAS` |
| `signature expired` right after signing | The deadline must be chain time in milliseconds (G159, G193) |

**Cost:** a claim costs its sender about 0.007 GAS (system 0.0071347 + network 0.00009951).
