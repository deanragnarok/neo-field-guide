# Recipe: Neo X ERC-721 (Foundry + OpenZeppelin) with a viem client

**Status:** ✅ Tested end to end on an **Anvil fork of T4**, 2026-11-23. `verify_neox_erc721.sh` re-run on **Foundry 1.10.1** 2026-11-28: identical gas. **T4 broadcast (§7) ✅ 2026-12-03** (Foundry 1.10.1, two keystore accounts: owner deploys, a second account mints, viem reads, owner withdraws; G66 refusal seen live).
**Tested on:** macOS arm64 · Foundry 1.10.0 · solc 0.8.38 (`evmVersion: osaka`) · OpenZeppelin Contracts **v5.7.0** · forge-std **v1.17.0** · Node 24.22.3 · viem **2.58.4** · tsx 4.23.15
**Automated check:** `scripts/verify_neox_erc721.sh` (§2–§6 in a temp folder, ~40 s plus npm install; needs internet for the fork).
**Template:** `templates/neox-foundry-erc721/`. Foundry install: `recipes/neox-foundry-deploy.md` §1.

## 1. Copy and install dependencies
```bash
cp -R templates/neox-foundry-erc721 mynft && cd mynft
```
```bash
git init && forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.7.0
```
Expected: `Installed forge-std tag=v1.17.0@f3dae6e…` and `Installed openzeppelin-contracts tag=v5.7.0@cab1993…`. `forge install` needs a git repo (or `--no-git`), and a bare `forge install` does **not** restore from `foundry.lock` (G76). Remappings are automatic (`@openzeppelin/contracts/` → `lib/openzeppelin-contracts/contracts/`); no `remappings.txt` needed.

## 2. Build and test
```bash
forge build && forge test
```
Expected: `9 passed; 0 failed`. forge's linter prints notes (e.g. `missing-zero-check`); they're not errors. OZ 5.7.0 compiles cleanly for `osaka` (G6).

## 3. Local chain forked from T4
```bash
anvil --hardfork osaka --fork-url https://neoxt4seed1.ngd.network
```
Chain id **12227332**, canonical Multicall3 present (the viem client uses it). Anvil doesn't enforce Neo X fees (G60).

## 4. Deploy with `forge script`
```bash
forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --broadcast --priority-gas-price 20gwei --with-gas-price 40gwei
```
- `--unlocked --sender` uses an Anvil dev account; no key. Inside `run()`, `msg.sender` is that sender, so owner and royalty receiver = deployer (checked).
- Sent as **type 2, tip 20 gwei, max fee 40 gwei**. Always pass both flags (G66: without them `forge script` picks a 1 wei tip on Neo X).
- Expected: `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL`, **gasUsed 1,506,572**. Address in `broadcast/Deploy.s.sol/12227332/run-latest.json` (`receipts[0].contractAddress`).

## 5. viem client: reads, mint, error decoding
```bash
cd client && npm install
```
```bash
npx tsx nft.ts http://127.0.0.1:8545 <nftAddress> 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
```
Expected:
```
chain 12227332 | GasPunks (GPUNK) 0/1000 minted, price 0.5 GAS
mint 2: success block … gasUsed 116642 effGasPrice 35.4… gwei, tokenIds 1,2
wrong payment reverted: WrongPayment
  #1 owner 0xf39F… uri ipfs://example/1
  #2 owner 0xf39F… uri ipfs://example/2
```
- **Multicall:** viem's `neoxT4`/`neoxMainnet` have no `multicall3` entry, so `multicall()` throws until you add the canonical address to the chain (G75). The client does.
- **Fees:** the client takes `estimateMaxPriorityFeePerGas()` but never goes below 20 gwei, and sets max fee = 2 × max(base, 20 gwei) + tip. On real Neo X, viem's own estimate is already tip 20 / max 44 gwei (G75 notes).
- `package.json` needs `"type": "module"` for top-level `await` under tsx (otherwise: `Top-level await is currently not supported with the "cjs" output format`).
- `simulateContract` with the error in the ABI decodes the custom error name (`WrongPayment`).

## 6. Withdraw (owner only)
```bash
cast send <nftAddress> "withdraw(address)" 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --rpc-url http://127.0.0.1:8545 --unlocked --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --priority-gas-price 20gwei --gas-price 40gwei
```
Expected: recipient +1.0 GAS (the two mints), contract balance 0, **gasUsed 33,429**. From a non-owner: reverts with `custom error 0x118cdaa7` (`OwnableUnauthorizedAccount(address)`).

## 7. T4 deploy (✅ run 2026-12-03)
With a keystore account imported by the user (`cast wallet import deployer --interactive`). `forge script` needs `--sender` = the keystore's address so `msg.sender` (owner) is right in the simulation; add `--password-file <file>` for unattended runs:
```bash
forge script script/Deploy.s.sol --rpc-url https://neoxt4seed1.ngd.network --account deployer --sender <deployer address> --broadcast --priority-gas-price 20gwei --with-gas-price 40gwei
```
Scripted: `NEOX_ACCOUNT=<owner> NEOX_ACCOUNT_2=<buyer> bash scripts/verify_neox_erc721.sh` (step 5; price set to 0.001 GAS with `PRICE_WEI=1000000000000000`).

**Real run on T4, 2026-12-03** (owner `<agent T4 account 1>`, buyer `<agent T4 account 2>`, block ≈ 11,418,762):
| Step | Tx | gasUsed | Cost (effective 40 gwei) |
|---|---|---|---|
| G66 check: same `forge script` **without** fee flags | refused (`policy minGasTipCap … needed 20000000000`), dry run showed tip 0.000000001 gwei | | 0 |
| Deploy `GasPunks` → `0x93d3ae0eecfb4ba736ff635ce78de9713043455a` (tip 20, max 40 gwei) | `0xa167382d310ba877084c6aecaf5b57e174b815c12bb11243f7dba4395810cc15` | 1,506,548 | 0.06026192 GAS |
| Buyer `mint(2)` paying 0.002 GAS | `0xdf9ab9dc8ac1383b8533be6ac2ca20eca2539d4658f4129441e9f42f52cdb9f8` | 116,642 | 0.00466568 GAS |
| Non-owner `withdraw` | simulated only (`cast call`): `OwnableUnauthorizedAccount` | | 0 |
| Owner `withdraw` (0.002 GAS back) | `0x4cde98b48844b66e7098c95e07a833b7a1eea501e973c5e74536ae67fb703fb7` | 30,917 | 0.00123668 GAS |

The viem client (`nft.ts`, read-only on T4) listed #1, #2 owned by the buyer through Multicall3 (G75 override). Deploy and mint gas match the fork run. Withdraw is 2,512 gas less than on the fork because the owner's balance slot was already non-zero.

## What the knowledge base was missing (found by this task)
- viem's Neo X chains lack Multicall3 (G75).
- Restoring Foundry deps in a copied project (G76).
- After a refused `forge script` broadcast the next one needs `--start-fresh` (G103, found on T4 2026-12-03).
- No OpenZeppelin / NFT / viem material for Neo X before this; `neox-core.md` §11 now points here.
