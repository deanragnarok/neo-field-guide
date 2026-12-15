# NeoRust (`neo3` 7.1.1) read-only probe

Checks the third-party Rust SDK against public N3 TestNet nodes (G194). No keys, no transactions.

```sh
brew install rustup && rustup default stable   # needs Rust >= 1.100
cargo run --release -- <N3 address>            # getversion, balances, transfers on a C# and two NeoGo nodes
cargo run --release --bin cache                # default endpoint of Neo::testnet(); ProductionRpcClient getblockcount vs a direct call
```

Last run 2026-12-16 with rustc 1.100.1 (first release build ≈ 5.5 min, 591 crates): all three nodes parse; the cache probe showed one stale block count (G194).
