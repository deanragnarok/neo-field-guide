# Neo X Core Concepts

**Sources:** `bane-labs/go-ethereum` `bane-main` @ f5d768e (2026-11-16): `config/genesis_{mainnet,testnet}.json`, `privnet/`, `params/config.go`. `bane-labs/docs` (= xdocs.ngd.network) @ 2026-09-09. Release notes v0.6.2. viem 2.58.0 package. Solidity release notes. Live RPC check 2026-11-17.
**Checked:** 2026-11-18. **Deploy-verified:** Foundry deploys on T4 (`recipes/neox-foundry-deploy.md`, `recipes/neox-foundry-erc721.md`), viem client (§11).
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/neox.md`](../gotchas/neox.md).

Neo X is an **EVM-compatible sidechain** built by Bane Labs (a go-ethereum fork) that uses Neo's **dBFT** consensus instead of PoS/PoW. **Native currency is GAS (18 decimals)**, bridged 1:1 from N3 GAS (8 decimals). For Ethereum developers it mostly "just works". This file covers what's different.

---

## 1. Networks

| | MainNet | TestNet T4 |
|---|---|---|
| Chain ID | **47763** | **12227332** |
| RPC | `https://mainnet-1.rpc.banelabs.org` (-2, -3) | `https://neoxt4seed1.ngd.network` (2, 3) |
| Anti-MEV RPC (envelopes) | `https://mainnet-5.rpc.banelabs.org` | `https://neoxt4seed5.ngd.network` |
| WSS | `wss://mainnet.wss1.banelabs.org` (2, 3) | `wss://neoxt4wss1.ngd.network` (2, 3) |
| Explorers | xexplorer.neo.org, neoxscan.ngd.network | xt4scan.ngd.network, neoxt4scan.ngd.network |
| Explorer API | **`https://xexplorer.neo.org/api/v2/…`** (Blockscout API v2, no key: `stats`, `stats/charts/transactions`, `token-transfers`, `internal-transactions`, `addresses/<a>`); `neoxscan.ngd.network/api/v2/*` is an HTML 404, no API. Checked 2026-12-07 | not checked |
| Tracing | **none on the public RPCs**: `debug_traceBlockByNumber` / `trace_block` → `-32601 … does not exist/is not available` (`mainnet-1`, 2026-12-07). For contracts created by contracts (CREATE/CREATE2 from factories) or internal value transfers, use the explorer API's `internal-transactions` | not checked |
| Bundler (ERC-4337) | `https://mainnet.bundler.banelabs.org` | `https://neoxt4bundler.banelabs.org` |
| Node (live) | **v0.7.0-stable** (`0e43a826`, the v0.7.0 tag) on both MainNet RPCs, checked 2026-12-09 with `web3_clientVersion` (`mainnet-2` names itself `ngd-t4-seed2`). **PrepareRequest extension:** set to block 8,530,000 only on `bane-main` (commit `e3b046c`, not in the v0.7.0 tag); MainNet passed that height (8,544,104 on 2026-12-09) while the public RPCs run the tag build, so don't rely on the extension on MainNet until a release includes it | v0.7.0-stable; PrepareRequest fork block 11,388,000 passed (the Neo X T4-fork scripts give the same gas after it) |
| Block gas limit (live) | **60,000,000** (genesis 30M, G14) | 60,000,000 |
| Target block interval | 5 s (`dbft.period`) | 5 s |
| Observed block interval | **~9 s** (37 blocks / 335 s, 2026-11-17) | ~4.9 s (68 / 335 s) |

Testnet GAS: bridge from N3 TestNet (N3 faucet: n3t5wish.ngd.network).
Privnet genesis files (single/four/seven node) are in the node repo under `privnet/` (chain ID `2312051126`).

**viem** ships `neoxMainnet` and `neoxT4` chain definitions (`viem/chains`, v2.58.0). Its T4 RPC `https://testnet.rpc.banelabs.org/` isn't in the docs list but **works** (verified 2026-11-18).

---

## 2. EVM version (settles G6)

From the node's genesis configs:

