# n3-go-gas-auction

A single English auction paid in GAS, written in Go for NeoGo. It shows how a contract **receives NEP-17 payments** (`onNEP17Payment`), **pays GAS out** (`gas.Transfer` from the contract) and **uses block time** (`runtime.GetTime`), and how to test time-based logic with `neotest`.

**Status:** ✅ 2026-12-24 (neo-go v0.125.0, Go 1.27.4): 4 neotest tests pass, 94.7 % contract coverage; deployed and run on a single-node NeoGo privnet with three accounts (`scripts/verify_go_auction.sh`). Not deployed on TestNet.

## How it works
| Method | Who | What |
|---|---|---|
| `_deploy` | | owner = the deploy tx sender (G53) |
| `start(durationMs, minBid, minIncrement)` | owner, once | end time = this block's timestamp + `durationMs` (all amounts in datoshi, 1 GAS = 10^8) |
| `onNEP17Payment(from, amount, data)` | the GAS contract | a bid: GAS transfer to the contract. Refuses other tokens (checks `GetCallingScriptHash`), bids before start or after the end, below `minBid`, or below top + `minIncrement` |
| `withdraw(account)` | `account` | pays out what `account` was credited after being outbid |
| `finish()` | anyone, after the end | pays the top bid to the owner, once |
| `status()`, `refundOf(account)`, `owner()` | safe | `status` = `[endTime, topBidder or null, topBid, finished]` |

Events: `Started`, `Bid`, `Withdrawn`, `Finished`.

Design choices worth keeping when you adapt it:
- **Outbid bidders are credited, not paid back inside the next bid** (pull, not push). If a bid paid the previous bidder directly and that bidder were a contract whose `onNEP17Payment` ABORTs, every later bid would FAULT and the auction would be stuck. *Design reasoning; the stuck case was not run.*
- `withdraw` clears the credit **before** calling `gas.Transfer`, and checks its `bool` result (G12: `transfer` returns false rather than throwing).
- `onNEP17Payment` is public: anyone can call it with made-up arguments, so the first check is that the caller is the GAS contract. `from` is null when GAS is minted (claimed) to the contract, which is refused too.
- The manifest only allows calling GAS `transfer` (`auction.yml` `permissions`). No `onNEP17Payment` permission is needed to *receive*.

## Build and test
```bash
neo-go contract compile -i auction.go -c auction.yml -o auction.nef -m auction.manifest.json
```
```bash
go test ./tests/ -v -coverprofile=cover.out
```
Expected: a 1310-byte NEF; `TestStart`, `TestFakePaymentRefused`, `TestBiddingRefundsAndFinish`, `TestFinishWithoutBids` PASS; `go tool cover -func=cover.out` total 94.7 %.

**Time in neotest (G122):** every neotest block is stamped 1 ms after the previous one, so an auction never ends on its own in a test. `advance()` in `tests/auction_test.go` adds an empty block with a later timestamp (`NewUnsignedBlock`, bump `Timestamp`, `SignBlock`, `Chain.AddBlock`). `runtime.GetTime()` in a transaction is the timestamp of the block that contains it.

**Time on a real chain (G193):** that timestamp is the consensus primary's clock: it can lag real time by the gap since the previous block and run up to 8 block times (24 s) ahead. So the end is fuzzy by seconds: a bid sent just after the end by the clock can still land, and `finish` can succeed a little early. A page, keeper or agent that calls `finish` (or acts on the result) waits for a block stamped at or past `endTime` (`getblockheader` → `time`), not for its own clock.

**Short auctions can be closed to others (G215):** whoever leads can fill every block until the end, for about 2 GAS per 10 minutes on MainNet or less, and no higher bid gets in. `scripts/verify_full_blocks_n3.sh` shows it with this contract: the leader wins a 30-second auction with 1 GAS while a 5 GAS bid waits, is mined after the end, FAULTs and still pays its fees. Let an auction for anything valuable run for days, and have bidding clients pay a higher network fee per byte when blocks are full. A client that raises a waiting bid must not simply send another one: both can be taken, and the first is only refunded through `withdraw` (G216).

## Run on a local chain
```bash
bash scripts/verify_go_auction.sh
```
(from the repo root; ~1 min). It starts a throwaway NeoGo privnet and plays an auction between two bidders. Things it shows:
- **Bid = plain GAS transfer to the contract.** Get the contract's address from the chain, `ADDR="$(python3 scripts/n3_contract.py address <rpc> 0x<hash>)"` (the hash `contract deploy` printed; the tool refuses a byte-reversed one), then `neo-go wallet nep17 transfer … --to "$ADDR" --token GAS --amount 2`. Never take it from `util convert`: its first "BE" line is a different, unowned address, and a transfer to it HALTs and the GAS is gone (G71/G141). After a bid, `n3_contract.py check-event <rpc> <txid> 0x<hash> Bid` confirms the contract took it; `scripts/verify_go_auction.sh` does both and replays the wrong-address case.
- **`neo-go wallet nep17 transfer` won't send a transfer whose test run FAULTs**, even with `--force`: it stops with `can't make transaction: script failed (FAULT state) … "bid too low"` (G112). `contract invokefunction --force` *does* send FAULTing txs.
- Gas at the privnet's genesis policy (ExecFeeFactor 30, ~30× MainNet, G18/G19): deploy 10.0318569, `start` 0.0543191, bid 0.14287307, `withdraw` 0.10594157, `finish` 0.11581017 GAS.

## Adapting (suggestions, not run)
- Bid in another NEP-17 token: compare `runtime.GetCallingScriptHash()` with that token's hash, add its `transfer` to `permissions`, and pay out with `contract.Call(token, "transfer", contract.All, …)`, checking the `bool`.
- Several auctions in one contract: key everything by an auction id; pass the id in the transfer's `data`.
- Before mainnet: `scripts/probes/n3-testnet/dryrun_deploy.py` test-runs a deploy + call on a live network for free.
