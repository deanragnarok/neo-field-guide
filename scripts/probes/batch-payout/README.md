# Batch payouts vs a hostile receiver (G189)

Last run 2026-12-13 with nccs / Neo.SmartContract.Framework 3.11.3 (.NET SDK 10), Neo-Express 3.11.3 and a NeoGo v0.124.0 privnet. `bash scripts/verify_batch_payout.sh` runs everything below.

## Contracts (probe only: never deploy on a public network)

| Folder | What it does |
|---|---|
| `Batcher` | Holds GAS for several users. `payAll(to[], amount)` pays them in one loop (push, no try); `payAllWrapped(to[], amount)` puts each transfer in `try`/`catch`; `credit(to[], amount)` + `withdraw(user)` lets each user take their own share (pull, credit cleared before the transfer). Owner-only except `withdraw`. |
| `HostileReceiver` | `onNEP17Payment` behaves by mode, set by its owner: 0 accept, 1 `throw`, 2 `ExecutionEngine.Assert(false)`, 3 `ExecutionEngine.Abort()`, 4 loop until out of GAS. |

## Probe

`batch_probe.py` runs every mode × (push, wrapped, pull) as one `invokescript` test run each, chaining `setMode`, the payout calls and four `balanceOf` reads, with the owner and two users as signers. Nothing is signed or sent.

```sh
python3 batch_probe.py <rpc> <batcher 0x…> <receiver 0x…> <owner N…> <user1 N…> <user2 N…>
```

## Results (same on the C# node and NeoGo, same gas)

| Receiver | push | push in try/catch | pull |
|---|---|---|---|
| accepts | all three paid | all three paid | user1 + user2 paid (receiver's credit waits) |
| `throw` | FAULT | **FAULT** ("An unhandled exception was thrown") | user1 + user2 paid |
| `Assert(false)` | FAULT | FAULT | user1 + user2 paid |
| `Abort()` | FAULT | FAULT | user1 + user2 paid |
| out of GAS | FAULT | FAULT | user1 + user2 paid |

The try/catch can't catch even a plain `throw`, because the receiver is called by the native GAS contract: neo v3.11.3 `ApplicationEngine.ContextUnloaded` raises `VMUnhandledException` when a context a native contract called ends with an exception (NeoGo: "context unload callback failed: unhandled exception").

`review_n3.py` on this folder reports `N3-BATCH-PAYOUT` for `payAll` and `payAllWrapped` (and the expected findings for a deliberately bad receiver).