| Fork | MainNet | TestNet T4 |
|---|---|---|
| Shanghai | genesis | genesis |
| Cancun + **Prague** | **2025-11-13 02:13 UTC** | 2025-10-27 21:20 UTC |
| **Osaka** (Fusaka) | **2026-06-29 02:26 UTC** | 2026-06-15 05:06 UTC |
| Amsterdam, BPO1/BPO2 | not scheduled (privnet only) | not scheduled |

→ **Everything up to Osaka is live**, including PUSH0, TSTORE/TLOAD, MCOPY, EIP-7702 delegation and CLZ. **Live-confirmed 2026-11-18** by executing each opcode via `eth_call` on MainNet and T4 (`scripts/check_live_addresses.py`).
→ **Solidity ≥ 0.8.31 defaults to `osaka`**, which is correct for Neo X. Don't target `amsterdam` (experimental, not active). The latest solc on npm is 0.8.38.
→ The xdocs README still says "geth v1.15.11, Prague". It's outdated; `development/networks.md` ("up to osaka") is right.

Neo X-specific block-based forks (dBFT internals): `NeoXDKG` (MainNet #3,623,040), `NeoXAMEV` + `NeoXEthSig` (MainNet #3,749,760), `NeoXPrepareRequestExtension`.

---

## 3. Fees: the most common failure

- **Base fee fixed at 20 gwei** (burned), also when blocks are full: filling blocks costs a flat ≈ 2.4 GAS each, so size deadlines and prizes for it (G215). **Minimum priority tip 20 gwei** (`minGasTipCap`, set by governance in Policy).
- So: **EIP-1559 txs need `maxPriorityFeePerGas ≥ 20 gwei` and `maxFeePerGas ≥ 40 gwei`. Legacy txs need `gasPrice ≥ 40 gwei`.** Otherwise: `transaction underpriced: policy minGasTipCap needed 20000000000` (G7).
- Live RPC returns `eth_gasPrice` = 40 gwei and `eth_maxPriorityFeePerGas` = 20 gwei, so tools that *ask the node* get it right. Tools that **hard-code or default a tip** (some Hardhat/ethers setups, 1–2 gwei defaults) fail. So do tools that **estimate the tip from `eth_feeHistory` percentiles**: Neo X blocks are mostly empty and report reward 0, so `forge script` 1.10.0 picks a 1 wei tip (G66). Set the tip explicitly.
- `eth_coinbase` returns the GovReward contract. Tips go to governance rewards, not to a miner.

## 4. Finality and consensus
- **dBFT: 7 consensus nodes, one-block finality.** No reorgs, so a tx in a block is final. You don't need to wait N confirmations.
- No uncles (`eth_getUncle*` return null/0) and `eth_hashrate` is 0.
- **Block timestamp** (from source, `bane-labs/go-ethereum` v0.7.0 `consensus/dbft/dbft.go`, read 2026-12-14, not run-verified): the primary's clock in seconds when it proposes; nodes accept it if it is ≥ the parent's (equal is allowed) and not ahead of their own clock. Use it for periods; off-chain code acts on a block stamped past a deadline (equal timestamps are allowed), never on wall clock; contracts close the deadline itself (`< endTime` to act); and handles two blocks with the same timestamp (G37; N3: G193).
- Consensus nodes are elected by **GAS holders** voting in the Governance contract. The top 7 by votes each **epoch = 60,480 blocks**. Standby validators fill in when there aren't enough candidates.
- Candidate registration deposit: **1,000 GAS MainNet / 20,000 GAS TestNet**, with a **50% charge** on exit. Minimum vote: 1 GAS. One candidate per voter (`transferVote` to switch).

## 5. System contracts (predeployed, upgradable via governance vote + 2-day timelock)
| Address | Contract |
|---|---|
| `0x1212…0000` | GovProxyAdmin (owner/admin of all system contracts) |
| `0x1212…0001` | Governance (candidates, votes, epochs) |
| `0x1212…0002` | Policy (min tip, blacklist, envelope limits) |
| `0x1212…0003` | GovernanceReward (= coinbase, envelope target) |
| `0x1212…0004` | Bridge |
| `0x1212…0005` | BridgeManagement |
| `0x1212…0006` | Treasury |
| `0x1212…0007` | CommitteeMultiSig |
| `0x1212…0008` | KeyManagement (DKG for anti-MEV) |
| `0x1212…0009` | MessageBridge |
| `0x1212…000A` | GovPaymaster (ERC-4337 sponsorship) |

(Full addresses: `0x1212000000000000000000000000000000000000` + last digit.) Solidity sources: `bane-labs/go-ethereum/contracts/solidity/`. Every function with its selector, the live implementation address on each network, and a check of the selectors against the deployed code: `knowledge/reference/neox-system-contracts.md` (generated by `scripts/refmap.py`, 2026-12-07).
- **The Policy blacklist is also enforced during EVM execution** (v0.6.2 release notes), not only at transaction admission. Expect calls touching blacklisted addresses to fail. v0.7.0 extends this to code reached through **EIP-7702 delegation** (#678).
- **Ethereum's own system contracts are live on both networks** (checked 2026-11-26, `eth_getCode`): EIP-4788 beacon roots `0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02`, **EIP-2935 block-hash history `0x0000F90827F1C53a10cb7A02335B175320002935`** (calling it with a 32-byte block number returned the right hash for a block 1,000 back on T4, so contracts can read hashes older than `BLOCKHASH`'s 256-block window, up to 8,191 blocks), EIP-7002 `0x00000961Ef480Eb55e80D19ad83579A64c007002`, EIP-7251 `0x0000BBdDc7CE488642fb579F8B00f3a590007251`. The withdrawal/consolidation ones do nothing useful on Neo X (no beacon chain). From v0.7.0 the privnet genesis files include them too (#668), so a local Neo X privnet matches.

## 6. Anti-MEV: envelope transactions (Neo X-specific)
Optional. Hides a transaction's contents until its block order is fixed.
- An **envelope** is a normal tx **to `0x1212…0003`** (GovReward) whose `data` = `0xffffffff` + 4-byte DKG epoch + 4-byte inner gas limit + 32-byte inner tx hash + **TPKE ciphertext** of the signed inner tx. Same sender and **same nonce** as the inner tx.
- Tip must be ≥ `minGasTipCap` + **`eth_envelopeFee`**. Gas limit ≤ **`eth_maxEnvelopeGasLimit`**. There's a per-block envelope cap (`maxEnvelopesPerBlock`).
- Wallet flow: sign the inner tx and send it to an anti-MEV node (it **returns an error on purpose**, so the wallet nonce doesn't advance). Sign the nonce as a message, fetch the signed tx with `eth_getCachedTransaction`, encrypt with the **`neox-tpke`** npm package (v1.0.5, repo `bane-labs/neox-tpke-lib`), then send the envelope with the same nonce.
- **If decryption or the inner tx is invalid, the declared gas is still burned.**
- Examples: `bane-labs/neox-tpke-examples` (live demo on T4).

## 7. Account abstraction and gasless UX
- **EntryPoints deployed:** v0.6 `0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789`, v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032`, v0.8 `0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108`, **v0.9 `0x433709009B8330FDa32311DF1C2AFA402eD8D009`** (same on both networks).
- **GovPaymaster** (`0x1212…000A`) sponsors ERC-4337 UserOperations via **EntryPoint v0.9** using a share of block rewards (10% as of Aug 2026; releases ≤ 0.4 GAS per block). Sponsorship isn't guaranteed. Rules:
  - the UserOp must name GovPaymaster as paymaster
  - sender not blacklisted
  - `maxPriorityFeePerGas ≤ 1.2 × minGasTipCap` (`GasTipTooHigh`)
  - `maxFeePerGas ≤ baseFee + 1.2 × minGasTipCap` (`MaxFeeTooHigh`)
- **Altpool** bundler (ERC-7769 API: `eth_sendUserOperation`, `eth_estimateUserOperationGas`, …) processes FIFO.
- EIP-7702: `Simple7702Account` v0.8 `0x4Cd241E8d1510e30b2076397afc7508Ae59C66c9`, v0.9 `0xa46cc63eBF4Bd77888AA327837d20b23A63a56B5`.

## 8. Useful deployed contracts (from xdocs `networks.md`)
| Contract | MainNet | TestNet |
|---|---|---|
| CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | same |
| CreateX | `0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed` | same |
| Multicall3 (canonical) | `0xcA11bde05977b3631167028862bE2a173976CA11` ✅ live | same ✅ live |
| Multicall3 (docs' own deployment) | `0xD6010D102015fEa9cB3a9AbFBB51994c0Fd6E672` | `0x82096F92248dF7afDdef72E545F06e5be0cf0F99` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | same |
| WGAS10 | `0xdE41591ED1f8ED1484aC2CD8ca0876428de60EfF` | `0x1CE16390FD09040486221e912B87551E4e44Ab17` |
| xGAS | `0x9a50C8804dC885F118835cD96d3Ea4D4A5131A01` | `0x3eE9da67D85475a250423138cBf56aF511277958` |
| **x402ExactPermit2Proxy** | `0x402085c248EeA27D92E8b30b2C58ed07f9E20001` | same |
| Neo Oracle Gateway (EVM side; N3 side `0x5a0a0f188f2582ad60c1970267df30ec5428100d`) | `0xce6138E61e5727a318D0DebEaD99Aff24B929131` | same (✅ code on both, 2026-11-18). How it works, costs, timing, TestNet status: `bridge.md` §10, G197, G198 (2026-12-16) |
| ERC-8004 IdentityRegistry | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x8004A818BFB912233c491871b3d84c89A494BD9e` |
| ERC-8004 ReputationRegistry | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` | `0x8004B663056A597Dffe9eCcC1965A193B7388713` |
| ERC-8004 ValidationRegistry | `0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58` | `0x8004Cb1BF31DAf7788923b405b754f57acEB4272` |

**ERC-8004** ("trustless agents": on-chain agent identity, reputation and validation registries) rows: from `bane-labs/docs` `development/networks.md` (commit d5c58f0, 2026-11-24), checked 2026-11-30; **✅ on chain 2026-12-01** (`cast code`/`cast storage`/`cast call` via `mainnet-1.rpc.banelabs.org` and `neoxt4seed1.ngd.network`): all six are 130-byte **ERC-1967 proxies**, and MainNet and T4 point at the **same implementations** (Identity `0x7274e874ca62410a93bd8bf61c69d8045e399c02`, 14,474 bytes; Reputation `0xee43505b156f7fbc9c0b2b60e3c3c33eafe6ea4e`, 10,491 bytes; Validation `0x1b325b4035d264fe04f40a632b6798771127c79a`, 5,876 bytes). IdentityRegistry is an ERC-721: `name()` `AgentIdentity`, `symbol()` `AGENT`; `getVersion()` **2.0.0** on Identity and Reputation; `owner()` `0x547289319C3e6aedB179C0b8e8aF0B5ACd062603` on both networks; `ReputationRegistry.getIdentityRegistry()` returns the IdentityRegistry of the same network. The proxy addresses differ between MainNet and T4. These are the **canonical ERC-8004 vanity addresses** (`erc-8004/erc-8004-contracts`, same on Ethereum/Base/Arbitrum…). **No agent registered on either network yet** (2026-12-01, `ownerOf(0)` reverts). **Update 2026-12-01: T4 has 2 agents** (ids 0 and 1, registered in blocks 11,388,658 and 11,389,190 by two different accounts), both with **`neofs:<containerID>/<objectID>`** agent URIs, i.e. the registration file stored in NeoFS rather than `https:`/`ipfs:`/`data:`. A client that resolves agent URIs needs a NeoFS gateway for these They resolve on **NeoFS MainNet** (`rest.fs.neo.org`), not the NeoFS TestNet gateway (G99); `templates/neox-erc8004-agent/resolve.ts` reads any agent's file (data:, https:, ipfs:, neofs:). MainNet: still none. Register/feedback flow, registration-file format, contract rules and gas: `recipes/neox-erc8004-agent.md`, template `templates/neox-erc8004-agent/`, traps G97. The other addresses in this table except the docs' Oracle Gateway T4 entry were **confirmed to have code on 2026-11-18**, and the Oracle Gateway has code on both networks too. The canonical Multicall3 exists alongside the docs' own deployment (G35 corrected). System contracts at `0x1212…` are 170-byte proxies (upgradeable).

## 9. Neo X-specific JSON-RPC
`eth_envelopeFee`, `eth_maxEnvelopeGasLimit`, `eth_getCachedTransaction` (anti-MEV nodes only), `eth_getBlobSidecars`, `eth_getBlobSidecarByTxHash`. `eth_gasPrice` returns max(network price, policy minimum).

**Public RPCs from a web page (checked live 2026-12-03, all 7 endpoints in §1: `neoxt4seed1-3`, `testnet.rpc.banelabs.org`, `mainnet-1-3`):**
- **CORS:** every endpoint answers a browser preflight with `Access-Control-Allow-Origin: *`, so a static page on any origin can read through them without a proxy.
- **`eth_getLogs` has no block-range cap:** ranges of 1k, 5k, 10k, 50k, 100k, 1M blocks and **the whole chain** (`0x0`→`latest`, 8.49M MainNet blocks) all answered. A whole-chain query for the busiest system contract (`0x1212…0004`, 9,045 logs) took 7.6 s on MainNet; an address-less query over 2,000 blocks returned 54 logs. Other RPC providers usually cap ranges at 1k–10k blocks, so a portable dApp still starts at its deploy block and reads in chunks, halving when a node refuses (`templates/neox-dapp-guestbook/web/neox.js` `getLogsChunked`). With viem, read the latest block with `getBlockNumber({ cacheTime: 0 })` (G119). Finality tags: `finalized` = `safe` = latest − 1 on T4 and MainNet (2026-12-07); logs carry `blockTimestamp`. Indexing patterns: `knowledge/concepts/indexing.md`.

## 10. x402 (agent payments)
- Authorisation-based payments for agents: the user signs off-chain, and the agent/facilitator settles on-chain and pays gas.
- **Permit2 path:** works for any ERC-20 once approved to Permit2. Settlement goes through `x402ExactPermit2Proxy`; the destination is bound into the signature via a witness.
- **EIP-3009 path:** for tokens with native `transferWithAuthorization`. No Permit2 needed.
- Docs: xdocs `integrations/x402/`. Same proxy address on every chain (CREATE2).
- **Run end to end on T4 2026-12-07** (`@x402/*` 2.33.0): **xGAS** (`0x3eE9…7958` T4) is EIP-3009 with domain `"Extended GAS"`/`"1"` and `deposit()` 1:1. So the default `exact` scheme works with no Permit2 approval, and the buyer only signs. A self-hosted facilitator settled via `transferWithAuthorization` (66k–83k gas, ≈ 0.003 GAS). Network id `eip155:12227332`. The SDK knows no Neo X assets: see G125 for the config.
- **Hosted option, run on T4 2026-12-08:** Launa's public testnet facilitator (`https://testnet.facilitator.launa.dev`, no account) settles T4 xGAS and pays the gas; Launa gateways on MainNet take xGAS, USDC and WETH. Launa's own buyer helpers take no spend limits (G169): pay with `@x402/fetch` as in `recipes/neox-x402-launa.md`. Session wallets (onesig) and ERC-8004 registration tools (Agentory): `knowledge/concepts/neox-agents.md`.

## 11. Tooling config (Foundry ✅ verified 2026-11-19, `recipes/neox-foundry-deploy.md`; viem ✅ 2026-11-23, `recipes/neox-foundry-erc721.md`; Hardhat ⏳)
**Foundry**: `foundry.toml`
```toml
[profile.default]
solc_version = "0.8.38"      # >= 0.8.31 → evm_version defaults to osaka (correct for Neo X)
[rpc_endpoints]
neox    = "https://mainnet-1.rpc.banelabs.org"
neox_t4 = "https://neoxt4seed1.ngd.network"
```
```bash
forge create src/MyToken.sol:MyToken --rpc-url neox_t4 --account deployer --broadcast \
  --priority-gas-price 20gwei --gas-price 40gwei
```
`forge create` / `cast send` take `--gas-price`; only `forge script` takes `--with-gas-price` (G59). With constructor arguments, put `--constructor-args a b` **last**, after every flag: forge reads everything after it as arguments, and when the count matches it deploys a wrong contract without an error (G184). Anvil doesn't enforce these fees, so always pass them (G60).
**Hardhat**: `networks: { neoxT4: { url: "https://neoxt4seed1.ngd.network", chainId: 12227332, gasPrice: 40_000_000_000 } }`
**viem / ethers**: use `neoxMainnet` / `neoxT4` from `viem/chains`. Node-reported fees are correct (viem 2.58.4 estimates tip 20 / max fee 44 gwei on both networks); just don't override the tip below 20 gwei. **Add Multicall3 to the chain** before using `multicall()`: `{ ...neoxT4, contracts: { ...neoxT4.contracts, multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } } }` (G75). ✅ viem run 2026-11-23: `templates/neox-foundry-erc721/client`, `recipes/neox-foundry-erc721.md` (multicall reads, simulate + write, custom-error decoding on an Anvil T4 fork; read-only multicall on live T4 + MainNet).

**WalletConnect (phone wallets such as MetaMask mobile).** The session lives in the page origin's storage and MetaMask keeps approvals per origin, so serve the dApp from your own domain, not a shared NeoFS gateway origin (G177). ✅ run 2026-12-07 with a scripted wallet over the real relay and with **MetaMask mobile on T4** (`templates/neox-dapp-guestbook`, `recipes/neox-dapp-guestbook.md` §7). Use WalletConnect's EIP-1193 provider, which plugs into viem's `custom()` transport like MetaMask's:
```js
import { EthereumProvider } from "@walletconnect/ethereum-provider";   // 2.26.1
const wc = await EthereumProvider.init({
  projectId,                                     // Reown project ID, from a config file outside git
  showQrModal: false,                            // draw your own QR; the modal pulls in Reown AppKit (G138)
  optionalChains: [12227332, 47763],             // the page's chain first = the provider's default
  rpcMap: { 12227332: "https://neoxt4seed1.ngd.network", 47763: "https://mainnet-1.rpc.banelabs.org" },
  metadata: { name: "MyDapp", description: "…", url: location.origin, icons: [] },
});
wc.on("display_uri", (uri) => showQr(uri));
if (!wc.session) await wc.connect();             // a stored session comes back by itself after a reload
const walletClient = createWalletClient({ account, chain: neoxT4, transport: custom(wc) });
```
- **All chains optional.** A wallet that doesn't know T4 approves only its own chains (e.g. `eip155:1`); `eth_chainId` then says 1, and the page's normal network switch runs: `wallet_switchEthereumChain` (sent to the wallet on its session chain) → `4902` → `wallet_addEthereumChain` (GAS, 18 decimals) → switch. Sending works only once the wallet has added the chain to the session (MetaMask-like wallets update the session on a switch; the scripted wallet does).
- **Fees:** the page's `maxPriorityFeePerGas` / `maxFeePerGas` (20 / 60 gwei on T4) reach the wallet unchanged in `eth_sendTransaction` (run 2026-12-07). **MetaMask mobile keeps them** (T4 tx `0x4826f529…ea75`: tip 20, cap 60 gwei, gas limit = the page's estimate × 1.2, read from chain 2026-12-07). It connected on another chain first; the page's Switch network fixed that and the send worked.
- **Errors:** MetaMask answers a rejected request with `4001`; a rejected connection (session) is WalletConnect's `5000`. Treat both as "cancelled". The `disconnect` event fires when the wallet ends the session.
- Bundle for a no-build page: `esbuild … --platform=browser --external:@reown/appkit/core` → 500 KB (G138).

## 12. Neo X vs Ethereum: checklist for porting
- [ ] Native token is **GAS**, 18 decimals. `msg.value` is GAS.
- [ ] Fees: tip ≥ 20 gwei, max fee ≥ 40 gwei.
- [ ] Finality: one block. Remove confirmation-count waits if you like.
- [ ] Time: block intervals vary (≈ 8.9 s MainNet, ≈ 4.9 s T4, 5 s configured; G37). Convert any `block.number` period ("40,320 blocks = a week" on a 15 s chain) to `block.timestamp`.
- [ ] Gas limits: `eth_estimateGas` prices the call at the latest block's timestamp and number, so time-dependent writes can be short; send with a margin sized for the dearest branch (G208, from source).
- [ ] Canonical Multicall3, Permit2, CreateX, CREATE2 deployer and EntryPoints v0.7/v0.9 are all deployed (§8, verified).
- [ ] `block.coinbase` is the GovReward contract, not a validator.
- [ ] EVM up to Osaka. Don't compile for Amsterdam.
- [ ] Policy-blacklisted addresses are blocked at admission and during execution.
- [ ] For cross-chain with N3: see [`bridge.md`](bridge.md) and `templates/neox-bridge-withdraw-cli`.
