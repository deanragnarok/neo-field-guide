# Recipe: a "last depositor wins" game on Neo X, with a page

**Goal:** each deposit of at least 0.01 GAS restarts a 10-minute timer; when it runs out, anyone can pay the pot to the last depositor.
**Status:** ✅ Tested 2026-12-31 with `bash scripts/verify_neox_last_deposit.sh`: Anvil plus headless Chromium, and one round on Neo X T4 with a 60-second timer. Not run with a real MetaMask.
**Tested on:** macOS arm64 · Foundry 1.11.0 (solc 0.8.38, `osaka`) · Node 24.22.3 · viem 2.58.8 · Playwright 1.65.2.
**Template:** `templates/neox-dapp-last-deposit/` (its README explains the design and how large a pot may get). **Read first:** G215 (full blocks), G37 (block time), G208 (gas estimates), G7 (fees).

## 1. Test the contract
```bash
cd templates/neox-dapp-last-deposit/contract && forge test
```
Expected: 18 tests pass.

## 2. Build the page
```bash
cd ../test && npm install && npm run vendor && npm test
```
Expected: 13 tests pass, and `web/vendor/viem.js` exists.

## 3. Play on a local chain
Start `anvil --hardfork osaka` in another terminal, then deploy with a minimum of 0.01 GAS and a period of 600 seconds:
```bash
cd ../contract && forge create src/LastDeposit.sol:LastDeposit --rpc-url http://127.0.0.1:8545 --unlocked --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --broadcast --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 10000000000000000 600
```
On a fresh Anvil the address is the one in `web/config.json`; otherwise put the printed one there. Serve the page and open `http://localhost:8003/`:
```bash
cd ../web && python3 -m http.server 8003 --bind 127.0.0.1
```
Anvil makes a block only when a transaction arrives, so after 10 minutes the page keeps waiting for a block stamped past the deadline. Make one with `cast rpc evm_mine`. Neo X makes blocks all the time.

## 4. Deploy on T4
```bash
forge create src/LastDeposit.sol:LastDeposit --rpc-url neox_t4 --account <keystore name> --broadcast --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 10000000000000000 600
```
`web/config.json` for it: `{ "chainId": 12227332, "contract": "<address>", "deployBlock": <block> }`. For MainNet use `47763`, only with the user's go-ahead and after reading *Before you put real money in it* in the template README.

## What it costs
Gas used on T4, 2026-12-31, at 40 gwei:

| Action | Gas | GAS |
|---|---|---|
| deploy | 482,561 | 0.0193 |
| first deposit of a round | 70,962 | 0.0028 |
| later deposit | 36,898 | 0.0015 |
| `settle` | 38,594 | 0.0015 |

A script that sends deposits must set its own gas limit (120,000 is plenty): the bare estimate can be 2,800 gas short (G208).
