# n3-recurring-payment

Pay someone a fixed amount of GAS or any NEP-17 token **every month, week or day** from an unattended script, and **never pay a period twice**: not after a crash, a lost answer, a node that is down, or a lost state file. One Python file, standard library only; `neo-go` signs. For rent, hosting, salaries, or an agent that pays a subscription.

**Status:** ✅ Verified 2027-01-02 with `scripts/verify_recurring_payment.sh` (Python 3.13.18, NeoGo 0.125.0 private chain with live fees: the payer is killed and misled at the worst moments, and each case checks what the recipient got). One payment on TestNet, recognised on the next run and again without its state file (tx `0xb5f548717b92a9be49c840ada6b5568cad04028ed9e1c6d0ba5fbf8c517a1a7c`, NeoGo and C# nodes). Not run on MainNet. macOS and Linux only (file locks); run on macOS.

Steps: `recipes/n3-recurring-payment.md`.

## Use
Copy `payments.example.json` to `payments.json`, fill it in, then:
```bash
python3 pay.py payments.json --dry-run
```
```bash
python3 pay.py payments.json --init
```
After that, run `python3 pay.py payments.json` from cron as often as you like, hourly for example. It pays what is due and does nothing otherwise.

| Exit code | Meaning | Do |
|---|---|---|
| 0 | Everything due is paid, earlier periods included | Nothing |
| 1 | That payment needs a person: too little balance, the recipient refuses it, fee above `maxFee`, the transaction FAULTed, a period was missed, or `start`/`every` was changed | Read the line, fix it. After a FAULT: `--retry <id>`. A failed or missed period you have dealt with: `--skip <id> <date>`. It stays at 1 until then |
| 2 | Wrong usage or config | Fix it |
| 3 | Unknown: too few nodes, or sent and not in a block yet | Let it run again. **Don't pay by hand** |

Alert on 1 and 2 at once, and on 3 when it lasts longer than an hour or so.

## Settings
| Setting | Default | |
|---|---|---|
| `network`, `rpc`, `from`, `walletConfig` | | Network magic, two or more nodes **run by different operators**, the paying account, neo-go's config file (`Path` + `Password`, `chmod 600`) |
| `payments[]` | | `id` (1–32 of a–z 0–9 -), `to`, `token` (contract hash; GAS if left out), `amount` as text, `every` (`month`, `week`, `day`), `start` (date, UTC) |
| `maxFee` | `"0.05"` | Most GAS one transaction may cost in fees. A GAS transfer costs ≈ 0.002 |
| `extraNetworkFee` | `"0"` | More network fee when blocks are full (G215) |
| `validBlocks` | 20 | Lifetime of a transaction, ≈ 1 min |
| `minNodes` | 2 | Nodes that must agree on every answer (paid, FAULTed, can't be mined any more, not found). 1 only on a private chain. List three, so that one may be down |
| `waitSeconds` | 120 | How long one run waits for a block |
| `state`, `neoGo` | | Path of the state file, of neo-go |

- **The `id` is the identity of a payment.** Use each one once per account, and don't change or reuse it: a new id is a new payment. It is written on chain for everyone to read, so no names in it.
- **Don't change `start` or `every` of a running payment.** A period is known by its date, so another date would be another payment; the script refuses it, also after a lost state file (it looks one period back on chain). For a new schedule use a new `id` whose `start` is the first date that isn't paid yet, and remove the old one once its last payment is settled.
- A changed `amount` or `to` applies from the next period on.
- Monthly payments that start on the 29th, 30th or 31st fall on the last day of shorter months.

## Why a period is paid once
1. **The transaction is saved before it is signed, and the signed one before it is sent.** After a crash or an unclear answer, the next run sends the same transaction again. Its hash is the same, so it can't be mined twice. Calling `neo-go wallet nep17 transfer` again would make a new one, and both would be mined (G181, G216).
2. **A new transaction is built only when the old one can't be mined any more:** two nodes that already have its last valid block say they don't know it, and none does.
3. **Each transaction carries a reference on chain.** Its script starts with the text `rp1:<id>:<period>`, pushed and dropped, which changes nothing in the transfer. Before the first attempt of a period, the account's history and the nodes' mempools are searched for it. That is what makes a lost state file safe.
4. **`--init` waits about a minute** before it pays. A transaction sent just before the state file was lost could be on a node you don't ask; after its lifetime it is either in a block, where the search finds it, or expired.
5. **A lock file** stops two runs at once on one machine.

What it deliberately doesn't do:
- **It doesn't catch up.** Periods in which it never ran are printed as `NOT PAID` with exit code 1; pay by hand or not, then `--skip`. An attempt that had started is finished later, though.
- **It doesn't retry a FAULT.** A recipient that is a contract can pass the test run and FAULT in the block (G214); each try would cost you the fee. `--retry` asks the nodes again first and refuses unless they agree that it FAULTed.

## Limits
- **One machine.** Two machines with the same config can pay twice if they run in the same minute.
- **Don't restore an old state file from a backup.** Delete it and use `--init`: only then is the chain searched.
- More than 1,000 transfers in and out since the period began, or more than 200 waiting transactions, can't be read completely. It then reports "unknown" instead of guessing. Give the payer its own account. Somebody can cause this on purpose by sending the account many tiny transfers: that delays a period's first attempt, but it can't make it pay twice.
- **Keep only what the next few payments need in that account.** Anyone who can read the wallet config and the wallet file can spend it all.
- The paying account must be a normal single-signature one.
- To pay a **contract**, get its address with `scripts/n3_contract.py address`, never by converting the hash by hand (G71). The transfer's `data` is null; a contract that needs data there needs a change in `build`.
- A node's result counts only when the state validators have confirmed its state (G207, G209), so the nodes must answer `getstateheight`. Two nodes that are wrong in the same way can still mislead it. COZ's TestNet nodes miss history (G111), so don't use them as your only two.

## Tests
`python3 test/test_pay.py` runs offline. `scripts/verify_recurring_payment.sh` runs `test/e2e.py` on a private chain; `test/faulty-neo-go.sh` breaks neo-go on purpose. Each protection above was also removed on its own, and the tests failed each time.
