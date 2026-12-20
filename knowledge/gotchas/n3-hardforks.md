# Gotchas: N3 hardforks, Huyao and NeoGo vs C# node differences

Read this when the task involves local chains, gas figures, Huyao features (TemporaryStorage, `strLen`), anything that must behave like MainNet. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G9](../gotchas.md#g9), [G69](../gotchas.md#g69), [G207](n3-nodes-rpc.md#g207) (a node not upgraded for a fork keeps answering, wrongly).

<a id="g87"></a>
### G87 · Hardforks / RPC
**Gotcha:** **`getversion` doesn't show hardforks activated through `Policy.activateHardfork`** (Iara, Jackalope and later, Neo ≥ 3.11). RpcServer builds `protocol.hardforks` from `ProtocolSettings.Hardforks`, i.e. `config.json` only. After a committee tx scheduled Iara at height 13, `getversion` at height 14+ still listed only Aspidochelone…Huyao. So "check `getversion` → `protocol.hardforks`" (the usual advice, and G69's) is only right up to Huyao.

**Fix:** For Iara and later, call `Policy.getHardforkActivationHeight("Iara")` (`0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b`; returns the height, or null if unscheduled; exists only once Huyao is active). Check both in tooling that gates features on forks.

**Confirmed:** 2026-11-27 (`verify_neo311.sh`, neo-cli master + Neo 3.11.3: `getHardforkActivationHeight` → 13, `getversion` without Iara); cause in `plugins/RpcServer/RpcServer.Node.cs` (`system.Settings.Hardforks.Select…`)

<a id="g89"></a>
### G89 · TemporaryStorage (Huyao)
**Gotcha:** **TemporaryStorage is not "10× cheaper storage".** `validTill` is an **absolute timestamp in ms** (not a TTL, not a block height), at most now + `Policy.getTemporaryStorageMaxTTL` (31,536,000,000 = 1 year). Price of a new record = `max(10 %, TTL/1 year)` × (key + value + **5 bytes**) × StoragePrice, plus ~0.00003 GAS more execution than `Storage.Put` at MainNet policy. So: every TTL up to **36.5 days costs the same** (the 10 % floor); a 1-year record costs **more** than permanent storage; at MainNet policy (StoragePrice 1000) a 4-byte key + **1-byte** value costs about the same as permanent (0.00046153 vs 0.00046809 GAS), a 100-byte value for 1 day 0.00056 vs 0.00146 GAS (−62 %); **rewriting a live key costs ~123 %** of a fresh write (each part has its own 10 % floor). Expired records disappear at once (`get` → null, `getExpiration` → 0) and are purged in the next block's PostPersist, so `renew` of an expired key fails with **`old record not found`**, not "expired". Any contract can read any contract's records (`get(hash, key)`), and anyone can via RPC (native id −12).

**Fix:** Worth it for **larger, short-lived** data (TTL ≤ 36 days; saving ≈ 0.9 × size × StoragePrice, so tiny values gain nothing) and when you want expiry without a cleanup tx. Permanent storage gives no refund on delete either. Compute `validTill` from `Runtime.Time` (block timestamp, ms). Don't overwrite a live key to "refresh" it: `renew` costs ~10 % of the record's permanent price. Never store secrets there.

**Confirmed:** 2026-11-28 (`verify_tempstorage.sh`, neo-cli master + Neo 3.11.3, Huyao at 0, genesis and MainNet policy, fees reproducible); formula from `TemporaryStorage.cs` at v3.11.3 matches every measured fee

<a id="g90"></a>
### G90 · Hardforks / deploy
**Gotcha:** **A contract that uses Huyao features deploys fine on a chain where Huyao isn't active** (MainNet until ≈ 2026-12-24; TestNet has Huyao since 2026-12-03): method tokens and syscalls aren't checked at deploy. It only fails when called: `Called Contract Does Not Exist: 0x93463501fc72d6a55ba38ead9c8b1ae91b15c2bb` (TemporaryStorage) and, for `FindWithStart`, the meaningless **`The given key was not present in the dictionary.`** (unknown syscall). A sent tx is charged up to the FAULT.

**Fix:** Before deploying, check the target has the feature: `getnativecontracts` lists `TemporaryStorage` (12 natives, not 11), or `getcontractstate 0x93463501fc72d6a55ba38ead9c8b1ae91b15c2bb` succeeds. **Not** `getversion`: it lists the configured Huyao height before it is reached (G69; G87 for later forks). Or dry-run your contract on the target for free: deploy + call in one `invokescript` (`scripts/probes/n3-testnet/dryrun_deploy.py`).

