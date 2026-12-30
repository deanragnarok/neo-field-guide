# neox-dapp-last-deposit: a "last depositor wins" game on Neo X (Solidity contract + web page)

Each deposit restarts a timer. When it runs out, anyone can pay the whole pot to the last depositor, and the next round can start. The template is also a worked example for **any contract where being last, or being in time, decides who gets money**: auctions, liquidations, reveal deadlines.

**Status:** ✅ 2026-12-31 with `scripts/verify_neox_last_deposit.sh`: 18 contract tests, 13 helper tests, the page in headless Chromium on Anvil, and one real round on Neo X T4 (contract `0x46EBeC1AdfD724CBf6c95A4A0524dFf24396E8CF`, 60-second timer). Foundry 1.11.0 (solc 0.8.38, `osaka`), Node 24.22.3, viem 2.58.8, Playwright 1.65.2. **Not run with a real MetaMask.**

## Before you put real money in it
**How large may a pot get?** Whoever leads can fill every block until the timer ends, so that no other deposit gets in ([G215](../../knowledge/gotchas/neox.md#g215)). On Neo X that costs the same for each block, about 2.4 GAS at the lowest price: **about 163 GAS for a 10-minute timer on MainNet** (60 million gas a block, 8.7 s between blocks, 2026-12-31). Even a much smaller pot can be worth it, because the same full blocks work against every other contract on the chain, including a second copy of this game. The contract has no limit on the pot; the page only warns, from a tenth of that cost. Choose the period and minimum deposit so that pots stay well below: the cost grows in step with the period. Other players can get in by paying a higher tip. The page offers one when the last block was full, up to 500 gwei; an attacker who pays more than that still wins, unless a player sets a higher tip in the wallet.

**The node that makes the block has a say.** It picks the order of deposits in the block, can leave one out, and stamps the time (G37). Don't promise players second-exact fairness.

**It's a gambling game in many places.** Check the law where you offer it.

There is no owner: nobody can pause it, change the rules or take the money, and nobody can fix it either.

## Contract (`contract/src/LastDeposit.sol`)
| Function | Who | What |
|---|---|---|
| `deposit(round)` payable | anyone | at least `minDeposit`; takes the lead, restarts the timer |
| `settle()` | anyone, from the deadline on | pays the pot to the leader and opens the next round |
| `withdraw(to)` | a winner whose own code refused the pot | sends it to `to` |

Constructor: `minDeposit` in wei, `period` in seconds (60 s to 30 days). Both are fixed for good.

Why it is written this way:
- **The deadline second itself is closed** (`>=` in `deposit`, `<` in `settle`). Two Neo X blocks can carry the same timestamp, so with `>` a deposit could still land after someone saw the round end.
- **`deposit` names the round.** A deposit signed for round 1 that is mined after round 1 was paid out would otherwise open round 2 with money meant for round 1. It is refused, and only its fee is lost.
- **A winner that can't receive GAS doesn't block the game.** The pot is credited to it and the next round starts. The transfer gets at most 100,000 gas, so a winner's code can't burn the caller's whole limit.
- **Too little gas can't turn a payout into a credit.** What is left after a failed transfer doesn't pay for the credit, so the whole call reverts. A test tries every limit in steps of 2,000 gas; run it again if you raise `PAYOUT_GAS`.
- **The pot is counted, not read from the balance**, because GAS can be forced into a contract.

## Page (`web/`)
Static files plus one viem bundle. It works without a wallet for watching.
- **Block time decides, not the visitor's clock.** When only the clock has passed the deadline, the page says that a deposit can still get in, and *Pay the pot* stays disabled until a block is stamped at the deadline or later.
- In the last 40 seconds it says that a deposit may arrive too late.
- **Gas limit = estimate × 1.2 + 5,000.** An estimate made in the same second as the leader's last deposit is 2,800 gas short (G208).
- **Full block seen → higher tip:** it goes through the block from the best-paying transaction down and offers 25 % more than the one after which the deposit no longer fits, at most 500 gwei, with the fee shown before the wallet opens. One tiny cheap transaction in the block doesn't lower the offer.
- **Blocks fill up after sending → "Speed up":** the page names the fees to enter in the wallet and never sends a second deposit while one is waiting. If the wallet's *Cancel* took its place, it says that nothing was deposited.
- It reads all values at one block, tries several RPC nodes, checks the network and simulates before the wallet opens.
- After a lost wallet answer it asks the chain before it lets the user deposit again.

Who presses *Pay the pot*? Usually the winner. No bot is needed: until someone does, the pot is safe and the next round waits.

For phone wallets, add WalletConnect as in `templates/neox-dapp-guestbook`.

## Run it
Step by step: `recipes/neox-dapp-last-deposit.md`. Everything at once:
```bash
bash scripts/verify_neox_last_deposit.sh
```
