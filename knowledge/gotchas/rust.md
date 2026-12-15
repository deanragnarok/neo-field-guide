# Gotchas: Rust clients (NeoRust SDK, crate `neo3`)

Read this when the task uses Rust to talk to N3 (the third-party NeoRust SDK). Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G111](n3-nodes-rpc.md#g111) (transfer history differs by node), [G181](n3-nodes-rpc.md#g181) (one node is a single point of failure), [G186](n3-nodes-rpc.md#g186) (iterator sessions), [G11](n3-protocol.md#g11) (block time).

<a id="g194"></a>
### G194 · Rust / NeoRust SDK
**Gotcha:** **NeoRust (`neo3` 7.1.1) builds only on the newest Rust, talks to one node, and caches answers by default.**
- **Rust ≥ 1.100 only** (`rust-version = "1.100"`; 1.100 is the stable release of 2026-11-25). An older toolchain refuses the crate, so install with `rustup` (Homebrew `rustup`, then `rustup default stable`).
- **One endpoint, no failover.** `Neo::testnet()` / `Neo::mainnet()` use `https://testnet1.neo.coz.io:443` / `https://mainnet1.neo.coz.io:443` only (`Network::rpc_url()`). `testnet1` is the node that leaves transfers out of `getnep17transfers` (G111) and switches iterator sessions on and off (G186). Retries go to the same node; neither `RpcClient` nor `ProductionRpcClient` takes a list of nodes.
- **Cached reads.** The high-level `Neo` client caches on by default (`SdkConfig::cache_enabled: true`); `get_balance` is cached for 10 s and refreshed only after the client's own submissions, so a payment someone else sends you shows up late. `ProductionRpcClient` caches `getblockcount` (5 s), `getnep17balances` (10 s), `getcontractstate` (60 s; a contract updated in place keeps its hash) and `getversion`. Waiting for a block or a balance change by polling those returns the old value.
- **Global config defaults are pre-Echidna:** `NeoConfig` says `milliseconds_per_block: 15000` (live: 3,000, G11). `RpcClient` uses the node's `getversion` once it has it, so this only matters before the first call or for offline work. `NEOCONFIG` is one process-wide mutable value: if you set `network` there, every client without its own expected magic signs for that network.

**Fix:**
- Install Rust with rustup; pin the crate (`neo3 = "=7.1.1"`): it had three major versions in three weeks (v4.0.0 2026-11-22 → v7.1.1 2026-12-14).
- Pass your own endpoint (`Neo::builder().endpoint(url)` or `RpcClient::new(HttpProvider::new(url)?)`), and for anything that moves money check the answer on a second node (G181); for history use a node that keeps every transfer (G111).
- Use `cache_enabled(false)` (or `RpcClient`, which doesn't cache) when you poll for a change; wait for a transaction with `getapplicationlog`/`gettransactionheight`, not a block count, and read its errors as G195 says (only "unknown" means "not yet").
- Set the expected network magic on the client (TestNet 894710606, MainNet 860833102) rather than in `NEOCONFIG`.

**Confirmed:** **Run** 2026-12-16, rustc/cargo 1.100.1 (rustup via Homebrew), `neo3` 7.1.1 from crates.io (591 crates in the lock file), read-only, TestNet: `RpcClient` against `seed1t5` (`/Neo:3.11.3/`), `rpc.t5.n3.nspcc.ru` and `testnet2.neo.coz.io` (`/NEO-GO:0.124.0/`): `getversion` parses (magic 894710606, 3,000 ms, Huyao 21,560,000 on all three, matching the SDK's TestNet preset), `get_nep17_balances` and `get_nep17_transfers_range` parse on both node types (NeoGo fee rows come back with no counterparty). `Network::TestNet.rpc_url()` printed `https://testnet1.neo.coz.io:443`. `ProductionRpcClient::get_block_count` on `seed1t5` returned 21,882,650 while a direct call already returned 21,882,651 (stale for one block). Cache flags, TTLs and `NEOCONFIG` from source at tag v7.1.1 (`86ea822`): `src/sdk/config.rs`, `src/sdk/balance.rs`, `src/neo_clients/production_client.rs` (`is_cacheable_method`, `response_ttl`), `src/neo_config/config.rs`, `src/neo_clients/rpc/rpc_client/api.rs`.
