# n3-history-export

Export an N3 account's token history for a date range to **CSV**: every NEP-17 transfer in and out, every network fee, GAS claims and GAS rewards. For bookkeeping, tax, or checking a wallet or treasury. One file, Python standard library only, **read-only** (no wallet, no key, nothing is sent).

**Status:** ✅ Verified 2026-12-27 with `scripts/verify_history_export.sh` (Python 3.13.1; TestNet and MainNet, C# nodes on Neo 3.11.6 and NeoGo 0.125.0). For accounts exported from their first transaction on, the rows add up **exactly** to `balanceOf` for every token: a 511-row TestNet account (4 tokens) and a 470-row MainNet account (NEO, GAS, bNEO).

## Use
```bash
python3 export.py N... --from 2026-07-01 --to 2026-12-31 --tz Australia/Sydney -o history.csv
```
`--network testnet` for TestNet, `--rpc url1,url2` for your own nodes. Both days are included, in the zone given (default UTC). Needs Python 3.9+ (run on 3.13.1); on Windows also `pip install tzdata`.

| Exit code | Meaning |
|---|---|
| 0 | Complete: at least two operators' nodes gave a history, one running NeoGo and one the C# node (each leaves out something the other lists), and the range is over |
| 1 | Failed, no file written |
| 3 | File written, but **not proven complete**; the reason is on stderr. A range that ends today or later always gives this |

500 rows take about 30 seconds (two or three calls per transaction).

## Columns
`time_utc`, `time_local`, `type`, `direction` (`in`, `out`, `self`), `token`, `amount`, `from`, `to`, `tx`, `block`, `event`, `token_contract`, `amount_raw`, `signed`

| `type` | What it is |
|---|---|
| `transfer` | A token contract reported a move between two accounts |
| `fee` | Network + system fee of a transaction this account sent. Also charged for a transaction that failed |
| `gas-claim` | GAS paid out for holding NEO, when NEO moves or is voted with |
| `reward` | GAS paid by a block itself (committee members, consensus nodes); has no `tx` |
| `mint`, `burn` | Tokens created for, or destroyed from, this account in a transaction |

`signed` is filled for outgoing rows: `yes` if this account signed the transaction. **`no` means a contract wrote "you paid X" without you:** don't book it, and never copy an address from it. (NEO and GAS rows are always real.) **If the address is a contract** (a treasury, vault or game), the column stays empty: a contract pays from its own code without signing, so its real payments would all say `no`. Judge its other tokens by `token_contract`.

One row per event: `tx` + `event` is unique within a type. Two equal transfers in one transaction are two rows.

**Balance check:** export from the account's first day, then for each `token_contract` add `amount_raw` where `to` is the account and subtract it where `from` is. The result is `balanceOf`. `live_check.py <address> <network> <first day>` does this.

## Why it isn't one RPC call
`getnep17transfers` looks like the answer, but its result can't be used as it is (G111):

| Trap | What this tool does |
|---|---|
| NeoGo stops at 1,000 rows and C# nodes at their `MaxResults` (default 1,000 per list), without saying so | Splits the range until an answer is below 1,000. If one block alone reaches it (anyone can flood an account with tiny transfers), reads every transaction in that block |
| C# nodes read `startTime` 0 as "7 days ago" | Never sends 0 |
| neo-node 3.11.3 and older leave out rows stamped exactly at `endTime` | Asks up to the end and drops that instant; the next range has it |
| C# nodes list no fees for blocks indexed before 3.11.6; NeoGo leaves out transfers in a contract's deploy block (G199) | Merges what all nodes list |
| Self-transfers come twice, a 0 amount comes on the wrong side | Uses the call only to find transactions, and takes the rows from `getapplicationlog` |
| Fee rows carry the block hash, not the transaction | Matches the block's fee burns to its transactions, in order |

It also skips nodes whose state the state validators haven't confirmed (G207), and stops at the last confirmed block.

## Limits
- **NEP-17 tokens only**; NFTs (NEP-11) are not exported. No prices or fiat values.
- The token name and decimals are today's. A destroyed contract shows `unknown token` with only `amount_raw`.
- **Anyone can send you a token with any name.** Go by `token_contract`. A token that calls itself GAS or NEO is marked "not the native token", and a symbol that a spreadsheet would run as a formula gets a leading `'`.
- **A row is only what the token's contract said.** A made-up token can report any transfer from or to anybody, and its `balanceOf` can return anything, so the balance check proves nothing for it. Count only contracts you know (NEO and GAS are always real), and never take a payment address from a history.
- A node set to a `MaxResults` below 1,000 can still cut its answer; the other nodes fill the gap. The defaults don't have this.
- Meant for one account and up to some tens of thousands of rows. To follow a token or many accounts all the time, use `templates/indexer-transfers`.

## Tests
```bash
python3 test_export.py
```
Offline. `live_check.py` is the read-only live check.
