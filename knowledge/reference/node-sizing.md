# Node sizing: published figures (N3 and Neo X)

**Checked:** 2026-12-07. Figures in the first sections are **read, not measured**. Step 4, a 1-hour NeoGo TestNet sync, ran on 2026-12-08: see *Measured* below. A dump or export is compressed block data, **not** the size of a synced database: a node's database (blocks + state + indexes/plugins) is larger. Treat the numbers as lower bounds.

## N3: NGD offline packages (`https://sync.ngd.network/`, data from its `config.json`; sizes from HTTP `content-length`)
| Network | Package | Blocks | Size | Built |
|---|---|---|---|---|
| MainNet | full `chain.0.acc.zip` | 0 – 15,513,384 | **6.99 GB** (6,985,316,496 B; page says 6.51G = GiB) | 2026-12-07 |
| TestNet | full `chain.0.acc.zip` | 0 – 21,567,714 | **8.87 GB** (8,870,367,915 B; page 8.26G) | 2026-12-04 |
| both | 6 increments each (last 5k–30k blocks) | | MainNet 7–11 MB | 2026-12-07 |

Live heights the same day: MainNet 15,520,748, TestNet 21,662,243 (3 s blocks, ≈ 28,800/day). The packages are `.acc` files for neo-cli (`Import` at start); NeoGo imports them with `neo-go db restore`. Defaults relevant to a light node: `MaxTraceableBlocks` 2,102,400 (≈ 73 days at 3 s) on both networks; NeoGo `RemoveUntraceableBlocks` keeps only those, `KeepOnlyLatestState` keeps only the latest MPT state, `P2PStateExchangeExtensions` (NeoGo-only; C# nodes don't serve it) adds state sync (`docs/node-configuration.md`, v0.124.0).

## Neo X
**Requirements** (`bane-labs/go-ethereum` v0.7.0 README, same as `xdocs.ngd.network/development/run-a-neo-x-node`):
| Node | Minimum | Recommended |
|---|---|---|
| Seed (RPC) node | 2+ cores, 4 GB RAM, 200 GB free, 8 Mbit/s | 4+ cores, 16 GB+ RAM, SSD with ≥ 1 TB free, 25+ Mbit/s |
| Consensus node | 2+ cores, 16 GB RAM, 200 GB free, 8 Mbit/s | 4+ cores, 32 GB+ RAM, SSD with ≥ 1 TB free, 25+ Mbit/s |

> **These are the Neo X docs' stated minimums, not a measured size.** Neo X MainNet is ~8M blocks and its 0–8M block export is 7.51 GB, so the real database is likely far smaller than 200 GB; the figure looks like a generic headroom/archive-mode minimum. Measure before quoting a size. Noted 2026-12-08.

The documented start scripts use `--syncmode full --gcmode archive` (all historical state kept).

**Offline packages** (`https://package.banelabs.org/`, list from `/files.json`): MainNet `geth export` files, imported with `geth import`:
| File | Size | Dated |
|---|---|---|
| `mainnet-0-8000000` (full) | **7.51 GB** | 2026-10-14 |
| `mainnet-0-2000000`, `-2000001-4000000`, `-4000001-6000000`, `-6000001-8000000` | 2.07, 2.02, 1.62, 1.79 GB | 2026-03 to 2026-10 |

No T4 package is listed. Live heights 2026-12-07: MainNet 8,525,611 (`eth_blockNumber` 0x82172b), T4 11,491,569. These are RLP block exports: an archive node's state database comes on top and isn't published.

## Measured: NeoGo light node, N3 TestNet, 1 hour (2026-12-08)
**Setup:**
- **Node and machine:** NeoGo 0.124.0 on an Apple M-series Mac (macOS 27.2), syncing from P2P from genesis.
- **Config:** NeoGo's `config/protocol.testnet.yml` with `RemoveUntraceableBlocks: true` and `KeepOnlyLatestState: true` (light mode), LevelDB.
- **Ports:** own ports so nothing clashes (P2P 21333, RPC 127.0.0.1:21332, Prometheus 127.0.0.1:21112).
- **Sampling:** a watchdog sampled every 60 s (height from RPC, `du` of the DB, free disk, RSS, CPU). It was set to stop at 60 min or when free disk fell below 30 GB. **It stopped at 56 min 8 s** (free disk 29 GB).

| Measure | Value |
|---|---|
| Height reached | **2,026,045** of 21,680,309 (9.3 %) in 3,368 s |
| Sync rate | **≈ 600 blocks/s on average (≈ 2.17 M/h)**: 731/s in the first 17 min, 563/s in the last 19 min (blocks get fuller) |
| Database on disk | **8.2 GB** (`du` 8,219,100 KiB = 7.8 GiB) at 2.03 M blocks: **≈ 4.1 KB per block** |
| Memory (RSS) | 150–200 MB most of the time, **peak 409 MB** |
| CPU | **≈ 1.2 cores** on average (samples 56–151 %) |
| Free disk | 43 → 29 GB. About 8 GB of that is the node; the rest was other work on the machine during the hour |
| Log | Only `INFO bad notification` lines (≈ 5,900: old TestNet contracts whose events don't match their manifest), no errors |

**What it means:**
- **Light mode doesn't save anything in the first 2.1 M blocks.** `RemoveUntraceableBlocks` only drops blocks older than `MaxTraceableBlocks` (2,102,400), and the run stopped just before that height. So 4.1 KB/block is what a **full-history** NeoGo node stores for early TestNet. Pruning starts after that.
- **Full TestNet sync, light mode:** not measured. From the last rate (563 blocks/s) the remaining 19.65 M blocks take **at least ~10 h**, probably more, since later blocks are fuller.
- **Light mode's final size:** not measured. It is the last 2.1 M blocks plus the latest state (plus garbage until LevelDB compacts). At the early-chain 4.1 KB/block, that window alone is ≈ 9 GB; recent blocks and today's state may differ. **Plan for ≥ 20 GB free.** A full-history node would pass 80 GB at 4.1 KB/block, which suggests the NGD 8.87 GB package is far smaller than a synced DB.
- **Small enough for a laptop:** RAM and CPU are not the limit (≤ 0.4 GB, ~1 core). Disk and time are.
- **Faster start:** restore NGD's offline package with `neo-go db restore` (8.87 GB download), or use NeoGo state sync (`P2PStateExchangeExtensions`, NeoGo peers only). Neither was tried.
