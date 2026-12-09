# Gotchas: N3 nodes, Neo-Express and RPC endpoints

Read this when the task involves running a node or Neo-Express, building neo-cli, calling public RPC nodes. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G15](../gotchas.md#g15), [G58](../gotchas.md#g58).

<a id="g2"></a>
### G2 · Node
**Gotcha:** `neo-modules` repo frozen at v3.7.5.

**Fix:** Plugins (RpcServer, ApplicationLogs, TokensTracker, OracleService, RpcClient…) live in `neo-project/neo-node/plugins/`.

**Confirmed:** Repo tree, 2026-11-17

<a id="g10"></a>
### G10 · Git
**Gotcha:** Core Neo repos default to `master-n3`.

**Fix:** Clone the default branch or a release tag. Don't assume `master`.

**Confirmed:** 2026-11-17

<a id="g23"></a>
### G23 · Neo-Express
**Gotcha:** `neoxp contract run --witness-scope` only accepts `None`, `CalledByEntry`, `Global`.

**Fix:** For `CustomContracts`/`WitnessRules` use an invocation file with `neoxp contract invoke`. Don't fall back to `Global`. Whichever you use, test-run first (`--results`) or check the vmstate after sending: `contract run` sends and exits 0 even when the test run FAULTs (G172).

**Confirmed:** neo-express command reference, 2026-11-17. **Re-run 2026-12-09 on Neo-Express 3.11.3:** `--witness-scope CustomContracts` → `Invalid value 'CustomContracts'. Allowed values are: None, CalledByEntry, Global`.

<a id="g172"></a>
### G172 · Neo-Express
**Gotcha:** **`neoxp contract run` (3.11.3) sends a transaction even when its own test-run FAULTs**, prints `Invocation Transaction 0x… submitted` and **exits 0**. The tx FAULTs on chain and the sender pays its system and network fee. Only `contract deploy`/`update` wait for the application log and report a FAULT (changelog 3.11.3); `contract run` doesn't (other commands not checked). A script that trusts the exit code carries on after a failed write.

**Fix:** Test-run first with `--results` (free, shows `VM State: FAULT` and the exception), or after sending read `neoxp show transaction <hash>` → `application-log.executions[0].vmstate` before going on. The KB's Neo-Express scripts check every write's app log (`checked` in `scripts/verify_n3_e2e.sh` and `scripts/neoxp_smoke.sh`). Tools that send a FAULTing transaction and charge for it: `neoxp contract run` (G172), `neoxp policy set` on Neo-Express 3.10.1 (G65), neo-mamba `facade.invoke` (G83), `neo-go contract invokefunction --force` (G112, G146). Security review §0 step 5. Security review §0 step 5 (rule `NEOXP-RUN-UNCHECKED`).

**Confirmed:** 2026-12-09, Neo-Express 3.11.3 (release binary and NuGet tool; `scripts/probes/csharp-tempstorage/run_on_neoxp.sh` prints it), C# probe deployed: `contract run TempProbe put k v 31536000001 -a alice` (TTL 1 ms over the max) → exit 0, "submitted"; `show transaction` → `FAULT`, `validTill exceeds max limit: … (Parameter 'validTill')`, sysfee charged 0.01354565 GAS (genesis policy) / 0.00045153 (MainNet policy).

<a id="g70"></a>
### G70 · N3 RPC
**Gotcha:** **Repeating an identical JSON-RPC request to the COZ public endpoints within ~2 s returns the cached first response.** `mainnet1`/`testnet1.neo.coz.io` sit behind a short-lived cache keyed on the request body (Cloudflare reports `cf-cache-status: DYNAMIC`, so it's on the origin side). A client that sends `traverseiterator` with a **fixed `id`** (e.g. always `"id": 1`) gets the first page back on every call: paging until a short page loops for ever or collects duplicates (35 TestNet candidates came back as 315). Also: `testnet2.neo.coz.io` has sessions off and returns items inline under `"iterator"` with a `"truncated"` flag; NeoGo with `SessionExpansionEnabled` returns the first 100 items inline **plus** a session for the rest.

**Fix:** **Use a new JSON-RPC `id` for every request** (any client, any method; also don't trust a repeated poll within 2 s). `templates/n3-rpc-iterator-client/iterate.py` does this and falls back to an in-VM unwrap (`invokescript`) when a page repeats. Handle the inline `iterator`/`truncated` form (plus a session id when expansion is on), always `terminatesession`, and keep page size ≤ `MaxIteratorResultItems` (100).

**Confirmed:** 2026-11-22: same TestNet session, `traverseiterator(…, 2)` with `id` 7 repeated after 0/1/2/4/8/12 s → first page at 0 and 1 s, then advances; with a fresh `id` per call it pages correctly (6 distinct pages). Patched client: `getAllCandidates` session mode = vm mode on `testnet1` (35), `mainnet1` (39) and `seed1t5` (35), same digests. **Ruled out locally** (`scripts/verify_go_privnet.sh`, NeoGo 0.123.0 single-node privnet): plain sessions, `SessionBackedByMPT`, `SessionExpansionEnabled` and both together all page 250 storage items (page 50) and a native `getContractHashes` iterator (page 1) correctly. First seen 2026-11-21 (8 identical pages on testnet1; neo-cli `seed1t5` unaffected)

<a id="g86"></a>
### G86 · Node / macOS
**Gotcha:** **Building and running neo-cli from source on a Mac fails in several ways that the README doesn't mention.** (1) The **`v3.10.2` git tag** (03174d5) pins Neo `3.10.2-CI02119`, which is gone from MyGet; NuGet resolves a later CI build and RpcServer fails with `CS7036 … IIterator.Value(out int)`. The **`v3.10.2` branch** (01afd3b, one commit later) pins Neo 3.10.2 and builds. neo-node master still references a CI build (`3.10.2-CI02177`, which is Neo master from 2026-11-19 with Huyao), not 3.11.x. (2) `dotnet publish` (SDK 11.0.100, framework-dependent or `-r osx-arm64 --self-contained`) leaves out **`System.ServiceProcess.ServiceController.dll`** (not in `neo-cli.deps.json`; neither the ASP.NET Core 10 nor 11 runtime ships it on macOS), so neo-cli dies at startup: `Could not load file or assembly 'System.ServiceProcess.ServiceController, Version=10.0.0.9'`, also on a native .NET 10.0.15 runtime. (3) With stdin not a TTY the console throws `Cannot read keys when … console input has been redirected`; `--background` avoids the console but **ignores SIGTERM** (keeps producing blocks). (4) Driving a C# node with `neo-go wallet nep17 transfer` fails with `Method not found - getnep17balances` unless the TokensTracker plugin is installed.

**Fix:** (1) Build the release **branch**, or override the `Neo` package version in `src/Neo.CLI/Neo.CLI.csproj` and `plugins/Directory.Build.props` (e.g. 3.11.3 builds unchanged on master dfc9ab4). (2) Copy `~/.nuget/packages/system.serviceprocess.servicecontroller/10.0.9/lib/net10.0/*.dll` next to `neo-cli.dll` and rename `neo-cli.deps.json` away (without deps.json the host loads every DLL in the folder); run with `DOTNET_ROLL_FORWARD=Major` on a .NET-11-only machine. Or use the official release tarball, which avoids (1) and (2) (see Confirmed). (3) Run `dotnet neo-cli.dll --background </dev/null` and stop it with `kill -9`. (4) Call `GAS.transfer` with `neo-go contract invokefunction` instead, or add TokensTracker. Plugins go in `Plugins/<Name>/<Name>.dll` + `<Name>.json`; `MemoryStore` needs no native LevelDB.

**Confirmed:** 2026-11-27, `scripts/verify_neo311.sh` (all four symptoms reproduced, workarounds used for every passing check; RpcServer `getversion`/ServiceController checked in source). **2026-12-02, official `neo-cli.v3.11.3-osx-arm64.tar.gz`** (self-contained single-file arm64 binary, ad-hoc signed, `libleveldb.dylib` + LevelDBStore included; plugins are separate zips that unpack to `Plugins/<Name>/`): starts on a Mac with only .NET 11 installed, no ServiceController error, so (1) and (2) don't apply; **(3) is unchanged** (same `ReadKey` crash without a TTY, `--background` ignores SIGTERM **and** SIGINT). `NEO311_BIN=release bash scripts/verify_neo311.sh v311-off v311-on iara` passes with results identical to the source build of tag `832f61d`, to the datoshi

<a id="g91"></a>
### G91 · N3 RPC
**Gotcha:** **`findstorage` pages differently on old and new nodes.** Neo 3.11.3 (C#) and NeoGo 0.124.0 take a **base64 start key** as the 3rd param (an exclusive cursor that must start with the prefix) and return `next` as a base64 key. An integer index (`[id, prefix, 0]`) is refused (C#: `-32602 Invalid base64-encoded bytes: 0`; NeoGo: `invalid start: illegal base64 data`). **Neo 3.10.2 nodes take an integer index** and return `next` as a number, e.g. `"50"`. MainNet still runs 3.10.2 C# seeds (`seed1.neo.org`, checked 2026-12-09) next to NeoGo 0.124.0 nodes (COZ `mainnet1`), so a client that fails over between them gets errors or wrong pages.

**Fix:** Omit the 3rd param for the first page (works everywhere). For later pages, pass back exactly the `next` you got, to the **same** node. If you have to switch nodes mid-scan, restart from the first page. Or use `invokefunction` + iterator sessions (G70) instead.

**Confirmed:** Run 2026-12-09, read-only, GAS storage (`[-6, ""]`): `seed1t5.neo.org` and `n3seed1.ngd.network` (`/Neo:3.11.3/`) and `testnet1.neo.coz.io` (`/NEO-GO:0.124.0/`) refuse `0`, return 50 results with `next` = the same base64 key, and give the same second page from it. `mainnet1.neo.coz.io` (NeoGo 0.124.0) refuses `0`. `seed1.neo.org` (`/Neo:3.10.2/`) accepts `0` and returns `next` `"50"`. Source: neo-node #1112 (base64 cursor) and NeoGo `rpcsrv/server.go`.

<a id="g93"></a>
### G93 · N3 RPC / app logs (Neo ≥ 3.11.3)
**Gotcha:** **C# nodes on Neo 3.11.3 can't return deeply nested stack items as JSON** (neo#4857, not a consensus change, so Huyao on or off). Limit: **31 nested arrays** (JSON depth 63) or **21 nested maps**; 3.10.2 and NeoGo returned 200 levels. Over it: (1) `invokefunction` HALTs but the stack entry is the **string** `"error: Stack item JSON nesting exceeds the supported depth."` instead of an item; (2) if a **notification** is that deep, the whole `invokefunction` call fails with that RPC error, so clients can't test-run or build the tx (neo-go: `Stack item JSON nesting exceeds the supported depth. (-2146233079)`); (3) in `getapplicationlog` a deep notification's `state` is the string **`"error: recursive reference"`** (a misleading message from an old catch), and a deep result stack is dropped and **`exception` is set on a HALT execution**; (4) neo-go's `--await` then reports `transaction was not accepted to chain` for a tx that HALTed. The block and the tx are fine; only the node's JSON is affected.

**Fix:** Keep return values and event payloads shallow (well under 21 levels of maps / 31 of arrays), or return a serialised `ByteString` (`StdLib.serialize`/`jsonSerialize`) and decode off chain. Indexers/clients: treat a string where a stack item is expected, or `exception` on a HALT, as "too deep for this node" rather than a FAULT; check `vmstate`.

**Confirmed:** 2026-11-29, a maintainers' probe script (binary search of the depth; real txs made deep only when `SysFee > 0` so the test run passes), neo-cli 3.10.2 vs 3.11.3 vs NeoGo 0.123.0. Source: neo v3.11.3 `StackItemExtensions.ToJson`, neo-node `ApplicationLogs/LogReader.cs`

<a id="g111"></a>
### G111 · N3 RPC / dApp history
**Gotcha:** **`getnep17transfers` answers differ by node, and one public TestNet node leaves transfers out.** (1) **NeoGo adds block-level GAS rows**: the fee each transaction burns (OnPersist) and block rewards/fee shares (PostPersist/OnPersist), with no `transferaddress` and **`txhash` = the block hash**, not a transaction (`getrawtransaction` on it: "Unknown transaction"). Shown naively they look like `(mint/burn)` rows with a tx hash that doesn't exist. **C# TokensTracker (Neo 3.11.3) doesn't list them at all.** (2) **Self-transfers** (`from == to`) come back in **both** `sent` and `received` (C# and NeoGo), and a **0-amount** self-transfer comes back **twice in `sent`** on NeoGo (its sign decides the list), so a naive list shows them twice. (3) **COZ `testnet1.neo.coz.io` (NeoGo 0.123.0) returned no transaction-level transfers at all on 2026-12-03**, only the block-level fee rows: for `<maintainer's NeoLine address>` it gave 3 fee rows and missed 3 self-transfers and a 100 GAS receipt; for `<maintainer's funding address>` it missed every transfer back to 2026-11-26. COZ `mainnet1` (same version) matched a C# MainNet seed on 3 busy addresses, and NeoGo 0.123.0 itself records all of these on a privnet, so it's that node, not the version. **Same on 2026-12-04 with `testnet1` on NeoGo 0.124.0** (it also missed a DEMO receipt sent minutes earlier, so new transfers aren't recorded either), and **COZ `testnet2` (NeoGo 0.124.0) has the same gap**. (4) Right after `--await` (or the app log) the node's transfer log can still miss the newest transfer for about a second. (5) Times in the result are UTC milliseconds; printing `toISOString()` without a zone reads as local time to the user.

**Fix:** Don't trust one node's history for anything that matters; use an indexer, or at least: de-duplicate by (tx, from, to, amount); treat rows with no counterparty whose `txhash` equals `getblockhash(blockindex)` as block-level, and find the paying transaction in that block (sender = the account, `sysfee + netfee` = the amount); read the app logs of transactions you know the account sent (fee rows, your own records) to fill transfers the node left out; label times with their zone. `templates/n3-dapp-nep17` does all of this (`historyEntries`, `transferKind`, `feeTransaction`, `formatTime` in `web/nep17.js`). For TestNet history use `https://rpc.t5.n3.nspcc.ru:20331` (NeoGo 0.124.0, complete, HTTPS, CORS) or `http://seed1t5.neo.org:20332` (C#, complete, no fee rows, plain HTTP so not from an HTTPS page) rather than COZ `testnet1`/`testnet2`. Give a page a second node too: NSPCC drops out for minutes (G181); `n3seed1`/`n3seed2.ngd.network:20332` (C#, HTTPS, CORS) have complete history without fee rows.

**Labelling times with their zone in a page:** `toLocaleString(undefined, {dateStyle, timeStyle, timeZoneName})` throws `TypeError: Invalid option` in Chromium/V8 (2026-12-07, re-checked in Node 24): `dateStyle`/`timeStyle` can't be combined with `timeZoneName`; use individual fields (`year`, `month`, `day`, `hour`, `minute`, `second`) with `timeZoneName`, or format the offset yourself as `templates/n3-dapp-nep17` does.

**Confirmed:** 2026-12-03. Live TestNet T5, same address and time range: COZ `testnet1` (NeoGo 0.123.0) vs NSPCC `rpc.t5.n3.nspcc.ru:20331` (NeoGo 0.124.0) vs `seed1t5`/`seed3t5.neo.org:20332` (Neo 3.11.3, TokensTracker); `getblock` showed each fee row's `txhash` is the block hash, with exactly one tx from the account whose `sysfee + netfee` equals the row (218085 + 37684 = 255769); NeoGo source (v0.123.0 and v0.124.0 `pkg/core/blockchain.go`: OnPersist/PostPersist results are stored with `aer.Container` = block hash; `processTokenTransfer` logs both sides of a self-transfer; `rpcsrv` puts amount ≤ 0 in `sent`). Local single-node NeoGo privnets 0.123.0 and 0.124.0 (`scripts/probes/nep17-history/selftransfer.sh`): self 1 GAS → `sent` + `received`, self 0 → twice in `sent`, normal transfers listed, fee/reward rows with block hashes; the newest transfer was missing when queried at once after `--await` and present 3 s later. COZ `testnet1` then returned HTTP 502 for a while. **Re-checked 2026-12-04**, `testnet1` up on NeoGo 0.124.0: `getnep17transfers <maintainer's NeoLine address>` for December gives the same 3 fee rows and nothing else, `testnet2` too; NSPCC gives 7 sent / 6 received, including the DEMO receipt (tx omitted) at block 21,584,094 sent by `verify_testnet_deploy.sh` minutes earlier. The page's handling checked by `scripts/verify_dapp_nep17.sh` (incl. a proxy that drops transaction-level rows like `testnet1`) and read-only against NSPCC and `seed1t5` with a real wallet's address.

<a id="g118"></a>
### G118 · N3 RPC / governance
**Gotcha:** **Listing council candidates and the committee has three traps.** (1) The `getcandidates` RPC (C# RpcServer and NeoGo) is backed by `NEO.getCandidates`, which returns **at most 256** candidates (C# `GetCandidatesInternal(...).Take(256)`, NeoGo `maxGetCandidatesRespLen = 256`), and leaves out blocked accounts. Past 256 you must page the iterator from `NEO.getAllCandidates`. (2) The `active: true` flag in `getcandidates` means **next-block validator** (7 on TestNet), **not committee member** (21). (3) The sitting committee comes from `getcommittee`. Don't work it out as "the top 21 by votes": the NEO contract recomputes the committee only when `height % committeeSize == 0` (every 21 blocks on MainNet/TestNet), so after a vote change the two can differ for up to 20 blocks.

**Fix:** For a candidate list, `getcandidates` is one call and is fine below 256. Warn (don't silently truncate) when it returns 256, or use `templates/n3-rpc-iterator-client` on `getAllCandidates` (sessions, or the in-VM unwrap where sessions are off). Mark the committee from `getcommittee`, and validators from `getnextblockvalidators` (or `active`). Sort like the contract does: votes descending, then public key ascending (TestNet has ties at 1,000,001).

**Confirmed:** **Source** 2026-12-03: neo v3.11.3 `NeoToken.cs` (`Take(256)`, `ShouldRefreshCommittee => height % committeeMembersCount == 0`), neo-node v3.11.3 `RpcServer.Blockchain.cs` (`getcandidates` = `EmitDynamicCall(NEO, "getCandidates")`, `active` = in next-block validators), neo-go v0.124.0 `native_neo.go` (`maxGetCandidatesRespLen = 256`, RPC → `GetEnrollments` → `GetCandidates`). **Live** TestNet T5 2026-12-03 (block ≈ 21,553,220): `getcandidates` on COZ `testnet1`, NSPCC and `seed2t5` = 35 candidates, 20,524,301 votes, `active` = 7; `getAllCandidates` via the iterator template on `seed1t5` = the same 35 and totals; `getcommittee` = 21 keys = the top 21 at that moment.

<a id="g128"></a>
### G128 · Neo-Express time travel
**Gotcha:** **Testing anything time-based (vesting, deadlines, auctions) on Neo-Express needs `neoxp fastfwd`, and after a jump the chain runs ahead of the wall clock.** `neoxp fastfwd <blocks> -t <d.hh:mm:ss>` (3.11.3) mints blocks and moves chain time forward by the timespan. Until the wall clock catches up, every following block is stamped **1 ms** after the previous one, so later jumps add up and short waits never pass on their own. A side effect: **`getnep17transfers` with default parameters ends at the node's wall clock**, so transfers in blocks after the jump are left out of the history (and a page built on it shows nothing new).

**Fix:** move time with `neoxp fastfwd 1 -t 30.00:00:00` (one block, +30 days), then send the time-dependent call. To read history after a jump, pass an explicit end time: `getnep17transfers [address, 0, 32503680000000]`. Unit tests don't need a chain: `Engine.PersistingBlock.Advance(TimeSpan)` (Testing 3.11.3) moves the test engine's time (NeoGo `neotest`: G122). When scripting Neo-Express, also expect `neoxp run` to ignore SIGTERM (it had to be killed), a leftover node holding port 50012 so a new one fails to bind while CLI calls reach the old one (the Neo-Express form of G124), and a RocksDB `LOCK: Resource temporarily unavailable` straight after a restart: stop it with **`neoxp stop -i <file>.neo-express`** (or SIGKILL), check the port is free, and wait about 2 s before using a new node. SIGTERM being ignored and `neoxp stop -i` working were confirmed on 3.10.1 (2026-12-07) and on 3.11.3 (2026-12-09: `kill` and `kill -INT` on a backgrounded `neoxp run` left it serving; the next chain's CLI calls reached the old node; `neoxp stop -i` stopped it). The RocksDB LOCK error was seen once only.

**Confirmed:** 2026-12-07: Neo-Express 3.10.1, `fastfwd 1 -t 30.00:00:00` moved chain time +2,592,000,565 ms, then blocks 14–47 were each +1 ms (through two more jumps) while the wall clock stayed on 2026-12-07; a claim gated on 30 days of `Runtime.Time` passed in the next block. `getnep17transfers` for the claimant: 1 entry with default parameters, 3 with end time 32503680000000. `PersistingBlock.Advance`: a 30 d − 1 ms / 30 d boundary test passes. **3.11.3, 2026-12-09:** `fastfwd 1 -t 30.00:00:00` → that block +2,592,000,739 ms, the following blocks +1 ms each.

<a id="g131"></a>
### G131 · N3 RPC batches
**Gotcha:** **C# nodes on Neo 3.11.3 refuse JSON-RPC batches of more than 10 requests**: the whole batch comes back as one error `{"code": -32600, "message": "Invalid request - Batch size exceeds the maximum of 10."}`, with `id: null`. Neo 3.10.2 nodes answered 11. A scanner that sends 50 `getblock`s per batch works on NeoGo nodes and fails on every upgraded C# seed.

**Fix:** send at most 10 requests per batch to C# nodes, or start larger and split when you get `-32600` with that message. Keep the number of parallel batches low on public nodes too.

**Confirmed:** 2026-12-07: 11 × `getblockcount` to `seed1t5.neo.org:20332` (`/Neo:3.11.3/`) → the error above; the same batch to `seed1.neo.org:10332` (`/Neo:3.10.2/`) → 11 answers.

<a id="g142"></a>
### G142 · N3 RPC / indexing
**Gotcha:** **On a NeoGo node, `getapplicationlog` of a FAULTed transaction still lists the notifications it raised before failing**, e.g. a GAS `Transfer` to a contract whose `onNEP17Payment` then threw. None of it happened. A C# node returns an empty list for the same tx (`ApplicationEngine.OnFault` sets `notifications = null`), so an indexer that skips the `vmstate` check looks right on one node type and records phantom transfers on the other.

**Fix:** Take notifications only from executions with `vmstate == "HALT"`, from every node type. NeoGo's `getblocknotifications` and its WebSocket `notification_from_execution` already return HALT executions only.

**Confirmed:** 2026-12-07 (`scripts/verify_indexer.sh`): NeoGo v0.124.0 privnet, `GAS.transfer(owner, PolicyContract, 7 GAS)` sent with `contract invokefunction --force` → FAULT `method 'onNEP17Payment' not found`, its app log has 1 `Transfer`; the indexer (HALT only) stored nothing. C# side from source: neo v3.11.3 `src/Neo/SmartContract/ApplicationEngine.cs` `OnFault` (and `ContextUnloaded` drops a caught context's notifications). NeoGo filter: `pkg/services/rpcsrv/notification_comparator.go` `processAppExecResults` (`aer.VMState == vmstate.Halt`).

<a id="g143"></a>
### G143 · N3 RPC / indexing
**Gotcha:** **Public N3 RPC nodes give an indexer only plain polling.** COZ's endpoints (NeoGo, `*.neo.coz.io`) answer the WebSocket upgrade on `/ws` with `400 Bad Request` (Cloudflare in front), and C# nodes (`seed*.neo.org`, `seed*t5`) have no WebSocket at all. NeoGo's one-call-per-block `getblocknotifications` works on COZ, but C# nodes answer `-32601 Method not found`. Also easy to miss: **GAS moves in the block triggers too**. Fees are burned in OnPersist and the validator's GAS is minted in PostPersist, and both executions have the **block hash** as their container, so `getapplicationlog(<tx hash>)` alone misses them.

**Fix:** Poll `getblockcount` and read blocks by index. Use `getblocknotifications` when the node has it, otherwise `getapplicationlog(blockHash)` plus one per tx, HALT only (G142). Fetch several blocks in parallel and commit in order; one at a time from far away managed ~2 blocks/s. Key block-trigger rows by block hash + trigger. For push notifications run your own NeoGo node (`/ws`, `subscribe block_added`) and use it only as a "new block" signal, with polling as the fallback (`event_missed`, reconnects).

**Confirmed:** 2026-12-07: probe `scripts/probes/indexing/probe-n3.mjs`: `wss://testnet1.neo.coz.io/ws` (and testnet2/mainnet1) → HTTP 400 with gorilla's `Sec-Websocket-Version: 13` header behind `Server: cloudflare`; `seed1t5.neo.org:20332/ws` → 200 JSON, no upgrade; `getblocknotifications` → COZ `/NEO-GO:0.124.0/` OK, seed1t5 `/Neo:3.11.3/` `-32601`. `templates/indexer-transfers` backfilled the same TestNet GAS ranges through both nodes with identical rows: blocks 21,659,348–21,659,647 (300 PostPersist mints) and 21,658,986–21,659,186 (204 rows: 1 tx transfer = a Neon wallet self-send `0xacdc…b861`, fee burns in OnPersist, mints in PostPersist). 500 blocks: 292 s / 216 s one at a time, 38 s / 29 s with 8 in parallel. NeoGo `/ws` subscriptions on a local privnet: `verify_indexer.sh` (transfers visible within 1 s with polling every 60 s).

<a id="g149"></a>
### G149 · N3 RPC
**Gotcha:** **RPC `invokefunction`/`invokescript` arguments of type `Hash160` take only the `0x…` hash, not an `N…` address**, on both node types: NeoGo 0.124.0 answers `Invalid params` (`can't create invocation script: param 0: expected string size of 40 got 34`), Neo 3.11.3 `Invalid value for parameter 'args'`. (Signers' `account` field is different: both nodes accept an address there.)

**Fix:** Convert the address with a library (neon-js `wallet.getScriptHashFromAddress`, the template's `addressToHash`, `scripts/n3_contract.py`'s `address_to_hash`) and pass `0x` + the display-order hash; never convert by hand (G12, G141). For balances, `getnep17balances <address>` takes the address directly.

**Confirmed:** 2026-12-07 on `rpc.t5.n3.nspcc.ru` (NeoGo 0.124.0) and `seed1t5.neo.org` (Neo 3.11.3).

<a id="g152"></a>
### G152 · NeoGo privnet
**Gotcha:** **NeoGo's 4-node docker privnet configs (`config/protocol.privnet.docker.one…four.yml`) set `MaxTimePerBlock: 20s`**, a NeoGo extension for dynamic block time: with transactions blocks come every `TimePerBlock` (1 s), with an empty mempool only every 20 s. Scripts that wait for "N more blocks" (committee refresh, finality, voter rewards) take 20× longer or time out, and a "chain stalled?" check can't tell a stall from an empty block. The single-node config doesn't set it.

**Fix:** For tests, delete the line (`sed '/MaxTimePerBlock:/d'`) when you copy the configs, or send a transaction to get a block; for a stall check wait longer than `MaxTimePerBlock`.

**Confirmed:** NeoGo v0.124.0 configs and `docs/node-configuration.md` (`MaxTimePerBlock`: "Maximum … time interval between blocks for cases when there's no transactions"); `scripts/verify_consensus4.sh` deletes it and gets 1 s blocks (2026-12-07).


<a id="g160"></a>
### G160 · N3 RPC / NEP-11
**Gotcha:** **NeoGo's `getnep11balances` can list NFTs the contract says don't exist.** On N3 TestNet both NeoGo public nodes (NSPCC `rpc.t5.n3.nspcc.ru`, COZ `testnet1`, NeoGo 0.124.0) list 9 `POKIS` tokens (`0x9778bcf3…74ca`, "Gabriel.NFTContract", updated 9 times) for the public test account `Nhfg3…`, all with `lastupdatedblock: 0`. The contract itself says otherwise on every node: `balanceOf` = 0, and `ownerOf` of a listed token id FAULTs (`invalid conversion: Null/ByteString`, no such token). The C# node (`seed1t5`, Neo 3.11.3) lists nothing. The trackers build balances from `Transfer` events, not from contract storage, so a contract whose events and storage disagree (or whose storage an update reset) shows phantom holdings.

**Fix:** To unlock anything (an in-game item, access, a discount), read ownership from the contract: `balanceOf`, `ownerOf`, or `tokensOf` + `properties`. Use `getnep11balances` only to discover candidate collections, and never trust `lastupdatedblock: 0` rows (the NEP-17 list has the same problem, with fake tokens named "GAS": G185). `templates/godot-neo-game` reads `balanceOf`/`tokensOf` and correctly reported "locked" for this account.

**Confirmed:** Live TestNet reads 2026-12-08: `getnep11balances` on NSPCC + COZ (9 tokens), seed1t5 (`[]`); `invokefunction balanceOf 0xb248508f…9eee` → `0` on all three; `ownerOf(013add73…db01)` FAULT on NSPCC. Found by `scripts/verify_godot_game_live.sh n3` (the unlock read said "locked" for a collection the tracker said was held). Why the events and storage differ wasn't investigated.

<a id="g181"></a>
### G181 · N3 RPC / public TestNet nodes
**Gotcha:** **A public N3 TestNet RPC node can refuse connections for minutes, including in the middle of a session.** NSPCC's `https://rpc.t5.n3.nspcc.ru:20331` (one NeoGo 0.124.0 node) refused TCP connections (`connect: connection refused`) three separate times over about two hours on 2026-12-09, once for several minutes; a few hours later 7 of 20 `getversion` calls were refused. Consequences: (1) a page with one RPC stops reading mid-game; (2) a script that dies on the RPC after sending a payment can't tell whether the payment went through. `n3_contract.py check-event` exited 3 on `Connection refused` after a NeoFS deposit that had succeeded; an agent reading that as "failed" pays again. (3) Re-running `neo-go wallet nep17 transfer` / `contract invokefunction` builds a **new** transaction (new nonce), so a retry after an unclear failure can pay twice. The node names don't say which network they serve: `n3seed1.ngd.network:20332` is TestNet (magic 894710606) and `:10332` is MainNet.

**Fix:** Security review §5.5 (rule `UNKNOWN-AS-FAILED`, `RPC-SINGLE-NODE`, `RESEND-ON-UNKNOWN`).
- **Give a page or script several nodes and fail over on every call, not only at start-up.** Move on when a node refuses the connection, times out, or answers 5xx or not JSON. A JSON-RPC error is the node's answer, so don't retry it elsewhere. Failover is for reads; the wallet sends. HTTPS + CORS `*` TestNet nodes for pages (checked 2026-12-09: `getversion`, `invokefunction`/`invokescript`, `getapplicationlog`, `getrawmempool`, `calculatenetworkfee`, `getnep17transfers`, CORS preflight):

  | Node | Software | Notes |
  |---|---|---|
  | `https://rpc.t5.n3.nspcc.ru:20331` | NeoGo 0.124.0 | complete history with fee rows (G111); drops out |
  | `https://n3seed1.ngd.network:20332`, `https://n3seed2.ngd.network:20332` | Neo 3.11.3 (C#) | TokensTracker history, no fee rows |
  | `https://testnet1.neo.coz.io:443`, `https://testnet2.neo.coz.io:443` | NeoGo 0.124.0 | history incomplete (G111); everything else fine |
  | `http://seed1t5.neo.org:20332` | Neo 3.11.3 | plain HTTP: scripts only, an HTTPS page can't call it |

  MainNet: `https://mainnet1.neo.coz.io:443`, `https://mainnet2.neo.coz.io:443`, `https://n3seed1.ngd.network:10332`, `https://n3seed2.ngd.network:10332` (Neo 3.10.2), `http://seed1.neo.org:10332`. Check `getversion`'s `protocol.network` before trusting a node you add.
- **`templates/n3-dapp-nep17`**: `config.rpc` takes a list; `rpcCall` fails over and keeps the node that answered.
- **After paying from a script, an unreachable node means "unknown", never "failed".** `scripts/n3_contract.py check-event` takes comma-separated RPCs, adds the known public nodes of the same network (checked by magic; `--no-backups` to turn that off), retries for `--wait` seconds (default 90), and exits **3 = outcome unknown, don't send again**. A transaction not in a block by its `ValidUntilBlock` never will be; only after that height, with the tx on no node, is a new payment safe. To retry a send safely, re-send the **same signed transaction** (same hash; a node that already has it refuses the duplicate). With `scripts/n3_multicall.py` + `neo-go wallet sign --in ctx.json` that means re-running the sign command on the same `ctx.json` (G183).

**Confirmed:** 2026-12-09. NSPCC refusals and a false check-event failure on TestNet (deposit tx `0xf793fcdb9a40eb4045a5eb875fbdd7ae7b9af349423d3631dcbd996bdd8de9a9` HALT with `Deposit`, re-checked on `n3seed1`). Later that day NSPCC refused 7 of 20 `getversion` calls (curl) while the other nodes answered every call. Each node's magic, user agent, CORS header and preflight were checked with curl; `getapplicationlog` of that deposit, `getrawmempool` and the unknown-tx error were checked on all TestNet nodes in the table; `getnep17transfers` on `n3seed1`/`n3seed2`. `scripts/tests/test_n3_contract.py` (offline and `--live`) covers a dead first node, no node reachable (exit 3, "Don't send it again") and backups joining only for the same magic. The template's failover is tested by `scripts/verify_dapp_nep17.sh`: the first node of two answers 503 mid-session and reads continue on the second.

<a id="g185"></a>
### G185 · N3 RPC / NEP-17
**Gotcha:** **NeoGo's `getnep17balances` lists fake tokens named "GAS" for every address on MainNet.** COZ `mainnet1.neo.coz.io` (NeoGo 0.124.0) answers for any account, including a brand-new unfunded one, with two rows of 100,000,000 "GAS" each, `lastupdatedblock: 0`: contract `0xb249c1c038545a9e9d223f54accd85e457e4909e` (manifest name `GAS`, symbol `GAS`) and `0x53186ae99546421509079d44a5383ed26e3bca44` (name `FakeToken2`, symbol `GAS`). Both are deployed NEP-17 contracts whose `balanceOf` returns 10¹⁶ for any address. The real GasToken is `0xd2a4cff31913016155e38e474a2c06d08be276cf` and returns 0 for the same account. The C# nodes (`seed1.neo.org` Neo 3.10.2, `n3seed1.ngd.network:10332`) list nothing for it; TestNet NeoGo nodes didn't show these. A page, agent or check that picks "GAS" from that list by symbol or name sees a fortune that isn't there; one that treats "any balance" as "funded" refuses every account.

**Fix:** Identify tokens **by contract hash only**, never by symbol or name: GAS is `0xd2a4cff3…cf`, NEO `0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5`. For a balance you act on, call the token's own `balanceOf` (`invokefunction`), as G160 says for NFTs; use `getnep17balances` only to discover candidate tokens, and drop rows with `lastupdatedblock: 0`. The Meshline test loader (`templates/n3-dapp-meshline-chat/test/wallet-config.mjs`) checks "unfunded" with native GAS and NEO `balanceOf` for this reason. Security review §5.5 (rule `NEP17-BY-SYMBOL`).

**Confirmed:** Live MainNet reads 2026-12-09: `getnep17balances` on `mainnet1.neo.coz.io` for two new, never-funded accounts and for an unrelated funded one → the same two fake rows; `getcontractstate` of both hashes (names `GAS`/`FakeToken2`, NEP-17, update counter 0); `invokefunction balanceOf` → 10000000000000000 on both fakes, 0 on GasToken; `seed1.neo.org` and `n3seed1.ngd.network:10332` → `[]`; TestNet `testnet1.neo.coz.io` → `[]`. Found when an "unfunded" guard that trusted `getnep17balances` refused an empty account.
