# Neo Source Map (N3 + Neo X)

Layer 1 of the Neo knowledge base: where everything lives and what state it's in.
**Checked:** 2026-11-17, from git tags/commits on each repo and the official docs. **Release check 2026-11-19** (GitHub releases API + NuGet + PyPI): devpack **3.10.2 now on NuGet**; Neo-Express still 3.10.1 (G58 fix unreleased); neo-go v0.123.0, neo3-boa 1.5.0, boa-test-constructor 0.7.0, neo-mamba 3.3.0, neow3j 3.24.2, Neo X node v0.6.2, bridge-sdk-ts v1.0.2: no change. Foundry 1.9.0 (2026-11-02). **Release check 2026-11-20:** **Foundry 1.10.0** (2026-11-19; `verify_neox.sh` passes unchanged, new `forge script --estimate`, G66). Neo core v3.10.2 (2026-10-23), devpack/NuGet 3.10.2, Neo-Express **still 3.10.1** (master has more fixes since: #982 state-cache download race, #989 repeated `Commit()`), neo-go v0.123.0, neow3j 3.24.2, Neo X node v0.6.2, bridge-sdk-ts 1.0.2, neo3-boa 1.5.0, neo-mamba 3.3.0, boa-test-constructor 0.7.0: no change. **Release check 2026-11-21:** **Neo core v3.11.2** (2026-11-20, GitHub + NuGet): implements the Huyao hardfork (TemporaryStorage, on-chain hardfork activation, interop/opcode repricing; G69) and defines Iara/Jackalope. neo-node master moved to it (#1156) but its last release is still v3.10.2. devpack/Testing still 3.10.2 (built on Neo 3.10.x), Neo-Express still 3.10.1 (master commits #989, #990 since), Foundry 1.10.0 (latest stable), neo-go v0.123.0, neow3j 3.24.2, Neo X node v0.6.2, bridge-sdk-ts 1.0.2, neo3-boa 1.5.0, neo-mamba 3.3.0, boa-test-constructor 0.7.0: no change. Public N3 RPC nodes still NeoGo 0.123.0; Huyao not scheduled. **Release check 2026-11-22:** no change anywhere (Neo 3.11.2, neo-node 3.10.2, devpack/Testing 3.10.2, Neo-Express 3.10.1, neo-go v0.123.0, neo3-boa 1.5.0, neow3j 3.24.2, Neo X node v0.6.2, bridge-sdk-ts 1.0.2, Foundry 1.10.0). NeoGo 0.123.0 privnet reports hardforks up to Gorgon only (no Huyao entry). **Release check 2026-11-23 (`git ls-remote --tags`, blobless clones, npm, PyPI; NuGet not checked, so NuGet versions are from 2026-11-22):** no new release of anything a recipe uses (Neo 3.11.2, neo-node 3.10.2, devpack 3.10.2, **Neo-Express still 3.10.1, G58 fix #836 still unreleased** (no commits since 2026-11-19), neo-go v0.123.0, neo3-boa 1.5.0, boa-test-constructor 0.7.0, neo-mamba 3.3.0, neow3j 3.24.2, Neo X node v0.6.2, bridge-sdk-ts 1.0.2, Foundry 1.10.0). Corrections to this file: **neo-vm is at v3.11.2** (tags v3.11.0–v3.11.2 all on 2026-11-17), **neon-js/neon-dapi 5.10.1** on npm (2026-07-17; no git tag), **wallet-connect-sdk-wallet-react 4.0.20** on npm (2025-09-08). Unreleased on master: devpack ~40 compiler fixes since v3.10.2 (tagged 2026-11-04), neo-go Huyao/Iara/Jackalope + Policy hardfork activation (150 commits since v0.123.0), Neo X node Amsterdam prep + geth 1.17.7 merge. Details in each row. **Release check 2026-11-24 (GitHub + NuGet + Maven):** **neow3j 3.25.0** (2026-11-23): template re-verified, breaking changes in G78. Everything else unchanged: Neo 3.11.2, devpack/Testing 3.10.2, **Neo-Express still 3.10.1** (G58 unreleased), neo-go v0.123.0, neo3-boa 1.5.0, Neo X node v0.6.2, Foundry 1.10.0 (only nightlies since). **Release check 2026-11-25 (GitHub + NuGet + PyPI + npm):** **neow3j 3.25.1** (2026-11-23 18:16 UTC; local Maven publishing + test-tools Neo-Express config fix, no API change): both Java templates run on it. Unchanged: Neo 3.11.2, devpack/Testing 3.10.2, **Neo-Express still 3.10.1** on NuGet (master has "Upgrade to .NET 11" #983 and #992 from 2026-11-24, unreleased), neo-go v0.123.0, neo3-boa 1.5.0, neo-mamba 3.3.0, Neo X node v0.6.2, Foundry 1.10.0, neon-core 5.10.1. viem is at 2.58.6 (templates tested on 2.58.4). **Release check 2026-11-26 (GitHub + NuGet + npm):** **Neo X node v0.7.0 "Undulation"** (2026-11-25): geth 1.17.10 base, dBFT `PrepareRequest` carries full tx bytes, enabled on **T4 at block 11,388,000** (`neoXPrepareRequestExtensionBlock`; T4 was at 11,292,681 on 2026-11-26 with ~5.5 s blocks → about 2026-12-01 16:30 UTC; MainNet has no height yet). Node operators must run `geth db pebble-upgrade` and, on T4, `geth init` with the new genesis. No EVM fork change (Osaka still last; genesis `blobSchedule` lost its `osaka` entry, fork times unchanged). Public RPCs still report v0.6.2. Everything else unchanged: Neo 3.11.2, devpack/Testing 3.10.2, **Neo-Express still 3.10.1** (G58 unreleased; no commits since #992 on 2026-11-24), neo-go v0.123.0, neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Foundry 1.10.0, viem 2.58.6. **Release check 2026-11-27 (GitHub + NuGet + npm + live RPC):** **Neo core v3.11.3** (2026-11-26, NuGet `Neo` 3.11.3): `CALLA`/`EQUAL`/`NOTEQUAL` on pointers compare scripts **by script hash from Huyao on** (reference identity before Huyao, as NeoGo already did; #4855 + neo-vm#621), StackItem→JSON nesting capped at depth 64 (#4857; deeper results can't be serialised, e.g. in RPC invoke results), P2P hardening (#4854, #4859). neo-node master `Neo` reference is still a CI build (`3.10.2-CI02177` = neo master ef91a1f, 2026-11-19, 4 commits before v3.11.2, Huyao included); no neo-cli 3.11 release. devpack master: ParseHex cheaper (#2369), null string concat fix (#2337), collection initializers (#2364), lambda capture diagnostic (#2347), unreleased. Unchanged: neo-node v3.10.2, devpack/Testing 3.10.2, **Neo-Express still 3.10.1** (G58 unreleased; master on .NET 11 since #983), neo-go v0.123.0 (COZ public nodes still NeoGo 0.123.0, hardforks up to Gorgon), neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0 (public MainNet/T4 RPCs still report v0.6.2; T4 at 11,306,050, fork at 11,388,000), bridge-sdk-ts 1.0.2, Foundry 1.10.0 (nightlies only), neon-core 5.10.1. viem 2.58.7. **Release check 2026-11-28 (GitHub + NuGet + npm):** **Foundry v1.10.1** (2026-11-26: fixes 1.10.0 regressions; `vm.bound` reaches every value so seeded fuzz runs shift, gas snapshots under `expectRevert` revert to 1.9.0 behaviour, `forge script --json/--args-json/--no-compile`); `verify_neox.sh` and `verify_neox_erc721.sh` re-run on it with **identical gas**. viem 2.58.8. neo-node master has an unreleased **`findstorage` change** (#1112: start key instead of index, G91). NeoGo master `pkg/interop` has `tempstorage` + `FindWithStart` (not in v0.123.0, G88). Unchanged: Neo 3.11.3, neo-node v3.10.2, devpack/Testing 3.10.2, **Neo-Express still 3.10.1** (G58 unreleased; master last commit 2026-11-27, state-service paging), neo-go v0.123.0 (master fc0a592, 2026-11-26), neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0, bridge-sdk-ts 1.0.2. **Release check 2026-11-29 (GitHub + NuGet + npm):** no new releases: Neo 3.11.3, neo-node v3.10.2, devpack/Testing 3.10.2, **Neo-Express 3.10.1 (G58 still unreleased)**, neo-go v0.123.0, neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0, bridge-sdk-ts 1.0.2, Foundry 1.10.1, viem 2.58.8. **Release check 2026-11-30 (GitHub + NuGet + npm + PyPI + live RPC):** no new releases: Neo 3.11.3, neo-node v3.10.2 (master `c989dd8`, 2026-11-27), devpack/Testing 3.10.2 (master `c152437`, 2026-11-29), **Neo-Express 3.10.1 (G58 still unreleased; master `18d163a`)**, neo-go v0.123.0 (master `fc0a592`), neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0 (T4 RPC v0.7.0, height 11,357,160; fork at 11,388,000 ≈ 2026-12-01 UTC), bridge-sdk-ts 1.0.2, Foundry 1.10.1, viem 2.58.8. neo-node master's OracleService has fixes from Aug–Nov 2026 that are **not in v3.10.2** (#1094 relative redirects + missing Content-Type, #1104 filter-error poisoning, #1149 streaming reads, #1150 case-insensitive content type; G96). **Release check 2026-11-30 (`git ls-remote --tags`, blobless clones, npm, PyPI; NuGet and Neo RPCs not checked):** no new release of anything a recipe uses: Neo 3.11.3, neo-node v3.10.2, devpack 3.10.2, **Neo-Express 3.10.1 (G58 fix #836 still unreleased; master `18d163a` 2026-11-27)**, neo-go v0.123.0, neo3-boa 1.5.0, boa-test-constructor 0.7.0, neo-mamba 3.3.0, neow3j 3.25.1, neon-js/neon-core/neon-dapi 5.10.1, neon-dappkit 1.0.0, wallet-connect wallet-react 4.0.20, Neo X node v0.7.0, bridge-sdk-ts 1.0.2 (repo unchanged since 2026-04-23), bridge contracts unchanged since 2025-11-19, Foundry 1.10.1, viem 2.58.8. Corrections and unreleased work: **neo-vm v3.11.3** tag (2026-11-25, #621 pointer comparison by script hash; master VersionPrefix 3.11.4); neo master after v3.11.3: oracle response with no designated nodes now fails verification cleanly (#4862), per-peer inventory task bound (#4864), VersionPrefix 3.11.4; neo-node master: **RestServer CORS off by default** (#1162), neo-cli `--config` protocol settings honoured (#1160), JSON-RPC non-object requests handled (#1161), dBFT fixes (#1127, #1164); devpack master: catchable out-of-range slices (#2331), `ByteString.Substring(start)` (#2372), struct value semantics (#2203); Neo X docs (`bane-labs/docs` 2026-11-24) list **ERC-8004 agent registries** (`neox-core.md` §8). Neo X v0.7.0 also excludes the PrepareRequest switch from the ForkID and lets operators remove it without a rewind (#688, in the tag). **Release check 2026-12-01 (GitHub + NuGet + npm + PyPI + live RPC):** **neo-node / neo-cli v3.11.3 released** (2026-11-30 11:18 UTC, tag `832f61d`, .NET 10, osx-arm64/x64, linux, win builds + plugin zips): on Neo 3.11.3, **schedules Huyao: MainNet 15,990,000 (≈ 2026-12-24), TestNet 21,560,000 (≈ 2026-12-03 17:00 UTC)**; includes the OracleService fixes (#1094, #1104, #1149, #1150; G96), `findstorage` start key (#1112, G91), `--config` honoured (#1160), RestServer CORS off + loopback default (#1162, #1145). `verify_neo311.sh` now builds the tag (cache keyed on the commit) and passes with gas identical to the `dfc9ab4` build. Public nodes on 2026-12-01 still Neo 3.10.2 (`seed*.neo.org`, `seed*t5`) and NeoGo 0.123.0 (COZ), no Huyao in `getversion`; **NeoGo has no Huyao release** (v0.124.0 milestone open, master configs have no Huyao height). Unchanged: Neo 3.11.3 (NuGet), devpack/Testing 3.10.2, **Neo-Express 3.10.1 (G58 still unreleased)**, neo-go v0.123.0 (master `f7904fd` 2026-11-30: oracle `AllowedContentType` sanitising #4525), neo3-boa 1.5.0, boa-test-constructor 0.7.0, neo-mamba 3.3.0, neow3j 3.25.1, neon-core 5.10.1, Neo X node v0.7.0 (T4 RPC v0.7.0 at 11,374,391; PrepareRequest fork at 11,388,000 not reached), bridge-sdk-ts 1.0.2, Foundry 1.10.1, viem 2.58.8. N3 MainNet/TestNet: **4 oracle nodes** each (`n3-services.md` §1). Neo X ERC-8004 registries have code on both networks (`neox-core.md` §8). **Release check 2026-12-02 (GitHub + NuGet + npm + live RPC; read 2026-12-01):** no new releases (Neo 3.11.3, neo-node v3.11.3, devpack/Testing 3.10.2, **Neo-Express 3.10.1, G58 still unreleased**, neo-go v0.123.0, neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0, Foundry 1.10.1, viem 2.58.8, neon-core 5.10.1). **N3 TestNet seeds `seed1t5`–`seed5t5` now run Neo 3.11.3** (Huyao@21,560,000 in `getversion`, height 21,502,761); MainNet `seed1` still 3.10.2; COZ TestNet still NeoGo 0.123.0. **Neo X T4 passed the PrepareRequest fork** (11,391,258 > 11,388,000; RPC v0.7.0); MainNet RPC still v0.6.2. The official neo-cli v3.11.3 osx-arm64 binary runs our privnet checks unchanged (G86, `NEO311_BIN=release`). **Release check 2026-12-03 (GitHub + NuGet + npm + live RPC; read 2026-12-02):** **devpack v3.11.3** (GitHub + NuGet 2026-12-02 10:04 UTC: Framework, Analyzer, Testing, Template, `neo.compiler.csharp`) and **neo-go v0.124.0** (2026-12-02 12:56 UTC: Huyao final at the C# heights, TemporaryStorage + Go wrappers, Iara/Jackalope, `findstorage` start key, security fixes). Templates/probes moved to devpack 3.11.3 and every C# script re-run; Go starter moved to neo-go 0.124.0 (the other Go scripts still default to 0.123.0, `NEOGO_MOD`). Unchanged: Neo 3.11.3, neo-node v3.11.3, **Neo-Express 3.10.1 (G58 still unreleased)**, neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0, Foundry 1.10.1 (nightlies only), viem 2.58.8, neon-core 5.10.1. N3 TestNet at 21,529,720 (Huyao 21,560,000): seeds Neo 3.11.3, COZ `testnet1` still NeoGo 0.123.0. **Release check 2026-12-04 (GitHub + NuGet + npm + live RPC; read 2026-12-03):** no new releases (Neo 3.11.3, neo-node v3.11.3, devpack v3.11.3, **Neo-Express 3.10.1 on GitHub and NuGet, G58 still unreleased**, neo-go v0.124.0, neo3-boa 1.5.0, neow3j 3.25.1, Neo X node v0.7.0, bridge-sdk-ts 1.0.2, Foundry v1.10.1, viem 2.58.8). **Neo X MainNet:** all three public RPCs now report **v0.7.0** (v0.6.2 on 2026-12-01), and `bane-main` schedules the **PrepareRequest extension on MainNet at block 8,530,000** (commit `e3b046c`, 2026-12-01, `config/genesis_mainnet.json`; **not in the v0.7.0 tag**, so it needs a node release or a master build). MainNet was at 8,487,670 with 8.93 s blocks → **≈ 2026-12-08 00:15 UTC**. N3 TestNet at 21,557,180 (Huyao 21,560,000) with 3.18 s blocks → fork ≈ 2026-12-03 17:45 UTC. **Second release check 2026-12-04** (GitHub releases): unchanged: neo/neo-node/devpack 3.11.3, **Neo-Express 3.10.1 (G58 unreleased)**, neo-go v0.124.0, neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0. New: **neofs-node v0.59.0** (2026-12-03; the KB's NeoFS runs used `neofs-aio` 0.58.0), viem 2.58.10 (templates pin 2.58.8). **Huyao went live on TestNet at block 21,560,000 = 2026-12-03 17:46:56 UTC**; COZ's public RPCs (`mainnet1`, `testnet1`, `testnet2`) now run **NeoGo 0.124.0**. **Release check 2026-12-05** (GitHub releases): unchanged: neo/neo-node/devpack 3.11.3, **Neo-Express 3.10.1 (G58 unreleased)**, neo-go v0.124.0, neo3-boa 1.5.0, neo-mamba 3.3.0, neow3j 3.25.1, Neo X node v0.7.0, bridge-sdk-ts 1.0.2, Foundry v1.10.1 (nightlies only), viem 2.58.10. NeoFS: **`neofs-aio` 0.59.0 image** (2026-12-04; `verify_neofs.sh` passes on it), neofs-sdk-go v1.0.0-rc.25, neofs-api v2.29.0, neofs-rest-gw 0.21.0, neofs-s3-gw 0.48.1. **Release check 2026-12-07 (read 2026-12-06; `git ls-remote --tags`, blobless clones, npm, PyPI; NuGet and RPCs not checked):** no new release of anything a recipe uses: Neo/neo-vm/neo-node/devpack 3.11.3, **Neo-Express 3.10.1 (G58 fix #836 still unreleased)**, neo-go v0.124.0, neo3-boa 1.5.0, boa-test-constructor 0.7.0, neo-mamba 3.3.0, neow3j 3.25.1, neon-js/neon-core/neon-dapi 5.10.1, neon-dappkit 1.0.0, wallet-connect wallet-react 4.0.20, Neo X node v0.7.0, bridge-sdk-ts 1.0.2 (repo unchanged since 2026-04-23), bridge contracts unchanged since 2025-11-19, `AxLabs/neox-bridge-devnet` `0374dec`, neofs-node v0.59.0, Foundry v1.10.1, viem 2.58.10. **Unreleased, worth knowing:** **Neo-Express master moved to Neo 3.11.3 on 2026-12-01** (#991: core + RpcServer 3.11.3, DBFT pinned 3.10.1, RPC compat shims, **rejects `Hardforks` entries after Huyao**; master targets **net11.0 / SDK 11.0.100**, `version.json` still 3.10.1), so the next release should fix G58 and bring Huyao locally. neo master after v3.11.3: `IsMultiSigContract` decodes PUSHINT8/16 as signed (#4867), Policy `AccountBlocked`/`AccountUnblocked` events (#4870, the blocked one from Iara). neo-go master: neotest `SignTx` fails on an empty signer list (#4538), NeoFS SDK rc.25. devpack master: ~20 gas/opcode optimisations and lowering fixes since v3.11.3 (#2387–#2415). Neo X `bane-main`: **v0.7.1 release cycle started** (#693), txpool filter nil-pointer fix (#696), dBFT status/node info (#691); the MainNet PrepareRequest height 8,530,000 (`e3b046c`) is still only on master. `bane-labs/docs` (2026-12-03): Geth RPC compatibility v1.16.9 → v1.17.10. **NEP-20 / NEP-33 text located** in open proposals PRs #134 / #222 (G8, G123). **Release check 2026-12-08 (read 2026-12-07; GitHub releases):** unchanged: neo/neo-node/devpack 3.11.3, **Neo-Express 3.10.1 (G58 unreleased)**, neo-go v0.124.0, neo3-boa 1.5.0, neow3j 3.25.1, Neo X node v0.7.0, bridge-sdk-ts 1.0.2, neofs-node v0.59.0; `refmap.py diff`: no changes. New section 6b (Meshline). **Release check 2026-12-09 (GitHub releases + NuGet):** **Neo-Express 3.11.3** (2026-12-08 12:45 UTC, GitHub + NuGet `Neo.Express` 3.11.3; changelog: Neo 3.11.3, .NET 11, deploy/update fee padding + FAULT reporting, `contract deploy --force` updates in place, NeoDebug, post-Huyao `Hardforks` settings rejected): every Neo-Express script re-run on it. Unchanged: neo/neo-node/devpack 3.11.3, neo-go v0.124.0, neo3-boa 1.5.0, neow3j 3.25.1, neo-mamba 3.3.0, Neo X node v0.7.0, neofs-node v0.59.0, Meshline SDK 1.8.0; `refmap.py diff`: no changes. **Release check 2026-12-11 (GitHub releases + NuGet):** **neofs-rest-gw v0.22.0** (2026-12-10, §6). Unchanged: neo/neo-node/devpack 3.11.3 (NuGet Framework 3.11.3), Neo-Express 3.11.3, neo-go v0.124.0, neo3-boa 1.5.0, neow3j 3.25.1, Neo X node v0.7.0, neofs-node v0.59.0; `refmap.py diff`: no changes. **Release check 2026-12-13 (GitHub releases + Maven):** **n3-conform v0.5.0** (2026-12-12, row below). Unchanged: neo/neo-node/devpack 3.11.3, Neo-Express 3.11.3, neo-go v0.124.0, neo3-boa 1.5.0, neow3j 3.25.1 (Maven too), Neo X node v0.7.0, neofs-node v0.59.0, neofs-rest-gw v0.22.0, neofs-s3-gw v0.49.0. devpack `master-n3` since: gas optimisations (#2473, #2474, #2502, #2503), `$"{int?}"` interpolation (#2475), unreleased. `refmap.py diff`: COZ `testnet1` has RPC sessions on again (G186); refmap rebuilt. **Release check 2026-12-14 (GitHub releases):** unchanged: neo/neo-node/devpack 3.11.3, Neo-Express 3.11.3, neo-go v0.124.0, neo3-boa 1.5.0, neow3j 3.25.1, Neo X node v0.7.0, neofs-node v0.59.0, neofs-rest-gw v0.22.0, neofs-s3-gw v0.49.0, n3-conform v0.5.0. **Unreleased:** Neo-Express master has #1012 (typed `0x` ByteArray with an odd byte count was read as base64) and #1013 (`contract run` `0x` arguments of ≤ 8 bytes were passed as integers), both merged 2026-12-09 (G190). neo PR #4903 (open, 2026-12-11): network fees computed by running every witness's verification script, removing `SignatureContractCost`/`MultiSignatureContractCost` (matters to fee code, G182, if merged). New: **neo-rs v0.25.0** (row in §1). `refmap.py diff`: no changes.
**Status key:** Active = commits in the last ~3 months · Slow = 3–12 months · Stale = over 12 months (don't trust without checking).

---

## 1. Neo N3: core protocol

| Repo | What it is | Latest | Last commit | Status |
|---|---|---|---|---|
| [neo-project/neo](https://github.com/neo-project/neo) | Core C# protocol library (ledger, native contracts, P2P, consensus) | **v3.11.3** (2026-11-26, NuGet `Neo` 3.11.3): post-Huyao pointer comparison by script hash (#4855), StackItem JSON depth ≤ 64 (#4857), P2P hardening. Huyao is implemented from v3.11.2 (2026-11-20; there is no 3.11.0/3.11.1 release; G69). Run on a neo-cli privnet 2026-11-27 (`verify_neo311.sh`) | 2026-11-26 | Active |
| [neo-project/neo-node](https://github.com/neo-project/neo-node) | neo-cli node + **plugins** (`plugins/`: ApplicationLogs, DBFTPlugin, DeferredRelay, LevelDBStore, MPTTrie, OracleService, RestServer, RocksDBStore, RpcClient, RpcServer, SQLiteWallet, SignClient, StateService, StorageDumper, TokensTracker) | **v3.11.3 release (2026-11-30, Neo 3.11.3, schedules Huyao on MainNet/TestNet; checked 2026-12-01)**. Nodes still on v3.10.2 lack Huyao and the OracleService fixes (G96). v3.11.3 includes OracleService streaming HTTPS responses with a size limit (#1149), the RestServer cyclic stack-item fix (#1157) and configurable LevelDB/RocksDB tuning (#1139, #1140) (merge commits checked against the tag 2026-12-09) | 2026-11-22 | Active |
| [neo-project/neo-vm](https://github.com/neo-project/neo-vm) | NeoVM | **v3.11.3** (2026-11-25: compare scripts and pointers by script hash, #621; v3.11.0–v3.11.2 all 2026-11-17; master `VersionPrefix` 3.11.4). Checked 2026-11-30, git tags | 2026-11-27 | Active |
| [neo-project/proposals](https://github.com/neo-project/proposals) | NEP standards | n/a | 2026-05-21 | Slow |
| [neo-project/neo-modules](https://github.com/neo-project/neo-modules) | Old plugins repo | v3.7.5 | 2024-06-12 | **Stale: plugins moved into neo-node** |
| [r3e-network/neo-rs](https://github.com/r3e-network/neo-rs) | Neo N3 full node in Rust (third-party, R3E Network) | **v0.25.0** (2026-12-13): claims Neo N3 v3.11.3 protocol and state parity (native contracts, NeoVM opcodes, syscalls, P2P) against MainNet goldens (from the release notes, not run here) | 2026-12-13 | Active; not used by any recipe. Use neo-cli or NeoGo for nodes the KB documents |

Default branch on the core repos is `master-n3`, not `master`.

**Hardforks (each one gates features, so they matter for every recipe):**
- **Faun**: active on public networks. Height: MainNet block 8,800,000, TestNet block 12,960,000. Features include the Treasury native contract and `Policy.recoverFund`.
- **Gorgon**: activated by neo-cli v3.10.1 (TestNet ~24 Jul 2026, MainNet ~1 Aug 2026). Features include the SHL/SHR fix, VM JumpTable refactor and updated crypto verification.
- Earlier forks: Aspidochelone, Basilisk, Cockatrice, Domovoi, Echidna.
- **Huyao** is implemented from **Neo v3.11.2** (2026-11-20); in 3.10.x it's an empty placeholder (G69). **Iara, Jackalope** are defined in v3.11.2 and can only be activated on-chain via `Policy.activateHardfork` (committee). Policy uses the raw names (`Iara`, not `HF_Iara`). None scheduled on MainNet/TestNet (live `getversion`, 2026-11-21). Details: `concepts/n3-core.md` hardfork table.
- Neo-CLI v3.10.0 set `MaxTransactionsPerBlock` to 200 on MainNet.

### NEP standards (from the proposals repo, master branch)
| NEP | Title | Status |
|---|---|---|
| 2 | Passphrase-protected private key | Final |
| 6 | Wallet standard | Final |
| 9 | URI scheme | Final |
| 11 | Non-fungible token | Final |
| 15 | Contract manifest | Final |
| 16 | NEF executable format | Final |
| 17 | Fungible token | Final |
| 18 | Address resolution | Accepted |
| 19 | Debug info spec | Final |
| 20 | Authentication Scheme (open PR #134, see below) | Accepted |
| 21 | dAPI for N3 (wallet ↔ dApp) | Accepted |
| 22 | Contract update function | Accepted |
| 23 | JSON-RPC error codes | Final |
| 24 | NFT royalty | Accepted |
| 25 | Contract ABI | Accepted |
| 26 / 27 | NFT / FT transfer callbacks | Final |
| 28 | Smallest unit of GAS | Final |
| 29 | Deploy/update callback | Accepted |
| 30 | Witness verification callback | Accepted |
| 31 | Contract destroy guideline | Accepted |
| 32 | Chain dump format | Accepted |
| 33 | Application Authentication URI Scheme, `neoauth://` (open PR #222, see below) | Accepted |

**Open drafts, not live (checked 2026-12-10 with `gh`; none is scheduled in a hardfork yet):**
- **Native SmartAccount standard**, `neo-project/proposals` issue #242 (opened 2026-09-17). The N3 post-quantum account design (announced by a Neo core developer, Neo News Today 2026-12-05) builds on it: accounts would switch to quantum-resistant signatures while keeping their address. Needs a hardfork.
- **Block header version 1** (leave the witness script out when the consensus is unchanged, from Iara on): NEP draft `proposals` PR #244, `neo` PR #4874, `neo-node` PR #1171 (all open, 2026-12-05/07). Matters to anyone who parses block headers (indexers, light clients, bridge relayers) once Iara is scheduled.

⚠️ **NEP-20** (wallet authentication) and **NEP-33** (dApp auth URI, `neoauth://`) are implemented by NeoLine and OneGate v2, but they **aren't in the proposals master branch**. **Located 2026-12-07:** master's README lists both as **Accepted** and links to open PRs: NEP-20 = PR #134, branch `authentication-scheme` (`nep-20.mediawiki`, head `d23eade`, 2026-04-03); NEP-33 = PR #222, branch `dapp-auth-uri-scheme` (head `66bf71d`, 2026-04-04). Implementations read: NeoLine v5.9.10 (`NeoNextClub/neoline`, NEP-20 layout since v5.9.7) and OneGate (`neoorder/OneGateApp`, `a03c17e` 2026-11-08). Details: `concepts/n3-dapp-wallets.md` §2, G8, G123.

---

## 2. Neo N3: smart contract languages

| Language | Repo | Latest | Last commit | Status | Notes |
|---|---|---|---|---|---|
| **C#** (reference) | [neo-project/neo-devpack-dotnet](https://github.com/neo-project/neo-devpack-dotnet) | **v3.11.3 (GitHub + NuGet 2026-12-02**: Framework, Compiler/`nccs`, Analyzer, Testing, Template; built on Neo 3.11; ~150 compiler fixes and gas optimisations incl. #2344 stored-integer getters (G67 fixed); template writes 3.11.3 (G25/G61 fixed); all C# `verify_*.sh` pass on it 2026-12-02). **A project on devpack 3.10.2** lacks compiler correctness fixes that are in 3.11.3: cross-class static field init order (#2315, #2320), nested try/finally and inline return unwinding (#2303, #2319, #2328), captured locals in skipped conditional lambdas (#2283), delegate ref/out writeback (#2318), `typeof(T)` in generic methods (#2324), Safe-method analysis (#2329), and **NEP-11 royalty override not cleared on burn** (#2292): move all devpack packages and the `nccs` tool to 3.11.3 together and re-run its tests | 2026-11-22 | Active | Needs **.NET SDK 10.0.400** and a .NET 10 runtime, C# 14. Components: Framework, Compiler (`nccs`), Testing, Analyzer, Disassembler, Template. Repo also has `docs/` (syntax support, diagnostics, **security**), `guidance/` (getting started, debugging, production deployment, security, performance) and `examples/` with unit tests. Best-maintained docs in the ecosystem. |
| **Go** | [nspcc-dev/neo-go](https://github.com/nspcc-dev/neo-go) | **v0.124.0 (2026-12-02)**: Huyao finalised "compatible with C# 3.11.3", heights MainNet 15,990,000 / TestNet 21,560,000 in its configs; TemporaryStorage, `FindWithStart` + Go wrappers in released `pkg/interop` (`48225b62a467`, G88); `findstorage` start is a key (G91); hardfork management in Policy from Iara. Still differs from C# on G98 (pre-Huyao) and G95 (compiler), run 2026-12-02. Privnet config has no `Hardforks` section → Huyao on at 0. **A project on v0.123.0** has no Huyao (no TemporaryStorage, old prices, `findstorage` by index): bump to v0.124.0 | 2026-11-20 | Active | Full alternative node + Go contract compiler + CLI wallet. Usually first to ship hardfork support. |
| **Java** | [neow3j/neow3j](https://github.com/neow3j/neow3j) | **3.25.1** (2026-11-23; build/test-tools fixes over 3.25.0) | 2026-11-25 | Active | Contracts + SDK. **SDK run 2026-11-25** (`templates/n3-java-sdk-client`): `sign()` fails through NeoGo nodes (G80; **`3.25.2-SNAPSHOT` fixes it for account signers**, checked 2026-12-09, hash-only signers fail, neow3j#1203; **on 3.25.2 or later, build signers from an `Account` and use stock `sign()`**), `fromNEP6Wallet` needs a default account (G81). **Verified with Gradle 9.9.2 + JDK 21 on 3.25.0, 2026-11-24** (G63, G64). Code written for 3.24 breaks on 3.25+ (G165): `StorageContext` removed (G78), `Transaction.send()` → `TransactionSubmission`, `Hash160.toString()` adds `0x`; the examples repo pins Gradle 7.6.1. **Moved from the AxLabs org**; old links break. Examples: [neow3j/neow3j-examples-java](https://github.com/neow3j/neow3j-examples-java) (2026-07-06). |
| **Python** | [CityOfZion/neo3-boa](https://github.com/CityOfZion/neo3-boa) | v1.5.0 | 2026-02-12 | Slow | Docs: dojo.coz.io/neo3/boa. Check it compiles against Faun/Gorgon features. |

## 3. Neo N3: SDKs (off-chain / dApp side)

| SDK | Repo | Latest | Last commit | Status |
|---|---|---|---|---|
| JS/TS | [CityOfZion/neon-js](https://github.com/CityOfZion/neon-js) | **5.10.1** on npm (2026-07-17; latest git tag is v5.10.0). Checked 2026-11-23 | 2026-07-17 | Slow |
| JS/TS dAPI (NEP-21 provider) | `@cityofzion/neon-dapi` (neon-js monorepo) | 5.10.1 on npm (2026-07-17), checked 2026-11-23 | July 2026 | Slow |
| JS/TS dApp kit | [CityOfZion/neon-dappkit](https://github.com/CityOfZion/neon-dappkit) | neon-dappkit v1.0.0 | 2026-01-28 | Slow |
| WalletConnect | [CityOfZion/wallet-connect-sdk](https://github.com/CityOfZion/wallet-connect-sdk) | `@cityofzion/wallet-connect-sdk-wallet-react` **4.0.20** (npm, 2025-09-08); `-sdk-core` 3.3.4, `-sdk-react` 3.3.5 (2025-05-13); `-sdk-wallet-core` 4.4.2 (2025-09-08). Checked 2026-11-23. **2026-12-07:** still the latest; core 3.3.4 pins `@walletconnect/sign-client` 2.13.0, current is **2.26.1** (2026-11-26) and works with it (npm override), against wallet-core 4.4.2 over the real relay. Neo X side: `@walletconnect/ethereum-provider` 2.26.1, `@reown/appkit` 2.0.0 (ethereum-provider still depends on 1.8.19), `@reown/walletkit` 1.7.0 | 2025-09-08 | Stale (over a year at next check) |
| Python | [CityOfZion/neo-mamba](https://github.com/CityOfZion/neo-mamba) | v3.3.0 | 2026-10-01 | Active |
| Go | neo-go (`pkg/rpcclient`, `pkg/wallet`) | v0.124.0 | 2026-12-02 | Active |
| Java | neow3j | 3.25.1 | 2026-11-25 | Active |
| C# | `RpcClient` lives in `neo-node/plugins/RpcClient` (NuGet `Neo.Network.RPC.RpcClient`) | v3.11.3 (2026-11-30) | checked 2026-12-09 | Active |
| Rust | `neo3` crate (docs.rs, has a `neo_x` module) | 1.4.0 | n/a | To evaluate |

## 4. Neo N3: dev tooling and IDE

| Tool | Where | Latest | Status | Notes |
|---|---|---|---|---|
| **Neo-Express** (`neoxp`) | [neo-project/neo-express](https://github.com/neo-project/neo-express) | **3.11.3** (GitHub + NuGet 2026-12-08, tag `1f7c2b5`; checked 2026-12-09): Neo 3.11.3 (Huyao on at 0), **`net11.0` tool** (needs the .NET 11 SDK; self-contained binaries per OS on the release page, G24), deploy padding + FAULT reporting (G58), refuses post-Huyao hardfork settings (G9). Every Neo-Express `verify_*.sh` passes on it | Active | Local private chain. Same repo also has **Neo-WorkNet** (fork MainNet/TestNet state locally), **Neo-Trace**, and the new **NeoDebug** (DAP debugger). `chain.AutoMine` setting added in 3.10.1. |
| **VS Code extensions** | neo-express repo: `extensions/neodebug-vscode`, `extentions/neo3-visual-tracker` (sic) | n/a | Active | **The VS Code tooling now lives here.** |
| Neo Blockchain Toolkit | [neo-project/neo-blockchain-toolkit](https://github.com/neo-project/neo-blockchain-toolkit) | 3.0.3 | **Stale (2023-02-07)** | Old home of the VS Code pack. Most tutorials still point here. |
| Neo Smart Contract Debugger | [neo-project/neo-debugger](https://github.com/neo-project/neo-debugger) | v1.2.10-preview | **Stale (2023-11-03)** | Replaced by NeoDebug in neo-express. |
| C# testing | `Neo.SmartContract.Testing` (devpack) | v3.11.3 (NuGet, checked 2026-12-09) | Active | Unit tests without deploying; gas snapshots; coverage. |
| IntelliJ plugin | [wozko/intellij-neo](https://github.com/wozko/intellij-neo) | n/a | Unknown | Community plugin. |
| Existing Neo MCP server | `@r3e/neo-n3-mcp` (r3e-network) | 1.7.3 docker tag | To evaluate | An agent tool for N3 RPC. Could become part of the agent's toolkit. |
| n3-conform | [apeirs/n3-conform](https://github.com/apeirs/n3-conform) | v0.5.0 (2026-12-12; checked 2026-12-13) | Evaluated, not recommended yet | Checks whether an N3 contract conforms to the NEPs it claims (manifest, bytecode paths, simulated transfers over public RPC; read-only, Python standard library only, Apache-2.0). **Assessment 2026-12-11 (source read at v0.4.0, not run here):** one maintainer, 16 commits in 6 days (2026-11-29 → 12-04), 6 tags, CI with C#/Go/Java/Python compiler gates and a monthly MainNet report workflow, no issues yet, no stars; too young to call maintained. Its behaviour probes for NEP-17 reproduced independently with `scripts/probes/nep17-conform/nep17_probe.py` (same result on MainNet id 5); its checks that `review_n3.py` lacked are now rules (G187). Not reproduced here: its bytecode walk (undeclared `Notify` events, calls outside `permissions`, `safe` methods that write, null `ASSERTMSG`) and NEP-11/NEP-24 probes. GrantShares proposal "n3-conform, Phase 1" (NNT Week in Review 30 Nov–6 Dec). **v0.5.0** (release notes, not run) adds an INFO finding `remove.try`: a reachable `REMOVE` between a `TRY` and its catch. An out-of-range `REMOVE` FAULTs past the catch today; neo-vm#618 proposes making it catchable at a future hardfork, so such a catch block would start to run (on MainNet ids 1–1000 it found one contract, TTMTokenMigration id 477, with an in-range index)

## 5. Neo N3: wallets (dApp integration targets)

| Wallet | Type | Standards | Notes |
|---|---|---|---|
| **NeoLine** ([NeoNextClub/neoline](https://github.com/NeoNextClub/neoline), tag v5.9.10, checked 2026-12-09) | Chrome extension | NEP-21 since v5.8.1 (Apr 2026) | Docs: tutorial.neoline.io (has `llms.txt`). Legacy API is `window.NEOLineN3`; the new one is the NEP-21 `IDapiProvider`. |
| **OneGate** v2 | Mobile (.NET MAUI) | NEP-20, NEP-21, NEP-33 | `neo:` / `neoauth:` deep links. |
| Neon Wallet ([CityOfZion/neon-wallet-desktop](https://github.com/CityOfZion/neon-wallet-desktop), `package.json` 3.12.0, last push 2026-12-09) | Desktop | WalletConnect | Active. The old `CityOfZion/neon-wallet` repo (last commit 2025-05-08) is superseded. |

## 6. Neo N3: NeoFS (decentralised storage)

| Repo | Latest | Last commit |
|---|---|---|
| [nspcc-dev/neofs-node](https://github.com/nspcc-dev/neofs-node) | v0.59.0 (checked 2026-12-05; `verify_neofs.sh` passes on neofs-aio 0.59.0; public TestNet storage nodes 0.59.0, MainNet 0.58.2) | 2026-12-03 |
| [nspcc-dev/neofs-sdk-go](https://github.com/nspcc-dev/neofs-sdk-go) | v1.0.0-rc.25 (checked 2026-12-05) | 2026-12 |
| [nspcc-dev/neofs-api](https://github.com/nspcc-dev/neofs-api) | v2.29.0 (checked 2026-12-05) | 2026-12-01 |
| [nspcc-dev/neofs-rest-gw](https://github.com/nspcc-dev/neofs-rest-gw) | v0.22.0 (2026-12-10; checked 2026-12-11): requests validated against the OpenAPI spec (#456), eACL body `containerId` optional/deprecated (#459), 400 instead of 500/504 for short uploads (#445); needs neofs-node 0.59.0; still no NNS container-name lookup (G177/C-16). The KB's site runs used v0.21.0; `rest.t5.fs.neo.org` still serves `by_attribute/FilePath/<sub/path>` with raw `/` on 2026-12-11 (version not exposed) | 2026-12-10 |
| [nspcc-dev/neofs-s3-gw](https://github.com/nspcc-dev/neofs-s3-gw) | v0.49.0 (2026-12-08; checked 2026-12-12, release notes only, not run): credentials can live in the `accessbox.neofs` contract (`s3-authmate issue-secret --contract-access-box`); security fixes: SSE-S3/SSE-KMS answered 422 instead of storing unencrypted (#1431), signed payload hash and `x-amz-*` headers checked (#1432), bucket-policy `Deny` that saved without denying (#1413), ±15 min clock window (#1409) | 2026-12-08 |

## 6b. Neo N3: Meshline (encrypted messaging on N3 identities)
Background and run results: `knowledge/concepts/meshline.md`.

| Repo / item | Latest (checked 2026-12-08) | Last commit |
|---|---|---|
| [meshline-network/protocol](https://github.com/meshline-network/protocol) | spec "Meshline Protocol 1.0" draft, no tags (`e293e37`) | 2026-10-26 |
| [meshline-network/sdk](https://github.com/meshline-network/sdk) | .NET `Meshline.Sdk` **1.8.0** (NuGet, released); TypeScript `@meshline/sdk` + adapters **0.1.0-alpha.8** (npm `@alpha`, 2026-11-04; G153) | 2026-11-10 (`05cba0f`) |
| [meshline-network/client](https://github.com/meshline-network/client) | `meshline` CLI **v0.3.0** (dev preview; Windows x64, Linux x64; no macOS) | 2026-10-27 |
| [meshline-network/contracts](https://github.com/meshline-network/contracts) | `MeshlineRegistry`, no tags (`fbcbdd3`; nccs 3.10.0 / Framework 3.9.1; builds byte-identical to MainNet, also on 3.11.3 with G156) | 2026-10-07 |
| MeshlineRegistry on MainNet | `0x5979ba79431672a38a18a32cdc48fd7317818b70` (id 612, updatecounter 3), fee 100 GAS, 1 active relay `relay.meshline.neo.builders`; **none on TestNet** (G155) | live 2026-12-08 |
| Relay server | **not published** | – |

## 7. Neo N3: networks

| | MainNet | TestNet (T5) |
|---|---|---|
| RPC (examples) | `https://mainnet1.neo.coz.io:443`, `https://n3seed1.ngd.network:10332`, `http://seed1.neo.org:10332` | `https://rpc.t5.n3.nspcc.ru:20331`, `https://n3seed1.ngd.network:20332`, `https://testnet1.neo.coz.io:443`, `http://seed1t5.neo.org:20332` |
| Which to use | Several, failing over on every call; full list with software and CORS: G181 (checked 2026-12-09) | same |
| Faucet | n/a | https://n3t5wish.ngd.network |
| Explorers | **to verify** (OneGate explorer, NeoTube, Dora) | **to verify** |

T4 TestNet is shut down. T5 is the only official N3 TestNet.

## 8. Neo N3: documentation sites

| Site | Source repo | Status | Use? |
|---|---|---|---|
| developers.neo.org | [neo-project/neo-dev-portal](https://github.com/neo-project/neo-dev-portal) (last 2026-07-06) | Slow | Yes, but check against devpack docs |
| docs.neo.org | [neo-project/docs](https://github.com/neo-project/docs) (last 2024-11-13) | **Stale** | Concepts only. Check versions. |
| docs.neo.org/v2 | n/a | **Neo Legacy** | **Never.** NEP-5 era, wrong VM. |
| devpack `docs/` + `guidance/` | neo-devpack-dotnet | Active | **Primary source for C#** |

---

## 9. Neo X (EVM sidechain)

Built by **Bane Labs** (NGD + NSPCC + AxLabs). All repos are in the [bane-labs](https://github.com/bane-labs) org.

| Repo | What it is | Latest | Last commit | Status |
|---|---|---|---|---|
| [bane-labs/go-ethereum](https://github.com/bane-labs/go-ethereum) | Neo X node (geth fork + dBFT + anti-MEV). Branch `bane-main`. System contracts in `contracts/solidity/`. **Fork schedule: `config/genesis_{mainnet,testnet}.json`.** Privnets: `privnet/` | **v0.7.0 "Undulation" (2026-11-25)**: geth v1.17.10 base, dBFT `PrepareRequest` extension (full tx bytes) at T4 block 11,388,000 (MainNet: block 8,530,000 on `bane-main`, commit `e3b046c`, not in a release; see below), EVM execution blacklist extended to EIP-7702 delegation (#678), Ethereum system contracts (EIP-4788/2935/7002/7251) added to privnet genesis (#668; already present on live MainNet/T4, checked 2026-11-26). Upgrade needs `geth db pebble-upgrade`; T4 nodes also `geth init` with the new genesis. EVM forks: Osaka last; no Amsterdam time. **Latest tag v0.7.0 (checked 2026-12-09).** `bane-main` has v0.7.1 work: the MainNet PrepareRequest height 8,530,000 (`e3b046c`) and a txpool filter panic fix (#696). On 2026-12-09 MainNet was at block 8,544,104 and both public MainNet RPCs reported the v0.7.0 tag build (`0e43a826`, without `e3b046c`), so whether the extension is active on MainNet depends on the consensus nodes' build: don't rely on it there yet | 2026-12-04 | Active |
| [bane-labs/docs](https://github.com/bane-labs/docs) | Source of **xdocs.ngd.network** | n/a. 2026-11-24: ERC-8004 Identity/Reputation/Validation registry addresses added to `development/networks.md` (checked 2026-11-30, git log) | 2026-12-03 (Geth RPC compatibility row → v1.17.10) | Active |
| [bane-labs/bridge-evm-contracts](https://github.com/bane-labs/bridge-evm-contracts) | Bridge, EVM side | tags per network | 2025-11-19 | Stale-ish |
| [bane-labs/bridge-neo-contracts](https://github.com/bane-labs/bridge-neo-contracts) | Bridge, N3 side | tags per network | 2025-11-19 | Stale-ish |
| [bane-labs/neox-tpke-lib](https://github.com/bane-labs/neox-tpke-lib) | TS threshold encryption for anti-MEV envelope txs | v1.0.5 | 2025-08-31 | Slow |
| [bane-labs/neox-tpke-examples](https://github.com/bane-labs/neox-tpke-examples) | Anti-MEV example dApps | v1.0.5 | 2026-05-26 | Slow |
| bane-labs/mpc, bane-labs/zk-dkg | DKG ceremony + ZK library (node internals) | n/a | n/a | Reference only |
| [AxLabs/neox-bridge-devnet](https://github.com/AxLabs/neox-bridge-devnet) | **Local N3 + Neo X private network with the native bridge** | n/a | 2026-07-02 | Active. **Key for cross-chain testing.** |
| Neo Bridge Indexer (AxLabs) | <https://indexer.xbridge.neo.org> (hosted, no public repo found 2026-12-10) | n/a | Live | Native bridge status: pause flags from contract state, relay health, message execution tracking (NNT Week in Review 30 Nov–6 Dec). Not used by the KB's scripts yet; useful to see whether a deposit/withdrawal is waiting on the relayer. |
| [AxLabs/neo-serializer-evm](https://github.com/AxLabs/neo-serializer-evm) | Solidity lib to build N3 calls on-chain (used by Oracle Gateway) | n/a | n/a | To check |

**General EVM tooling used with Neo X** (versions run 2026-11-23, `recipes/neox-foundry-erc721.md`):
| Tool | Version run | Notes |
|---|---|---|
| Foundry (forge/cast/anvil) | 1.10.1 (2026-11-26; templates re-run 2026-11-28, same gas as 1.10.0) | `forge install` needs a git repo or `--no-git`; doesn't restore from `foundry.lock` (G76). `forge script` needs both fee flags (G66) |
| forge-std | v1.17.0 | Installed by `forge init` |
| OpenZeppelin Contracts | v5.7.0 | Compiles for `osaka` with solc 0.8.38, no changes |
| viem | 2.58.4 in the templates (npm latest 2.58.8 on 2026-11-29) | Ships `neoxMainnet`/`neoxT4` but **without Multicall3** (G75). Fee estimate OK (tip 20, max 44 gwei) |

### Neo X networks (from xdocs `development/networks.md`)
| | MainNet | TestNet T4 |
|---|---|---|
| Chain ID | **47763** (0xba93) | **12227332** |
| RPC | `https://mainnet-1.rpc.banelabs.org` (also -2, -3) | `https://neoxt4seed1.ngd.network` (also 2, 3) |
| **Anti-MEV RPC** | `https://mainnet-5.rpc.banelabs.org` | `https://neoxt4seed5.ngd.network` |
| WSS | `wss://mainnet.wss1.banelabs.org` (also 2, 3) | `wss://neoxt4wss1.ngd.network` (also 2, 3) |
| Explorer | neoxscan.ngd.network, xexplorer.neo.org (Blockscout API v2 at `/api/v2/`, keyless, checked 2026-12-07; neoxscan has no API) | neoxt4scan.ngd.network, xt4scan.ngd.network |
| Bridge | xbridge.neo.org | testnet.bridge.banelabs.org |
| CCIP bridge | app.transporter.io | test.transporter.io |
| Governance | xgovernance.neo.org | testnet.governance.banelabs.org |
| Native currency | GAS (18 decimals) | GAS |
| CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | same |

**Live values** (from `scripts/check_live_params.py`, run 2026-11-17):
| | MainNet | TestNet T4 |
|---|---|---|
| Node | `Geth/…/v0.7.0-stable-0e43a826`, go1.26.0 (2026-12-09) | same |
| Block height | 8,327,511 | 11,147,520 |
| Base fee | 20 gwei | 20 gwei |
| `eth_maxPriorityFeePerGas` | 20 gwei | 20 gwei |
| `eth_gasPrice` (legacy tx) | 40 gwei | 40 gwei |
| Block gas limit | **60,000,000** | **60,000,000** |

Testnet funds: the docs say to use the N3 faucet and bridge across. BitGo's docs list `neoxwish.ngd.network` as a direct Neo X faucet (**to verify**).

### Neo X-specific features (from xdocs)
- **Anti-MEV:** envelope transactions encrypted with threshold encryption (TPKE + ZK-DKG), sent to the anti-MEV RPC. Live on MainNet since v0.4.2 (block 3,749,760, Sep 2025).
- **Fees:** base fee fixed at 20 gwei (burned) + **minimum tip 20 gwei**. Anything lower fails with `transaction underpriced`.
- **Gasless transactions:** governance-funded `GovPaymaster` sponsors ERC-4337 UserOperations, subject to Policy checks.
- **x402 (agent payments):** Permit2 + `x402ExactPermit2Proxy` settlement contract. Tools around it (Launa, onesig, Agentory): §9c.
- **Native bridge:** token bridge plus a **message bridge** (EVM→N3 and N3→EVM calls).
- **Oracles:** Supra, and the Neo Oracle Gateway (calls N3 oracles from Neo X).
- **Indexing:** The Graph (Subgraph Studio works; Network indexing isn't guaranteed).
- **System contracts** at `0x1212…` addresses: Governance, Policy, GovReward, Treasury, CommitteeMultiSig, KeyManagement, GovPaymaster. Coinbase is always `0x1212000000000000000000000000000000000003`.

---

## 9b. Game engines (checked 2026-12-08)
No maintained Neo N3 integration exists for Godot or Unity; the Neo 2-era SDKs (neo-lux, NeoGameSDK_Unity) are **Stale: Neo Legacy, don't use**. Details and links: `knowledge/concepts/game-engines.md`.
| Component | What it is | Latest | Checked | Status |
|---|---|---|---|---|
| [godotengine/godot](https://github.com/godotengine/godot) | Godot engine (.NET build for C#, standard build for GDScript/web) | **4.7.2** (2026-08-18); 4.8-rc2 2026-12-04 (requires net10.0) | 2026-12-08 | Active. C# web export not supported (PR #106125 open, G162) |
| NuGet `Neo.Network.RPC.RpcClient` | Neo's .NET RPC client + tx building (pulls `Neo` core) | **3.11.3** (2026-11-30), net10.0 only | 2026-12-08 | Active; run inside Godot 4.7.2 |
| [Nethereum](https://github.com/Nethereum/Nethereum) (`Nethereum.Web3`) | .NET EVM client | **7.1.0** (2026-11-10), netstandard2.0–net10.0 | 2026-12-08 | Active; default fee suggestion too low for Neo X (G161) |
| [reown-com/reown-dotnet](https://github.com/reown-com/reown-dotnet) (`Reown.Sign`, `Reown.Sign.Nethereum`) | WalletConnect for .NET (and Reown AppKit Unity) | **1.7.1** (2026-09-03) | 2026-12-08 | Active; not run here (needs a project ID) |
| WalletConnectSharp (`WalletConnect.Sign`) | old WalletConnect .NET | 2.4.3 (2024-09) | 2026-12-08 | **Archived**: use Reown.Sign |
| [thirdweb-dev/dotnet](https://github.com/thirdweb-dev/dotnet) | thirdweb .NET SDK ("tested in Godot .NET") | 3.1.2 (2026-01-14) | 2026-12-08 | Unclear (no push for 11 months) |
| Godot web3 plugins (GodotEthersV3/Web, godot-web3, GodotEthereum, …) | GDScript/C# EVM plugins | 2022 – 2026-03 | 2026-12-08 | **Archived or stale** |

## 9c. Agent tools on Neo X (checked 2026-12-08)
Session wallets, x402 payment gateways and ERC-8004 registration tools. Details: `knowledge/concepts/neox-agents.md`.
| Component | What it is | Latest | Checked | Status |
|---|---|---|---|---|
| [CityOfZion/onesig](https://github.com/CityOfZion/onesig) | One signature → a deterministic session wallet (viem account); `SPEC.md` v1 | **v0.2.0** (`8e1f323`, 2026-10-29); GitHub only, not on npm | 2026-12-09 | Active. Run on Anvil, T4 and in a page (G167, G168, G175) |
| [AxLabs/launa-sdks](https://github.com/AxLabs/launa-sdks) (`@launaio/sdk`, `/buyer`, `@launaio/cli`, `@launaio/mcp-server`, `@launaio/react-paywall`; Go, Python) | Launa (formerly Ax402) hosted x402 gateway: control-plane SDKs, buyer helpers, CLI, MCP | npm **0.0.7** (2026-10-13); repo `b50f5cc` (2026-12-01), tags to v0.0.6 | 2026-12-08 | Active. Buyer side run on T4 (`recipes/neox-x402-launa.md`); buyer helpers G169 |
| Launa platform (`api.launa.io/config/platform`, `/config/billing`; testnet facilitator `testnet.facilitator.launa.dev`) | Networks, tokens, fees; account-free testnet facilitator (T4 `exact`) | live | 2026-12-08 | Neo X MainNet: xGAS, USDC, WETH; T4 enabled, no token listed |
| [AxLabs/simple-agent-wallet](https://github.com/AxLabs/simple-agent-wallet) (`saw`) | Go CLI wallet for x402 payments (EVM, Solana, Hedera) + agent skill | **v0.3.1** (`829ff1b`, 2026-09-11) | 2026-12-08 | Active; no Neo X entries in code; not run here |
| [AxLabs/agentory-cli](https://github.com/AxLabs/agentory-cli) | Scaffold agent projects and register ERC-8004 identities; Neo X T4 = Agentory staging, MainNet = production | **1.4.2** (`717f7d8`, 2026-12-03); not on npm | 2026-12-09 | Active. Registration run on T4, listed on staging (G170, G171, G173, G174) |
| [x402-foundation/x402](https://github.com/x402-foundation/x402) (`@x402/*`) | The x402 protocol and SDKs | **2.33.0** | 2026-12-08 | Active; no Neo X defaults (G125) |

## 10. Gotchas found during inventory (seed for the gotchas layer)

1. **Stale VS Code guidance everywhere.** Tutorials point to the Neo Blockchain Toolkit (frozen 2023). The current debugger and tracker live in the neo-express repo.
2. **neo-modules is frozen at 3.7.5.** Node plugins are in `neo-node/plugins`.
3. **The C# devpack needs .NET 10.** Older guides say .NET 6/7/8.
4. **neow3j changed GitHub org** (AxLabs → neow3j).
5. **docs.neo.org hasn't been updated since Nov 2024**, and `/v2/` is Neo Legacy. Agents must not learn from either without checking.
6. **The Neo X docs contradict themselves on EVM version.** The node's genesis configs settle it: everything up to Osaka is active on MainNet and TestNet (checked 2026-11-18; `concepts/neox-core.md` §2, G6).
7. **Neo X min tip is 20 gwei.** Default tooling settings can produce `transaction underpriced`.
8. **NEP-20 and NEP-33 are used in production but aren't in proposals master.**
9. **Hardfork gating.** Features like the Treasury contract and Gorgon VM changes only exist past certain heights. Local Neo-Express/NeoGo configs must enable the right forks or behaviour won't match MainNet.
10. **Core repos default to `master-n3`.** Cloning `master` may give wrong or old code.

## 11. Changelog feeds (for keeping this current)
- GitHub releases: neo, neo-node, neo-devpack-dotnet, neo-express, neo-go, neow3j, neon-js, neo3-boa, bane-labs/go-ethereum, bane-labs/docs
- neo.org/blog (upgrade notices with fork heights)
- Neo News Today development section (per-release write-ups)
