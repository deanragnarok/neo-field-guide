# Recipe: expiring data with TemporaryStorage (Neo 3.11 / Huyao) from a Go contract

**Status:** ✅ §1–§4 run literally on **2026-12-12** (macOS arm64, Go 1.27.4): node from `n3-neocli-311-privnet.md` §2–§5 (neo-node **v3.11.3** tag, Huyao at 0), neo-go **v0.124.0** with its interop pin `48225b62a467`. 416-byte NEF, SHA-1 of NEF and manifest `d33a8318…` / `4ded98e0…`, contract `f8bd4641…e316`; every §4 result as written (`hello`, 13-digit expiry, `not owner` FAULT, `s3` null after 8 s, extend/close then null). `bash scripts/verify_tempstorage.sh` covers much more (fees by TTL at genesis and MainNet policy, expiry cleanup, limits, cross-contract reads, `FindWithStart`, behaviour before Huyao).
**Task it answers:** "build me a contract that keeps short-lived per-user data (sessions, quotes, challenges) that disappears on its own."
**TestNet: live since block 21,560,000 (2026-12-03 17:46:56 UTC);** the native contract is deployed there and `Policy.getTemporaryStorageMaxTTL` reads 31,536,000,000 (checked 2026-12-04 on C# and NeoGo nodes; this recipe's contract has not been deployed to TestNet). **MainNet: live since block 15,990,000 (2026-12-24 17:50:05 UTC)**, test runs there cost the same as on TestNet (checked 2026-12-25; this recipe's contract has not been deployed to MainNet). Neo-Express 3.11.3 and devpack Testing 3.11.3 have it; a project on Neo-Express 3.10.1 doesn't (bump it, G9).

## What TemporaryStorage is (checked against `TemporaryStorage.cs` at v3.11.3 and run)
- Native contract `0x93463501fc72d6a55ba38ead9c8b1ae91b15c2bb` (id −12), only once Huyao is active.
- Methods (all scoped to the **calling contract**): `put(key, value, validTill)`, `get(key)`, `getExpiration(key)`, `renew(key, validTill)`, `delete(key)`, `find(prefix, options)`. `get`, `getExpiration` and `find` also take a contract hash first, so **any contract can read any contract's records**.
- `validTill` is an **absolute block timestamp in milliseconds** (use `Runtime.Time` + TTL), at most now + `Policy.getTemporaryStorageMaxTTL()` (31,536,000,000 ms = 1 year). Past or too far → FAULT (`validTill has already expired` / `validTill exceeds max limit`).
- Expired records are invisible at once (`get` → null, `getExpiration` → 0, `find` skips them) and are purged in the next block's PostPersist (up to 10,000 per block). `renew` of an expired key fails with **`old record is expired`** until the purge and with **`old record not found`** after it (`TemporaryStorage.cs` v3.11.3 lines 265/268; both seen in the C# probe below, 2026-12-03).
- **Don't store here** (a record vanishes at `validTill` with no event or callback; reasoned from that, not run):
  - balances, deposits, escrow, ownership: when the record goes, the tokens stay in the contract with no owner on record;
  - a pause, a lock or a block list: when it expires, the contract reads "not paused";
  - a used nonce, unless its `validTill` is at or after the last moment the signature is accepted and the contract checks that deadline itself. Otherwise the signature works again once the nonce is gone.

  Fine: sessions, quotes, challenges and caches, where a missing record means "refuse, start again".
- Key ≤ 64 bytes, value ≤ 65,535 bytes (same as `Storage.Put`).
- **Price (G89):** `max(10 %, TTL / 1 year) × (key + value + 5) × StoragePrice` on top of execution. Any TTL up to 36.5 days costs the same; 1 year costs a bit more than permanent storage.

| Write (4-byte key) | Genesis policy (fee factor 30, 100,000/byte) | MainNet policy (factor 1, 1,000/byte) |
|---|---|---|
| `Storage.Put`, 100-byte value | 0.11654 GAS | 0.00146 GAS |
| temp, 100 bytes, 1 min … 30 days | 0.02445 | 0.00056 (1 day) |
| temp, 100 bytes, 73 days | 0.03535 | |
| temp, 100 bytes, 365 days | 0.12255 | 0.00154 |
| temp, 100 bytes, rewrite of a live key | 0.02695 | |
| `Storage.Put`, 1-byte value | 0.01754 | 0.00047 |
| temp, 1 byte, 1 min / 1 day | 0.01455 | 0.00046 |
| `renew` (1-byte value, to 1 day) | 0.01464 | |

(sysfee of the whole tx through a Go probe contract, `verify_tempstorage.sh` §3/§7b.)

## 1. Prerequisites
A Neo 3.11 privnet with Huyao at 0, running and funded: `recipes/n3-neocli-311-privnet.md` §2–§5 (node in `/tmp/neocli-recipe`, wallet config `/tmp/neocli-recipe/wc.yml`, deployer `Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn` funded with 1000 GAS). Go and neo-go v0.124.0 installed (`n3-go-contract-setup.md`).

## 2. Project with the Huyao interop package
neo-go v0.124.0's interop has the `tempstorage` package (v0.123.0's didn't, G88). Pin the v0.124.0 interop commit; plain `go get …/interop` (latest) would pin master instead.
```bash
mkdir -p /tmp/ts-recipe && cd /tmp/ts-recipe && go mod init sessions
```
```bash
go get github.com/nspcc-dev/neo-go/pkg/interop@48225b62a467
```
`sessions.go`:
```go
package sessions

import (
	"github.com/nspcc-dev/neo-go/pkg/interop"
	"github.com/nspcc-dev/neo-go/pkg/interop/native/tempstorage"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
)

func key(owner interop.Hash160, id []byte) []byte {
	return append([]byte(owner), id...) // 20 + len(id) bytes, max 64
}

// Open stores data under (owner, id) until now + ttlMs and returns validTill (ms).
func Open(owner interop.Hash160, id, data []byte, ttlMs int) int {
	if !runtime.CheckWitness(owner) {
		panic("not owner")
	}
	validTill := runtime.GetTime() + ttlMs
	tempstorage.Put(key(owner, id), data, validTill)
	return validTill
}

// Get returns the data, or null once it has expired.
func Get(owner interop.Hash160, id []byte) []byte {
	return tempstorage.Get(key(owner, id))
}

// Expires returns validTill (ms), or 0 if missing or expired.
func Expires(owner interop.Hash160, id []byte) int {
	return tempstorage.GetExpiration(key(owner, id))
}

// Extend moves validTill to now + ttlMs (cheaper than writing the data again).
func Extend(owner interop.Hash160, id []byte, ttlMs int) int {
	if !runtime.CheckWitness(owner) {
		panic("not owner")
	}
	validTill := runtime.GetTime() + ttlMs
	tempstorage.Renew(key(owner, id), validTill)
	return validTill
}

// Close deletes the session.
func Close(owner interop.Hash160, id []byte) {
	if !runtime.CheckWitness(owner) {
		panic("not owner")
	}
	tempstorage.Delete(key(owner, id))
}
```
`sessions.yml` (hash **without** `0x`, G88; only the methods used):
```yaml
name: "Sessions"
safemethods: ["get", "expires"]
permissions:
  - hash: 93463501fc72d6a55ba38ead9c8b1ae91b15c2bb
    methods: ["put", "get", "getExpiration", "renew", "delete"]
```

## 3. Compile and deploy
```bash
neo-go contract compile -i sessions.go -c sessions.yml -o sessions.nef -m sessions.manifest.json
```
416-byte NEF.
```bash
neo-go contract deploy -r http://127.0.0.1:10332 --wallet-config /tmp/neocli-recipe/wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn -i sessions.nef -m sessions.manifest.json --force --await
```
Expect `VMState: HALT` and `Contract: f8bd4641da45d7597691be3f19a7fbef3b95e316` (same sender + NEF + name gives the same hash).

## 4. Use it
```bash
neo-go contract invokefunction -r http://127.0.0.1:10332 --wallet-config /tmp/neocli-recipe/wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --force --await 0xf8bd4641da45d7597691be3f19a7fbef3b95e316 open hash160:Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn string:s1 string:hello 20000 -- Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn:CalledByEntry
```
```bash
neo-go contract testinvokefunction -r http://127.0.0.1:10332 0xf8bd4641da45d7597691be3f19a7fbef3b95e316 get hash160:Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn string:s1
```
Returns `aGVsbG8=` (`hello`). `expires` returns a 13-digit ms timestamp. Passing an address to `hash160:` avoids the `0x` trap.
- Signed by another account (`-a NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP`), `open` FAULTs with `not owner`. With `--force` neo-go still **sends** it and you pay for the FAULT; leave `--force` out in real use.
- Open `s3` with `5000` ms, wait ~8 s: `get … string:s3` returns `{"type":"Any"}` (null).
- `extend … string:s1 86400000` HALTs; `close … string:s1` HALTs and `get` then returns null.

## 5. Stop
The node's PID file from `n3-neocli-311-privnet.md` §4 (don't `pkill` by name: that stops every neo-cli on the machine):
```bash
kill -9 "$(cat /tmp/neocli-recipe/node.pid)"
```