**Confirmed:** 2026-11-28 (`verify_tempstorage.sh off`: Neo 3.11.3 node with `HF_Huyao` at 100000000). **Live on MainNet 2026-12-04** (`scripts/check_tempstorage_live.sh`, free test runs): deploy of the TemporaryStorage probe HALTs (10.00035861 GAS) on `seed1.neo.org` (3.10.2) and COZ `mainnet1` (NeoGo 0.124.0); every TemporaryStorage call FAULTs with `Called Contract Does Not Exist: 0x93463501…` (C#) or `token contract 93463501… not found: key not found` (NeoGo), charged 0.00067711 GAS up to the FAULT; the same calls HALT on TestNet

<a id="g98"></a>
### G98 · RPC nodes / StdLib
**Gotcha:** **`StdLib.strLen` gives different answers on NeoGo and C# nodes on MainNet until its Huyao (≈ 2026-12-24).** TestNet has had Huyao since 2026-12-03, where C# counts code points too. NeoGo 0.123.0 (COZ's `mainnet*/testnet*.neo.coz.io`) always counts **code points** (`utf8.RuneCountInString`), C# Neo 3.10.2 (`seed*.neo.org`, and the consensus nodes) counts **text elements** until Huyao. `strLen("e\u0301")` (é as e + combining accent): **2 on NeoGo, 1 on C#**, same gas (35,099). So a test invoke on a COZ endpoint can predict a different result from what the chain executes, for any string with combining marks or emoji sequences. **neo-go v0.124.0 (2026-12-02) does not change this before Huyao:** on a NeoGo 0.124.0 privnet with Huyao at 100,000,000 `strLen("e\u0301")` = **2** (C# Huyao off: 1), at the pre-Huyao price 1,052,970 (same gas as C#); with Huyao on, NeoGo and C# both give 2 at 108,196. So once Huyao is active the answers match; before it (MainNet until ≈ 2026-12-24) NeoGo nodes of either version differ from C#.

**Fix:** Before a network's Huyao height (MainNet ≈ 2026-12-24; TestNet passed 2026-12-03) don't rely on `strLen` of non-ASCII input in contract logic (length limits, validation); use the byte length (`ByteString` length) or check on a C# node (`seed1.neo.org:10332`, `seed1t5.neo.org:20332`; past the fork only one that lists Huyao, G207). After Huyao upgraded C# nodes count code points too and the answers match (**TestNet, checked 2026-12-04**).

**Confirmed:** 2026-12-01 by read-only `invokefunction` on MainNet (`mainnet1.neo.coz.io` NeoGo 0.123.0 → 2, `seed1.neo.org` Neo 3.10.2 → 1) and TestNet (`testnet1.neo.coz.io` → 2, `seed1t5.neo.org` → 1); NeoGo source `pkg/core/native/std.go` v0.123.0 `strLen`; C# side matches G69 (3.10.2 / Huyao off → 1, Huyao on → 2, `verify_neo311.sh`). **2026-12-01:** all five TestNet seeds (`seed1t5`…`seed5t5`) run **Neo 3.11.3** and list `Huyao@21560000` in `getversion`; **1** before the fork height (as the privnet's Huyao-off chain), COZ `testnet1` (NeoGo 0.123.0) → 2. MainNet `seed1.neo.org` on 3.10.2 (`scripts/check_huyao_live.py`). **2026-12-04, after TestNet's Huyao (block 21,560,000, 2026-12-03 17:46:56 UTC):** `check_huyao_live.py` → every TestNet node (5 C# seeds on 3.11.3; COZ testnet1/testnet2 and NSPCC on NeoGo 0.124.0) returns **2** at 3,607 gas, so TestNet has no difference. MainNet has it: COZ `mainnet1` (NeoGo 0.124.0) and NSPCC `rpc10` → 2, `seed1.neo.org` (3.10.2) → 1, both 35,099 gas.

<a id="g100"></a>
### G100 · Go / Hardforks
**Gotcha:** **A NeoGo v0.124.0 privnet runs with Huyao on from block 0, so it doesn't behave like MainNet** (MainNet gets Huyao at 15,990,000, ≈ 2026-12-24). Its `config/protocol.privnet*.yml` have no `Hardforks:` list, and NeoGo then enables every fork it knows; 0.123.0 doesn't know Huyao, so a 0.123.0 privnet with the same config matches pre-Huyao MainNet. Symptoms: contract calls cost about half (Go starter mint 0.0397 instead of 0.0817 GAS at genesis policy), netfee ~40 % lower (oracle response 0.01328 instead of 0.02208), `strLen("e\u0301")` = 2, TemporaryStorage exists. Tests that pass there can fail or cost more on MainNet until its Huyao height. Neo-Express already had all forks on (G9).

**Fix:** To mimic MainNet before 2026-12-24, add under `ProtocolConfiguration:` a `Hardforks:` map with Aspidochelone…Gorgon at 0 and `Huyao: 100000000` (`getversion` still lists Huyao, with that height; the pre-Huyao prices apply, e.g. `strLen` 1,052,970 instead of 108,196). Note that NeoGo still returns `strLen` 2 before Huyao where C# returns 1 (G98). After MainNet's Huyao height the default config is the right one again.

**Confirmed:** 2026-12-02: `NEOGO_MOD=v0.124.0 verify_go_privnet.sh plain oracle` (forks list ends in Huyao; deploy 10.0318569, mint 0.03967149, oracle netfee 0.01328081 vs 10.0416406 / 0.0817204 / 0.0220765 on 0.123.0) and a probe run (gas of `strLen` 108,196 vs 1,052,970 = same as C# Huyao on/off)
