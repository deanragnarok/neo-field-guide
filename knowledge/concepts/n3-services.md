# Neo N3 Services: Oracles, Notary, NeoFS, NNS

**Sources:** `neo-project/neo` v3.10.2 `OracleContract.cs`, `OracleResponse.cs`, `OracleResponseCode.cs`. `neo-node` `plugins/OracleService/OracleService.json`. `nspcc-dev/neo-go` `docs/oracle.md`, `docs/notary.md` (v0.123.0). `nspcc-dev/neofs-node` (v0.58.2, 2026-11-16), `nspcc-dev/neofs-rest-gw` (v0.21.0, `spec/rest.yaml`). Public NeoFS deployment configs (send.fs.neo.org, fs.neo.org/hosting).
**Checked:** 2026-11-18. **Run-verified:** oracle flow ✅ 2026-11-22 on a local NeoGo v0.123.0 oracle node (`scripts/verify_go_privnet.sh oracle`, probe contract `scripts/probes/go-oracle`): designate role, request, real HTTPS fetch, callback; confirmed G54 request checks and G55 result format, found G72. **C# node** ✅ 2026-11-23 on Neo-Express 3.10.1 with a C# contract (`scripts/verify_oracle_neoxp.sh`, probe `scripts/probes/csharp-oracle`): G72 at genesis and MainNet policy, callback `CheckWitness` per scope (G74). **Notary** ✅ 2026-11-26 on a NeoGo v0.123.0 privnet with `P2PSigExtensions` + the notary service (`scripts/verify_notary.sh`, probe `scripts/probes/go-notary`): deposits, 2-of-2 multisig through two requests, fallback, withdraw (G84, G85). **Not usable on public MainNet/TestNet today** (no P2PNotary nodes designated, G85). **NeoFS** ✅ 2026-12-08 on a local `nspcc-dev/neofs-aio` 0.59.0 (neofs-node/cli 0.59.0, REST gw 0.21.0; `scripts/verify_neofs.sh`, probe `scripts/probes/neofs-rest`): CLI container/object round trip, REST v2 session + bearer auth with a user wallet, a stranger's DELETE refused (G108), fee units (§3). On arm64 hosts the REST gw runs as x86-64 under qemu and can stop answering (G109). **Oracle response netfee model** from neo-node/neo source 2026-11-30, reproduces the 1-node runs exactly; multi-node values not run-verified.
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/oracles.md`](../gotchas/oracles.md), [`gotchas/notary.md`](../gotchas/notary.md), [`gotchas/neofs.md`](../gotchas/neofs.md).

---

## 1. Oracles (N3 native)

### Flow
1. Your **contract** calls `Oracle.Request(url, filter, callback, userData, gasForResponse)`.
   - Only contracts can request (`"Only contracts can make Oracle requests"`).
   - Cost: the oracle **price (live 0.1 GAS, n3-core §8; 0.5 GAS at genesis on local chains)** + **`gasForResponse`** (minimum **0.1 GAS = 10,000,000 datoshi**). Both are charged as system fee to the requesting tx.
   - **`gasForResponse` covers the response tx's network fee too**: the callback runs with `gasForResponse − netfee` (G72). 0.1 GAS left 0.0779 GAS on a 1-node oracle; a storing callback FAULTed at genesis fees (NeoGo and Neo-Express). At MainNet policy the netfee was 0.0007 GAS and a small storing callback cost 0.0026 GAS, so 0.1 GAS was plenty there. Netfee by oracle-node count and result size: see *Response network fee* below.
2. Designated oracle nodes (`RoleManagement` role *Oracle*) fetch the URL, reach agreement, and submit an `OracleResponse` transaction.
3. The Oracle contract calls **`callback(url, userData, code, result)`** on your contract, paid from `gasForResponse`.

### Limits (core source)
| Item | Limit |
|---|---|
| URL | ≤ 256 bytes. `https://…` or **`neofs:<containerID>/<objectID>`** (payload) / `neofs:<cid>/<oid>/header` (object header JSON), per the C# `OracleNeoFSProtocol` |
| Filter (JSONPath) | ≤ 128 bytes (`null` = whole body) |
| Callback name | ≤ 32 bytes, **must not start with `_`** |
| userData (serialised) | ≤ 512 bytes |
| Response result | ≤ 65,535 bytes |

### Oracle node defaults (C# `OracleService` plugin, NeoGo similar; NeoGo answers a slow server with `Error`, not `Timeout`, G132)
- **`AllowedContentTypes: ["application/json"]`**. Other MIME types return `ContentTypeNotSupported` unless the network's oracle operators changed it.
- `AllowPrivateHost: false`, **max 2 HTTPS redirects**, 5 s HTTPS timeout, 15 s NeoFS timeout. Only `https://` and `neofs:` URLs are fetched; `http://` → `ProtocolNotSupported` (G139). Local test servers: `AllowPrivateHost: true` and, on macOS, G140.