## From C# (devpack 3.11.3: unit tests and Neo-Express 3.11.3)
**Run 2026-12-03:** `scripts/probes/csharp-tempstorage` (contract + MSTest), devpack/Testing **3.11.3**, .NET SDK 11 with `DOTNET_ROLL_FORWARD=Major` (G24), tests pass:
```bash
cd scripts/probes/csharp-tempstorage && DOTNET_ROLL_FORWARD=Major dotnet test TempProbe.slnx -m:1
```
- API (`Neo.SmartContract.Framework.Native.TemporaryStorage`): `Put(ByteString key, ByteString value, ulong validTill)`, `Get(key)` / `Get(UInt160 owner, key)`, `GetExpiration(key)` / `GetExpiration(owner, key)`, `Renew(key, ulong validTill)`, `Delete(key)`, `Find(prefix, FindOptions)` / `Find(owner, prefix, FindOptions)`; `Policy.GetTemporaryStorageMaxTTL()`; `Storage.FindWithStart(prefix, start, FindOptions)` (also with a `StorageContext`). Write `validTill` as `Runtime.Time + ttlMs`. Methods that return `GetExpiration`/`GetTemporaryStorageMaxTTL` as `object` come back as `Any` in the manifest and as a `StackItem` in the generated test wrapper; call `.GetInteger()`.
- **Time in tests:** `engine.PersistingBlock.Advance(TimeSpan)` moves `Runtime.Time` without a block, and the record is invisible at once. `engine.PersistingBlock.Persist()` runs PostPersist, which purges it. Fault messages are three exceptions deep (`TestException` → invocation → `InvalidOperationException`/`ArgumentOutOfRangeException`); walk `InnerException` to read `validTill has already expired: <validTill> vs <now>` / `validTill exceeds max limit: … vs …`.
- Same behaviour as the Go run: per-contract scope (a second deployment reads A's record only via `Get(A.Hash, key)`), exactly the max TTL is accepted, `Delete` of a missing key doesn't FAULT, `Find` skips expired records.
- **`FindWithStart(prefix, "", Backwards)` returns nothing:** it walks down from `prefix` itself. To list every key newest-first, start above them (e.g. `0xff`), or use `Storage.Find(prefix, Backwards)`. A missing `start` begins at the next key in the chosen direction (`"35"` → `4,5` forwards, `3,2,1` backwards).
- Fees in the test engine (Huyao on, genesis policy), 100-byte value, whole call: temp 1 day **0.02424628 GAS**, temp 365 days 0.12054630, `Storage.Put` 0.11453754 (the neo-cli table above: 0.02445 / 0.12255 / 0.11654, with a different contract). **On a node (Neo-Express 3.11.3, 2026-12-09):** the same probe deployed with `neoxp contract deploy … --gas 0` and called with `neoxp contract run`: genesis policy temp 1 day **0.02494628**, 365 days 0.12754630, `Storage.Put` 0.12153754 (each exactly 0.0007 GAS above the test engine: the transaction's own script); **MainNet policy** (`policy sync MainNet`, Huyao on) temp 1 day **0.00056555**, 365 days 0.00159155, `Storage.Put` 0.00150792. `maxTtl` 31,536,000,000; TTL max + 1 ms → FAULT `validTill exceeds max limit` (but `contract run` still sends it and exits 0, G172); after `neoxp fastfwd 1 -t 2.00:00:00` the 1-day record reads `null` and `findKeys` lists only the 365-day keys. Re-run: `bash scripts/probes/csharp-tempstorage/run_on_neoxp.sh` (the NuGet tool and the release binary give identical fees).

## On live networks (free test runs, no deploy)
`bash scripts/check_tempstorage_live.sh` compiles the probe contract (`scripts/probes/go-tempstorage`), and on each node sends `invokescript` test runs that **deploy it and call it inside the same script** (`scripts/probes/n3-testnet/dryrun_deploy.py`; nothing signed or sent, no wallet; the n3-account address is only named as signer). Gas is shown over a deploy-only run, so it is the whole call through the probe contract.

**Run 2026-12-25 on MainNet** (`seed1.neo.org` Neo 3.11.6, COZ `mainnet1` NeoGo 0.125.0) **and 2026-12-04 on TestNet** (NSPCC NeoGo 0.124.0, `seed1t5` Neo 3.11.3): identical figures on all four. The last column is what a chain without Huyao does, seen on MainNet before its fork (2026-12-04):

| Call (4-byte key) | MainNet and TestNet (Huyao) | Without Huyao |
|---|---|---|
| `Storage.Put`, 100-byte value | 0.00145808 | 0.00171708 |
| temp, 100 B, 1 min / 1 day / 30 days | 0.00056052 | FAULT (G90) at 0.00067711 |
| temp, 100 B, 73 days | 0.00066952 | FAULT |
| temp, 100 B, 365 days | 0.00154152 | FAULT |
| `Storage.Put`, 1-byte value | 0.00046808 | 0.00072708 |
| temp, 1 B, 1 day | 0.00046152 | FAULT |
| temp put + `get` / + `getExpiration` (two calls) | 0.00091281 (`y` / validTill) | FAULT |
| `validTill` = 1 / now + 1 year + 1 ms | FAULT `validTill has already expired` / `exceeds max limit` | FAULT (G90) |
| deploy only | 10.00003371 | 10.00035861 |

The first column matches the privnet "MainNet policy" column above (0.00146 / 0.00056 / 0.00154 / 0.00047 / 0.00046), so the G89 price model holds live. About 0.00045 GAS of each figure is the call itself (a FAULT right at the `put` costs 0.00045133), so for small values the TTL fee is a rounding error next to the call. FAULT text without Huyao: C# `Called Contract Does Not Exist: 0x93463501…`, NeoGo `token contract 93463501… not found: key not found`. Expiry and the PostPersist purge can't be seen this way (one test run = one block); they're covered by `verify_tempstorage.sh`.

## Also checked (`verify_tempstorage.sh`)
- **`System.Storage.FindWithStart` / `Local.FindWithStart`** (Huyao): `storage.FindWithStart(ctx, prefix, start, opts)` starts at `prefix+start` **inclusive**; `start` is a key suffix, not an index (`0303` between `03` and `04` starts at `04`); with `Backwards` it walks down from `start` (`03,02,01,00`). Go wrappers need neo-go v0.124.0's `pkg/interop` (G88).
- Before Huyao (same 3.11.3 node, `HF_Huyao` 100000000): the deploy is accepted, calls FAULT (G90).
- `findstorage` on the native (id −12, prefix `0x01` + contract id LE) shows the records; on Neo 3.11.3 and NeoGo 0.124.0 nodes its third parameter is a start **key**, not an index (G91).
