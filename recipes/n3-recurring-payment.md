# Recipe: pay a fixed amount every month from a script, never twice

**Goal:** a cron job (or an agent) pays an N3 address a fixed amount of GAS or another NEP-17 token per month, week or day.
**Status:** ✅ Tested 2027-01-02 with `bash scripts/verify_recurring_payment.sh` (NeoGo private chain with live fees) and one payment on TestNet.
**Tested on:** macOS arm64 · Python 3.13.18 · NeoGo 0.125.0 · TestNet through one NeoGo and two C# nodes.
**Template:** `templates/n3-recurring-payment/` (its README explains why it can't pay twice). **Read first:** G181 (unknown isn't failed), G216 (waiting transactions), G214 (test runs).

## 1. A wallet for this job only
Make a new account and put in only what the next few payments need.
```bash
neo-go wallet init -w payer.json
```
```bash
neo-go wallet create -w payer.json
```
Write `wallet-config.yml` with the two lines `Path: "/full/path/payer.json"` and `Password: "…"`, then `chmod 600 wallet-config.yml payer.json`.

## 2. Config
```bash
cp payments.example.json payments.json
```
Fill in the account, the recipient, amount and first date. Use two or more nodes from different operators (G181 lists them). For MainNet the network is 860833102; test on TestNet (894710606) first.

## 3. Look, then start
```bash
python3 pay.py payments.json --dry-run
```
Expected: `hosting 2027-01-15: would pay 2.5 of 0xd2a4… to N…, fee 0.0019… GAS`. Nothing is signed or sent.
```bash
python3 pay.py payments.json --init
```
Expected: about a minute of waiting, then `PAID, tx 0x…`. If nothing is due yet: `starts …`.

## 4. Cron
```bash
crontab -e
```
```
17 * * * * cd /home/me/payer && PATH=$PATH:/usr/local/bin python3 pay.py payments.json > last.log 2>&1 || cat last.log; cat last.log >> pay.log
```
Cron mails what is printed, so you get the whole run whenever the exit code isn't 0, **if the machine can send mail**. Test that once: rename `payments.json` for an hour and see whether a message arrives; otherwise replace `cat last.log` with your own alert. `PATH` must contain `neo-go`, or set `"neoGo"` to its full path.

## What can go wrong
- **Exit 3, unknown:** let it run again. Don't pay by hand meanwhile; that is how people pay twice.
- **`NEEDS YOU: … FAULTed`:** only the fee was spent. Find out why, then `--retry <id>`, or `--skip <id> <date>` if you paid another way.
- **`NOT PAID for …`:** the script didn't run in that period. It never catches up by itself: pay by hand if it's owed, then `--skip <id> <date>`.
- **Another day of the month, or weekly instead of monthly:** a new `id` with a `start` in the future, never an edit of `start` or `every`.
- **State file gone or damaged:** move it away and run `--init`. The payment is found on chain by its reference.
- **Blocks are full:** the transaction expires and a new one is built. Set `extraNetworkFee` (G215).
- **The computer's clock is wrong:** more than 15 minutes away from the newest block, nothing is paid.

## Costs
≈ 0.0019 GAS per GAS transfer (TestNet, 2027-01-02: 0.00192265).