### Response codes (`OracleResponseCode`)
`0x00 Success` · `0x10 ProtocolNotSupported` · `0x12 ConsensusUnreachable` · `0x14 NotFound` · `0x16 Timeout` · `0x18 Forbidden` · `0x1a ResponseTooLarge` · `0x1c InsufficientFunds` · `0x1f ContentTypeNotSupported` · `0xff Error` (codes are bytes: give your own failure codes values ≥ 256 so they can't clash, e.g. `PriceFeed.BadResult = 256`)

### Response network fee: how big it is (from source 2026-11-30; checked against real 4-node MainNet/TestNet responses 2026-12-01)
The oracle nodes build the response tx themselves (`OracleService.CreateResponseTx`, neo-node v3.10.2 `plugins/OracleService/OracleService.cs` lines 457–537, same on master). The netfee is taken out of `gasForResponse` (sysfee = gasForResponse − netfee, G72). For **n** designated oracle nodes the witness is an **m-of-n multisig with m = n − ⌊(n−1)/3⌋** (1→1, 4→3, 5→4, 7→5). **On MainNet and TestNet today (Huyao, 4 oracle nodes): netfee = 43,227 + 20 × size datoshi, 0.00052787 GAS for a 10-byte result**; see *Since Huyao* below. The formula and table that follow are the rules before Huyao (a chain on Neo 3.10.x or with `HF_Huyao` set high):

```
netfee = ceil(32,769 × pico / 10,000)                                 Oracle.verify (CpuFee 1<<15 + 1 opcode)
       + ⌊pico / 10,000⌋ × (8·(m+n) + 2 + 32,768·n)                    multisig check (Helper.MultiSignatureContractCost)
       + FeePerByte × size
size   = 219 + 66·(m−1) + 35·(n−1)  + 11 + varint(L) + L               L = result length; add 2 bytes if m ≥ 4, 2 if n ≥ 8, 2 if L ≥ 253 (3-byte varints)
```
`pico` = `Policy.getExecPicoFeeFactor` (MainNet 10,000; genesis 300,000). Note the v3.10.2 plugin multiplies the multisig part by the **integer** `getExecFeeFactor` (pico ÷ 10,000, rounded down), so with pico < 10,000 that part is 0.

**Live oracle sets (read 2026-12-01, `RoleManagement.getDesignatedByRole(8, height)` via `mainnet1`/`testnet1.neo.coz.io`):** **MainNet 4 nodes, TestNet 4 nodes** (3-of-4), so use the 4-node row. Both networks: pico 10,000, FeePerByte 20, oracle price 0.1 GAS.

**Checked on MainNet and TestNet (read-only, 2026-12-01):** 6 MainNet response txs (blocks 15,182,025–15,319,538, ids 26612–26617, result `["Owen"]`, L = 8) all have size **476** and netfee **173,419** datoshi; formula: 173,459 (10-byte row) − 2 × 20 = 173,419, size 219 + 132 + 105 + 11 + 1 + 8 = 476. 3 TestNet response txs (blocks 21,378,616–21,461,099, result `[null]`, L = 6): size 474, netfee **173,379** = formula. Witness: invocation 198 bytes (3 signatures), verification 147 bytes (3-of-4 multisig). Every one used gasForResponse 0.1 GAS (sysfee + netfee = 10,000,000). How to find them: oracle nodes get the oracle price minted per response (`getnep17transfers` on a node's address, received GAS with no sender; the "tx hash" there is the **block** hash, the response tx is in that block). Also seen: a JSONPath that matches a JSON `null` returns `[null]` with Success.

**Checked against runs:** 1 node, 10-byte result `["neo-go"]`, genesis policy → **0.0220765** (NeoGo 2026-11-22, C# plugin 3.10.2 2026-11-30: identical to the datoshi); 1 node, 14-byte indented result, MainNet policy → **0.00070455** (Neo-Express 2026-11-23: identical); 1 node, 10 bytes, MainNet policy (pico 10,000) → **0.00070375** (C# plugin 3.10.2, `verify_oracle_csharp.sh` 2026-12-01; Huyao on: 0.00041057). So the same formula holds on NeoGo, Neo-Express and the C# plugin.

| Oracle nodes (m-of-n) | 10-byte result, MainNet policy | 1,000 bytes | 65,535 bytes (max) | 10 bytes at genesis policy |
|---|---|---|---|---|
| 1 (1-of-1) | 0.00070375 | 0.00090215 | 0.01380915 | 0.0220765 |
| 4 (3-of-4) | 0.00173459 | 0.00193299 | 0.01483999 | 0.0539497 |
| 5 (4-of-5) | 0.00208303 | 0.00228143 | 0.01518843 | 0.0648149 |
| 7 (5-of-7) | 0.00276583 | 0.00296423 | 0.01587123 | 0.0858429 |

What this means: on MainNet the response netfee is **≈ 0.0005 GAS plus 0.0000002 GAS per result byte** (at most 0.014 GAS with a 64 KB result), so the minimum 0.1 GAS leaves ≥ 0.08 GAS for the callback even with a 64 KB result. The byte limits in the rest of this paragraph were computed with the pre-Huyao formula; with Huyao they are higher. On a local chain at **genesis** fees (FeePerByte 1,000) the result size dominates: with 0.1 GAS and one node, results above **7,800 bytes** make the plugin answer **`InsufficientFunds` (0x1c) with an empty result** (it checks `netfee > gasForResponse` before sending); with 4 nodes the limit is 4,613 bytes, 5 nodes 3,526, 7 nodes **1,423 bytes**, and a 7-node set at genesis fees leaves only ~0.014 GAS for the callback even with a tiny result. Each oracle node signs the same tx, so the node count must be read from the chain: `RoleManagement.getDesignatedByRole(8, <height+1>)` (MainNet/TestNet count not checked from the cloud). **Huyao** reprices CheckSig (`CheckSigPriceSinceHuyao` = 2,326,967 in 1e-11-GAS units vs 32,768 datoshi) and switches to `GetExecFeeFactorWithDecimals`, so after Huyao the per-node cost is mostly the 35 + 66 witness bytes. Table and limits computed with the formula above (no other inputs).

**Since Huyao** (`size` as in the formula above, MainNet policy). The execution part was read from real responses, not derived from source:

| Oracle nodes | Execution part | 10-byte result | 1,000 bytes | 65,535 bytes |
|---|---|---|---|---|
| 4 (MainNet and TestNet) | 43,227 datoshi | **0.00052787** | 0.00072627 | 0.01363327 |
| 1 (local chain) | 36,237 datoshi | 0.00041057 | 0.00060897 | 0.01351597 |

Checked 2026-12-25 on every oracle response since each network's fork: MainNet tx `0xcfcd72c2…1136` (block 15,999,725, 8-byte result, size 476) 52,747 datoshi; TestNet `0x57ddaf17…ce53` (10 bytes, 478) 52,787 and `0xdaaa2286…ce5d` (6 bytes, 474) 52,707. The 1-node 10-byte value is a run (C# OracleService plugin, 2026-12-01); the 1,000- and 65,535-byte columns are computed. 5 and 7 nodes weren't measured. At genesis policy, 1 node and 10 bytes: 0.0133.

### Callback rules
```csharp
public static void OnOracleResponse(string url, object userData, OracleResponseCode code, string result)
{
    ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, "only oracle");   // anyone can call this otherwise
    if (code != OracleResponseCode.Success) { /* record failure, maybe allow retry */ return; }
    // the filter output is a JSON array string, e.g. "[123.45]". Numbers: parse the text (StdLib.JsonDeserialize FAULTs on decimals, G77)
}
```
- **Always check the caller is the Oracle contract.**
- The result is the **JSONPath-filtered value serialised as a JSON array**. For strings, `StdLib.JsonDeserialize` and index `[0]`. **For numbers, don't**: `[12.34]` FAULTs with `Decimal value is not allowed` and the answer is lost (G77); parse the text into fixed point (`ParsePrice` in `templates/n3-csharp-oracle-pricefeed`). Design consumers for lost and late answers: pending nonce, retry after N blocks, ignore stale nonces (`recipes/n3-oracle-pricefeed.md`). A filter that matches nothing gets `[]` with code Success from real oracle nodes (C# plugin and NeoGo); on Neo-Express it gets **no response at all**. Real nodes send the result **compact** (`["neo-go"]`); only Neo-Express indents it (G55).
- Observed 2026-11-22 (NeoGo): the response tx is signed by the **Oracle contract** and the **oracle nodes' multisig** account, and carries an `OracleResponse` attribute `{id, code, result}`; a FAULTed response still shows the fetched data there.
- Witnesses in the callback are checked against the **original request's signers** (core `CheckWitnessInternal`), **but with their scopes applied in the callback context**, where the caller is the Oracle contract. So `CheckWitness(user)` is **false** when the user signed the request with `CalledByEntry` (the usual default) or `None`; only `Global` or `CustomContracts:[your contract]` make it true (G74, run on both node implementations 2026-11-23). **Authorise in the request method**, store who asked, and don't `CheckWitness` in the callback.
- Responses are asynchronous (seconds to minutes) and can fail. Design for a pending state and retries.
- Templates: `dotnet new neocontractoracle` (C#), `neo-go/examples/oracle` (Go). The C# template (3.11.3) writes the template's own version everywhere (`TemplateNeoVersion`; checked in the 3.11.3 package 2026-12-09) and requests with `Oracle.MinimumResponseFee` (0.1 GAS), which isn't enough for a storing callback on a chain at genesis fees (G72).
- nccs generates the manifest permissions for native calls itself (`Oracle.request`, `StdLib.jsonDeserialize`), so the C# probe needed no `[ContractPermission]` (devpack 3.10.2, 2026-11-23).

### Testing oracles locally
| Chain | How the response arrives | Script |
|---|---|---|
| **Neo-Express** (C# node) | `neoxp oracle enable <account>` designates the node as Oracle. Neo-Express **does not fetch the URL**: `neoxp oracle requests` lists pending requests, `neoxp oracle response <url> <file.json>` applies the request's JSONPath filter to your local file and submits the response tx (result is indented JSON, G55). No internet needed. | `scripts/verify_oracle_neoxp.sh`, recipe `recipes/n3-oracle-neoexpress.md` |
| **neo-cli privnet + OracleService plugin** (the real C# oracle) | Build the plugin from neo-node (`plugins/OracleService`, `AutoStart: true`), committee designates the node key (role 8); the node **really fetches** the URL. Response codes seen 2026-11-30: Success `0x00`, NotFound `0x14` (HTTP 404), Timeout `0x16` (also a relative redirect on 3.10.2, G96), Forbidden `0x18` (private host such as `127.0.0.1`), ContentTypeNotSupported `0x1f` (`text/html`), Error `0xff` (bad filter, and on 3.10.2 every later request for the same URL, G96). Needs internet. | `scripts/verify_oracle_csharp.sh` (3.10.2 and 3.11.3), recipe `recipes/n3-neocli-311-privnet.md` §7 |
| **NeoGo privnet** | Enable `ApplicationConfiguration.Oracle`, committee calls `RoleManagement.designateAsRole(8, [node key])`; the node **really fetches** the URL (https/neofs only). Needs internet. | `scripts/verify_go_privnet.sh oracle` |
| **Unit tests** (`Neo.SmartContract.Testing`) | No oracle node: `requestPrice` runs (the request is stored), and the test calls the callback itself with `Engine.OnGetCallingScriptHash` returning `Oracle.Hash`, so the `CallingScriptHash == Oracle.Hash` check passes. Covers parsing, nonce/stale handling, error codes, retry windows (`PersistingBlock.Persist()`). Doesn't cover the response tx, its gas or witness scopes (G72, G74): use a chain for those. | `templates/n3-csharp-oracle-pricefeed/PriceFeed.UnitTests` (25 tests, 2026-11-24) |
- For **Neo X**: the **Neo Oracle Gateway** (`0xce6138E6…9131`) lets Neo X contracts use N3 oracles via the message bridge. There's also Supra (neox-core §8).

---

## 2. Notary (P2P signature collection) (N3 native since Echidna)

**What it's for:** several parties need to sign **one** transaction (multisig accounts, several signers) without coordinating off-chain within the ~4.8 h validity window (G17). Each party sends a **P2PNotaryRequest** (main tx + fallback tx) to notary nodes, and they complete and relay the tx once enough signatures arrive.

Key pieces:
- **Attributes:** `NotaryAssisted` (number of keys), `NotValidBefore`, `Conflicts` (n3-core §4).
- **Fee:** extra network fee **(NKeys + 1) × FEE**. FEE = **0.1 GAS** per NeoGo docs (`Policy` attribute fee, n3-core §4).
- **Deposit:** parties must have GAS deposited in the **Notary native contract** (`0xc1e14f19c3e60d0b9244d06dd7ba9b113135ec3b`) via a GAS transfer to it with `data = [to (or null = sender), till (lock height)]`. **The first deposit must be ≥ 2 × FEE**, each later `till` must be ≥ the previous one, and `withdraw(from, to)` only works **after the lock expires** (all-or-nothing). Also `lockDepositUntil`, `balanceOf`, `expirationOf`.
- **Fallback tx:** pays the notary node if the main tx doesn't complete before `NotValidBefore`.
- **Node support:** NeoGo has the full service and a client API (`neo-go/pkg/rpcclient/notary` actor). The C# side has the native contract, but C# RPC nodes don't have `submitnotaryrequest` (`Method not found` on `seed1t5.neo.org` and `n3seed1.ngd.network`, Neo 3.11.3, 2026-12-09); COZ's NeoGo `testnet1` has the method but answers `P2PSignatureExtensions are disabled`. Check the RPC provider supports it **and** that P2PNotary nodes are designated (G85).
- **Language wrappers:** NeoGo `interop/native/notary` ✓. C# framework `Notary` ✓. neo3-boa and neow3j: no wrapper (G49).

Use it for DAO/multisig treasuries, cross-party settlement, or anything where gathering N signatures by hand would be error-prone. **But check availability first: on 2026-12-07 neither MainNet nor TestNet had designated notary nodes (G85).** On public networks, collect signatures off-chain instead.

**Run-confirmed on a NeoGo v0.123.0 privnet (2026-11-26, `scripts/verify_notary.sh`)**; and on **v0.124.0** 2026-12-03 (Huyao on at 0 there, G100: main-tx netfee 3 × FEE + 0.0160 with Huyao, + 0.0339 without; fallback netfee 0.11375 with Huyao, 0.1225 without):
- FEE = `Policy.getAttributeFee(0x22)` = **0.1 GAS** (same value read on MainNet/TestNet). `MaxNotValidBeforeDelta` = 140.
- First deposit of 1 × FEE FAULTs: `first deposit can not be less than 20000000, got 10000000`. A top-up with a lower `till` FAULTs: `` `till` shouldn't be less than the previous value``.
- A request is refused unless the deposit lock covers the fallback's `ValidUntilBlock` (G85); with no deposit at all you get the same error.
- 2-of-2 multisig treasury spending 10 GAS: each party signed **its own copy of the same unsigned tx** (one signature each in the multisig invocation) and sent its own request with its own fallback. The service merged them: final tx has a 132-byte invocation (2 sigs) plus the Notary witness. Netfee 0.3339 GAS = **(NKeys 2 + 1) × FEE** + 0.0339 normal fee, paid by the first signer (the treasury). Deposits untouched.
- The half-signed main tx sent as a normal tx is rejected (`signature check failed`).
- Fallback: with only one party's request, the fallback (sender = Notary contract, `NotValidBefore` = midpoint of the main tx's lifetime, `Conflicts` = main hash) was mined at `NotValidBefore`. Netfee 0.1225 GAS (FEE + size fee), sysfee 0, **taken from that party's deposit**. `notary.Actor.WaitSuccess` returns `ErrFallbackAccepted`.
- `withdraw` before the lock expires returns `false` (HALT, nothing moves); NeoGo's `notary.Contract.Withdraw` wraps it in an ASSERT so the test run FAULTs instead. After expiry: HALT, deposit gone, GAS back.
- NeoGo client: `notary.NewActor(c, signers, simpleAcc)` adds the Notary signer and `NotaryAssisted`; `MakeUnsigned*` doesn't extend the VUB (G84).

---

## 3. NeoFS (decentralised object storage)

### Model
- **Containers** (like buckets or directories) hold **objects** (immutable blobs with attributes such as `FileName`, `FilePath`, `Content-Type`, expiration epoch). Each container has a **placement policy** (how many copies, where) and **basic ACL / eACL** (who may read and write).
- NeoFS runs its own **FS chain** (Neo-based sidechain, e.g. `rpc.morph.fs.neo.org:40341` on MainNet, seen in public configs). Storage is **paid in GAS** deposited from N3 via the **NeoFS contract on N3**: **TestNet `0x3c3f4b84773ef0141576e48c3ff60e5078235891`, MainNet `0x2cafa46838e8b564468ebd868dcafdd99dce6221`** (manifest name `NeoFS`, `version` 26000, read 2026-12-07). Deposit = `GAS.transfer(you, NeoFS contract, amount, data)` with `data` = the receiving account's `Hash160` or null (yourself); it emits `Deposit(from, amount, receiver, txHash)` and the FS chain credits the receiver (balance at `GET /v1/accounting/balance/<address>`, 12 decimals, G110). A dry run (`invokefunction` with a TestNet account as signer, 2026-12-07) HALTs for 1 GAS, 0.5 GAS and even 1 datoshi at **0.0019 GAS** system fee. `withdraw(user, amount)` charges `WithdrawFee` = **1 GAS** on N3 (contract config). The N3 contract's other config values (container fee, epoch) are stale: read fees from the FS chain (G144). **Run on TestNet 2026-12-07 (`recipes/neofs-testnet-cli.md`):** deposit 0.05 GAS (tx `0xd15b61d1…6dbf`, sysfee 0.00187052 + netfee 0.00007311, events GAS `Transfer` + NeoFS `Deposit`) → credited on the FS chain within ≈ 15 s (`/v1/accounting/balance` 50,000,000,000 = 0.05 GAS). **Get the contract's address only from the chain:** `python3 scripts/n3_contract.py address <rpc> 0x3c3f4b84773ef0141576e48c3ff60e5078235891` (prints `NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV` on TestNet). The byte-reversed form is a plain account, and GAS sent there is lost (G141). **After sending, check for the `Deposit` event:** `n3_contract.py check-event <rpc1>,<rpc2> <txid> 0x3c3f…5891 Deposit`. Exit 3 means the outcome is unknown, not failed, so don't deposit again (G181). **Withdraw** (`withdraw(user, whole GAS)`, signer `CalledByEntry, CustomContracts[GAS]`, G148) pays `WithdrawFee` 1 GAS to **each of the 7 alphabet nodes = 7 GAS** on both networks (test runs, G147); not run for real.
- Objects are addressed as **`<containerID>/<objectID>`** (base58).

### Ways in
| Interface | Use | Notes |
|---|---|---|
| **REST gateway** (`neofs-rest-gw` v0.21.0) | Web apps and backends | MainNet `https://rest.fs.neo.org` (✅ answers `/v1/network-info`, 2026-11-18: `maxObjectSize` 67,108,864 = **64 MiB**, `epochDuration` 3600, `containerFee` 5,000,000,000, `namedContainerFee` 90,000,000,000). **Fee units: 12 decimals** (the NeoFS Balance contract's precision; `neofs-node` `pkg/innerring/config.go`: fees are "in GAS … (NeoFS Balance contract's decimals)"; `/v1/accounting/balance` reports `precision: 12`; G110). OpenAPI at `/v1/docs`. Endpoints: `/v1/containers`, `/v1/objects/{cid}` (upload), `/v1/objects/{cid}/by_id/{oid}`, `/v1/objects/{cid}/by_attribute/{key}/{val}`, `/v2/objects/{cid}/search`, `/v1/accounting/balance/{address}`, `/v1/network-info` |
| **Auth for writes (REST v2)** | | `POST /v2/auth/bearer` returns unsigned token bodies → **sign with the user's wallet** (NEP-21 `signMessage` / WalletConnect) → `POST /v2/auth/bearer/complete` returns a usable bearer token. Same pattern for `/v2/auth/session`. Auth v1 is deprecated (`docs/migration-to-auth-v2.md`). |
| HTTP gateway (`neofs-http-gw`) | Old download/upload gateway | Its public hosts `http.fs.neo.org` and `http.t5.fs.neo.org` don't accept connections, and the REST gateway's compatible `/v1/get_by_attribute/…` route answers 404 (checked 2026-12-09). Use the REST gateway's `/v1/objects/{cid}/by_attribute/…` |
| S3 gateway (`neofs-s3-gw`) | Existing S3 tooling | Needs `authmate`-issued credentials. Use **v0.49.0 or later** (2026-12-08): per its release notes, earlier versions stored SSE-S3/SSE-KMS uploads **unencrypted** (now 422), could save a bucket-policy `Deny` that denied nothing, and didn't check signed payload hashes or unsigned `x-amz-*` headers. Upgrading doesn't fix what an old gateway stored: re-upload those files encrypted client-side, re-apply and test policies (G188). From the release notes, not run here (checked 2026-12-12) |
| **`neofs-cli`** | Ops, scripts | `container create`, `object put/get/search`, sessions, bearer tokens. **Public storage nodes speak gRPC over TLS on `:8082`** (`--rpc-endpoint grpcs://st1.t5.fs.neo.org:8082` TestNet, `grpcs://st1.storage.fs.neo.org:8082` MainNet; plain `:8080` is refused). Checked 2026-12-05 with `netmap snapshot` (read-only, any wallet): TestNet st1–st4.t5 run **neofs-node 0.59.0**, MainNet st1–st4.storage + `minerva.nspcc.ru` run **0.58.2**. Version-1 v2 session tokens (new in 0.59.0) are rejected by older nodes, so don't issue them for MainNet until it upgrades |
| **Go SDK** (`neofs-sdk-go` v1.0.0-rc.25, 2026-12) | Native gRPC client | The most complete. Used by NeoGo's oracle and block storage. |
| Rust `neo3` crate `neo_fs` | REST/HTTP gateway client | Signing/ACL ops not implemented (per crate docs) |

**Reading an object without a wallet (run 2026-12-02):** `GET https://rest.fs.neo.org/v1/objects/<cid>/by_id/<oid>` returns the payload with its `Content-Type`, `content-disposition` (from the `FileName` attribute), `x-attributes` (JSON of all attributes), `x-owner-id` (N3 address) and `x-container-id`/`x-object-id`; `GET /v1/containers/<cid>` gives the container's name, attributes and ACL (`cannedAcl` e.g. `eacl-public-read-write`). A `neofs:` URI doesn't say which NeoFS network it's on: the TestNet gateway `https://rest.t5.fs.neo.org` answers 404 `container not found` (API code 3072) for a MainNet container (G99). Used by `templates/neox-erc8004-agent/resolve.ts`.

**Fees and limits (both public gateways, `/v1/network-info`, checked 2026-12-03), 12-decimal GAS:**
| | TestNet (`rest.t5.fs.neo.org`) | MainNet (`rest.fs.neo.org`) |
|---|---|---|
| Container | 5,000,000,000 = 0.005 GAS **per alphabet node: 0.035 GAS charged** (7 nodes, measured on TestNet 2026-12-07, G147) | same rule (7 alphabet nodes) |
| Named container (NNS name) | 90,000,000,000 = 0.09 GAS per alphabet node: **0.63 GAS** (G147, from source) | same |
| Storage price | 100,000,000 = 0.0001 GAS per GiB per epoch | 5,000,000 = **0.000005 GAS per GiB per epoch** |
| How storage is charged | to **each storage node** holding the container's data, every epoch: `price × size / 2^30`, at least 1 unit (10⁻¹² GAS) per node (`neofs-contract` v0.29.0 `SettleContainerPayment`). REP 2 → about twice the price | same: 1 GiB for a year with REP 2 ≈ 0.18 GAS |
| Epoch | 3600 FS-chain blocks × 1 s = **1 hour** | 3600 blocks × 0.5 s = **30 minutes** (`neofs-cli netmap netinfo` "Time per block", 2026-12-09) |
| Max object | 64 MiB | 64 MiB |
| `withdrawalFee` (raw) | 100,000,000 | 100,000,000 (charged on N3 by the NeoFS contract's `withdraw` in datoshi, so 1 GAS if the main-chain config matches; ⏳ not confirmed on chain) |

**Writing through the REST gateway with a user's wallet (run 2026-12-03, local AIO, REST gw 0.21.0):**
1. **Session token** for container operations: `POST /v2/auth/session` `{issuer: <user address>, targets: [<gateway address from GET /v1/gateway>], contexts: [{verbs: ["CONTAINER_PUT", "CONTAINER_SET_EACL"]}], "expiration-duration": "1h"}` → `{token, lock}`. The user signs `token` (below), then `POST /v2/auth/session/complete` `{token, lock, signature, key, scheme: "WALLETCONNECT"}` → `{token}`.
2. `POST /v1/containers` with `Authorization: Bearer <session token>`, body `{containerName, placementPolicy: "REP 1", basicAcl: "eacl-public-read-write", eacl: [{operation: "PUT", action: "DENY", filters: [], targets: [{role: "OTHERS"}]}, {operation: "DELETE", action: "DENY", filters: [], targets: [{role: "OTHERS"}]}]}` → `{containerId}` (without the DELETE rule anyone can delete objects, G108). The container's owner is **the user**, not the gateway. Took < 1 s on the AIO.
3. **Bearer token** for object writes: `POST /v2/auth/bearer` `{issuer: <user>, records: [{operation: "PUT", action: "ALLOW", filters: [], targets: [{role: "OTHERS", keys: []}]}], lifetime: 100}` → `{token}`; sign; `POST /v2/auth/bearer/complete` `{token, signature, key, scheme: "WALLETCONNECT"}` → `{token}`.
4. `POST /v1/objects/<cid>` with `Authorization: Bearer <bearer token>`, raw body, `X-Attributes: {"FileName": "...", "Content-Type": "..."}` → `{container_id, object_id}`. Without the token: **403** `code 2048 access to object operation denied`. The stored object's `x-owner-id` is the **gateway's** address (the gateway signs the object; the bearer token only authorises it).
5. Reading needs no auth on a public-read container: `GET /v1/objects/<cid>/by_id/<oid>`.

**The signature is a NEP-21 / NeoLine `signMessage`** (scheme `WALLETCONNECT`, `neofs-sdk-go` `crypto/ecdsa/wallet_connect.go`): message = the base64 `token` string as is; the wallet signs SHA-256 of `01 00 01 f0 ‖ varint(len) ‖ hex(salt16) ‖ message ‖ 00 00` with secp256r1. Send `signature` = 64-byte r‖s **followed by** the 16-byte salt (hex), `key` = compressed public key (hex). With NeoLine: `const r = await neoline.signMessage({ message: token })` → `signature: r.data + r.salt`, `key: r.publicKey`. Confirmed with neon-js signing that exact byte layout (`scripts/probes/neofs-rest/rest.ts`); not yet clicked through with NeoLine itself.

**Basic ACL decides whether a bearer token can work at all (G108).** `eacl-public-read` (0x0FBF8CFF) has no bearer bit for PUT, so no bearer token can authorise an upload into it (403 even with a valid token). Use `eacl-public-read-write` (0x0FBFBFFF) plus an eACL that denies PUT **and DELETE** to OTHERS (PUT only leaves deletes open to anyone, G108); requests carrying the user's bearer token are then allowed. Bit layout (`neofs-sdk-go` `container/acl`): 7 ops × 4 bits from the low end (GET, HEAD, PUT, DELETE, SEARCH, RANGE, RANGEHASH); in each nibble bit 0 = bearer, 1 = others, 2 = container (system), 3 = owner; bit 28 = final (not extendable), bit 29 = sticky.

### Static websites (run on TestNet 2026-12-09, `recipes/neofs-static-site.md`)
- **Serving:** upload each file with attributes `FilePath=<path in the site>` and `Content-Type=<type>`; the gateway serves it at `<gateway>/v1/objects/<cid>/by_attribute/FilePath/<path>`. The site's address is that URL with `index.html`. Relative links work as on any host (`docs/guide.html`, `../style.css`; a raw `/` in the path is fine, `%2F` too). If several objects share a `FilePath`, the one with the newest `Timestamp` attribute is served (G178).
- **Set `Content-Type` on every file:** the gateway sends `X-Content-Type-Options: nosniff`, and a CSS file without the attribute is served as `text/plain` and refused by the browser (G176).
- **Container:** `eacl-public-read-write` + eACL `deny put others, deny delete others` (G108), created in one step with `neofs-cli container create … --eacl eacl.json` (0.035 GAS; the eACL cost nothing extra). Anonymous PUT and DELETE through the gateway → 403 (checked).
- **Deploy and update:** `scripts/neofs_site_deploy.sh --site <name>` uploads a folder with `FilePath`/`Content-Type`/`SiteName`/`SiteDeploy` attributes and prints the URL; after every upload succeeded it deletes **only that site's** earlier objects (objects are immutable, so an update is new objects plus deletes; deleting is free and immediate). 7 files took ≈ 1 minute.
- **What the gateway doesn't do (G179):** no index page for folder URLs, a JSON 404 for missing files, no `Cache-Control`/`ETag`, pages can't be framed by other sites (`X-Frame-Options: SAMEORIGIN`), no container names in URLs (a named container, 0.63 GAS, doesn't help), and a CNAME to the gateway fails. A reverse proxy on your own domain adds all of that: `templates/neofs-static-site/proxy.mjs`.
- **One origin for every site on a gateway (G177):** `localStorage`, cookies and service workers are shared with every other container's pages, and so are **wallet approvals**: NeoLine remembers a connection per hostname, MetaMask per origin, and a WalletConnect session sits in the origin's storage. Once a user connects a gateway-hosted dApp, anyone's page on that gateway reads the account without a prompt and sends signing requests the wallet shows as your site (run with WalletConnect; MetaMask and NeoLine from source). **A dApp with a wallet connection must be served from its own domain** (`templates/neofs-static-site/proxy.mjs`; security review §8.5). A plain site without a wallet is fine on the gateway.
- **dApps work from the gateway:** its only CSP rule is `frame-ancestors`, and the N3 TestNet and Neo X T4 RPCs answer CORS `*`, so a page there can read both chains, load its module scripts and reach the WalletConnect relay (checked 2026-12-09, G179). Wallet pages there still fall under G177. **Live TestNet demos** of the browser templates (N3 token dApp, Neo X guestbook, onesig page), built with `scripts/neofs_demos_build.py` (marker + banner, TestNet configs only) and checked with `scripts/verify_neofs_demos.sh`: <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/index.html>.
- **Several sites in one container:** give each its own `--site` name and `--prefix` folder. A deploy never deletes another site's objects or files it didn't upload, and it refuses paths that another site already uses (checked with two sites, G180).
- **Cost:** the container fee (0.035 GAS) plus storage, which for a few-KB site is the minimum of 1 unit per node per epoch (see the fee table).

### From smart contracts
- N3 **oracles can fetch `neofs:<cid>/<oid>` URLs** directly (oracle nodes are configured with NeoFS endpoints). That's the way to bring stored data on-chain.
- NeoFS's own governance and balances live in its contracts (`nspcc-dev/neofs-contract`, a good real-world NeoGo codebase).

### Local dev
`nspcc-dev/neofs-aio` (Docker): inner ring (JSON-RPC :30333), storage node (gRPC :8080), **REST gateway :8090** and S3 gateway :9000, with pre-generated wallets for quick tests. **Run 2026-12-03** (image `nspccdev/neofs-aio:0.58.0`, repo `c8bca20`, REST gw 0.21.0, Colima): `docker compose up -d` (≈ 16 s with images cached), storage node already in the netmap (else `make tick.epoch`). All fees are **0** and `epochDuration` 240 on the AIO, so it can't show costs; use the public gateways' `/v1/network-info`. Wallets: `rest-gw/wallet.json` (password `one`, also the gateway's own key), `s3-gw/wallet.json` (password `s3`, a handy second "user"), `sn/wallet.json` (empty password). `neofs-cli` lives inside the container (`docker exec aio neofs-cli -c <cfg.yaml> …`, cfg with `wallet`, `password`, `rpc-endpoint: 127.0.0.1:8080`); `--await` on `container create` is deprecated (synchronous now); `object put` sets `FileName` itself and refuses one in `--attributes` (`can't override default filename attribute, use '--disable-filename'`). On arm64 hosts the REST gateway is an x86-64 binary run under qemu; it has crashed there (G109, `docker restart aio`). Recipe: `recipes/neofs-local-rest.md`.

### Typical dApp pattern
NFT media and metadata on NeoFS. Store `neofs:<cid>/<oid>` or a REST gateway URL in NEP-11 `properties.image` / `tokenURI` (token-standards §2). The user uploads through the REST gateway with a wallet-signed bearer token, and the contract only stores the ID.

---

## 4. NNS (Neo Name Service)
**Checked:** 2026-12-07 on chain (COZ NeoGo 0.124.0 and seed1t5 Neo 3.11.3, MainNet via `mainnet1.neo.coz.io`). Source `neo-project/non-native-contracts` `src/NameService/` (last change `8d72b92`, 2022-09-28). Gotchas: G145, G146. Template: `templates/n3-dapp-nep17` (names in the To field). Recipe: `recipes/n3-nns.md`.

| | MainNet | TestNet |
|---|---|---|
| Contract (NameService, NEP-11, symbol `NNS`, decimals 0) | `0x50ac1c37690cc2cfc594472833cf57505d5f46de` (id 243) | **same hash** (id 320) |
| Compiler / updates | `Neo.Compiler.CSharp 3.4.0`, update counter 0 | same |
| Roots | `neo` only | `neo` only |
| Names (`totalSupply`, 2026-12-07) | 3,931 | 104 |

- **Price** (`getPrice(length of the first label)`, GAS burned through `Runtime.BurnGas`, so it shows up as the tx's **system fee**, not as a GAS transfer): 1–2 characters not for sale (−1, committee only), **3 = 200 GAS, 4 = 70 GAS, 5+ = 2 GAS** per year. Same on both networks. The committee can change it (`setPrice`).
- **Register:** `register(name, owner)` → `true`; needs `CheckWitness(owner)` (CalledByEntry is enough); returns `false` if taken and not expired; an expired name can be re-registered by anyone (its records are cleared). Measured on TestNet: sysfee 2.00426106 + netfee 0.00007011 GAS. Emits NEP-11 `Transfer(null, owner, 1, name)`.
- **Expiry:** 1 year from registration (ms timestamps); `renew(name)` / `renew(name, years 1–10)` pays the price per year, capped at 10 years ahead; anyone can pay a renewal. Expired names FAULT on `resolve`/`getRecord` (G145). `properties(name)` → `{name, expiration, admin, image}`.
- **Records:** `setRecord(name, type, data)` by the owner or the name's admin (`setAdmin(name, admin)`, both must witness): types **A = 1** (public IPv4 only, G146), **CNAME = 5**, **TXT = 16** (≤ 255 chars), **AAAA = 28**. One record per (name, type); subdomains (`www.x.neo`, up to 8 labels) hold records under the registered name without being registered themselves. TestNet cost: ≈ 0.0025 GAS per `setRecord`. `getRecord(name, type)`, `getAllRecords(name)` (iterator), `deleteRecord(name, type)`.
- **Resolving:** `resolve(name, type)` returns the record, following a CNAME up to 2 hops; a trailing dot is accepted. **There is no address type: the N3 address goes in TXT** by convention (wallets read TXT), so a dApp resolves `resolve(name, 16)` and checks the result is an address (G145). An unregistered name FAULTs rather than returning null. `isAvailable(name)` → bool (FAULTs on a malformed name or unknown root).
- **Name rules:** total length 3–255, 2–8 labels, lower-case `a-z0-9`, `-` only inside a label, labels ≤ 63 chars (root ≤ 16, starting with a letter). Upper case FAULTs: lower-case user input first.
- **Ownership** is a NEP-11 token whose id is the name's bytes: `ownerOf`, `tokensOf(owner)` (an iterator: read it with RPC sessions, `templates/n3-rpc-iterator-client`), `transfer(to, name, data)` (clears the admin). There is no reverse record (address → name); `tokensOf` lists the names an account owns, which isn't the same thing.
- **Local chains:** no NNS. `scripts/probes/nns-standin/` is the contract's source with two `using` fixes so it builds on devpack 3.11.3; deploy it (no committee needed: `_deploy` adds the `neo` root and pre-registers `neo.neo`/`ngd.neo`), then `register`/`setRecord` and give its hash to the page (`config.nns`). `verify_dapp_nep17.sh` §3b does this.

