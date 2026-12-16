# Template: Neo X ERC-721 with Foundry + OpenZeppelin + viem client

`GasPunks`: an ERC-721 with a public **paid mint in GAS** (`msg.value`, exact price × quantity), capped supply, max 10 per tx, token ids from 1, owner-settable base URI, owner `withdraw`, and **ERC-2981 royalties** (5 % to the deployer by default). OpenZeppelin 5.7.0. Plus a forge deploy script and a TypeScript **viem** client (multicall reads, simulate + mint, custom-error decoding).

| Status | Detail |
|---|---|
| ✅ `forge test` | 9 tests incl. fuzz, Foundry 1.10.0, solc 0.8.38 (`evmVersion: osaka`), OZ v5.7.0, forge-std v1.17.0 (2026-11-23) |
| ✅ Local deploy + client | Anvil fork of T4: deploy gasUsed 1,506,572; `mint(2)` 116,642; `withdraw` 33,429. viem 2.58.4. See `recipes/neox-foundry-erc721.md` |
| ✅ TestNet deploy | T4 2026-12-03, two keystore accounts: deploy 1,506,548 gas (0.0603 GAS), `mint(2)` 116,642, `withdraw` 30,917; G66 refusal seen live. `NEOX_ACCOUNT=<owner> bash scripts/verify_neox_erc721.sh` (step 5) |

Automated check: `bash scripts/verify_neox_erc721.sh`.

## Use
Dependencies aren't committed. In your copy (G76):
```bash
git init && forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.7.0
```
```bash
forge build && forge test
```
Deploy (env vars `BASE_URI`, `MAX_SUPPLY`, `PRICE_WEI` are optional) with both Neo X fee flags (G7, G66):
```bash
forge script script/Deploy.s.sol --rpc-url neox_t4 --account deployer --broadcast --priority-gas-price 20gwei --with-gas-price 40gwei
```
Client (Node ≥ 20):
```bash
cd client && npm install && npx tsx nft.ts https://neoxt4seed1.ngd.network <nftAddress>
```
A third argument (an account the node signs for, e.g. an Anvil dev account) also mints 2. For a real wallet, swap the JSON-RPC account for a browser wallet (`custom(window.ethereum)`) or a keystore signer; never put a key in code.

## Neo X notes in the code
- viem's `neoxT4`/`neoxMainnet` don't define Multicall3; the client adds the canonical address (G75).
- The client sets tip ≥ 20 gwei itself (G7); on Anvil the base fee drifts down (G60), so local `effectiveGasPrice` comes out below 40 gwei.
- `mint` uses `_safeMint`: minting from a contract that doesn't implement `onERC721Received` reverts (tested).
- **Showing a token to users:** link to the explorer's token instance page, `https://xt4scan.ngd.network/token/<nft>/instance/<id>` (MainNet `https://xexplorer.neo.org/…`); the client prints it per token. Blockscout shows the `tokenURI` picture there and in the contract's Inventory tab, not on the holder's address page, so an "open in explorer" link to an address shows no picture (G196).
- Cost on Neo X ≈ gasUsed × 40 gwei: deploy ≈ **0.060 GAS**, mint 2 ≈ **0.0047 GAS**.
