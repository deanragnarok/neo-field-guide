# Neo N3 Core Concepts

**Sources:** `neo-project/neo` and `neo-project/neo-node` source at v3.10.2 (`master-n3`, 2026-11-15/16); `nspcc-dev/neo-go` for native hashes; `neo-project/proposals`.
**Checked:** 2026-11-17.
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/n3-protocol.md`](../gotchas/n3-protocol.md), [`gotchas/n3-hardforks.md`](../gotchas/n3-hardforks.md), [`gotchas/n3-nodes-rpc.md`](../gotchas/n3-nodes-rpc.md).
**Rule for agents:** values marked *default* are genesis/code defaults. The committee can change them on-chain through the Policy contract. For anything fee- or timing-sensitive, **query Policy on the target network** instead of trusting a number here.

---

## 1. Networks

| | MainNet | TestNet (T5) |
|---|---|---|
| Network magic | `860833102` | `894710606` |
| Address version | 53 (`0x35`, so addresses start with **N**) | 53 |
| Validators / committee | 7 / 21 | 7 / 21 |
| MaxTransactionsPerBlock | 200 | 5000 |
| MaxTraceableBlocks | 2,102,400 (≈ **73 days** at 3 s) | 2,102,400 |
| P2P seeds | `seed1–5.neo.org:10333` | `seed1–5t5.neo.org:20333` |
| **Block time (live)** | **3,000 ms** | **3,000 ms** |
| Block height (live) | 14,960,307 | 21,102,105 |

**Block time:** the neo-cli config files still say 15,000 ms, but the committee sets it on-chain (`Policy.getMillisecondsPerBlock`, Echidna+, max 30,000). It's **3 seconds on both networks** (live, 2026-11-17). Always query it. Don't hard-code it.

### Hardfork heights (from `config.mainnet.json` / `config.testnet.json`)
| Hardfork | MainNet | TestNet | Notable for developers |
|---|---|---|---|
| Aspidochelone | 1,730,000 | 210,000 | |
| Basilisk | 4,120,000 | 2,680,000 | |
| Cockatrice | 5,450,000 | 3,967,000 | Native contract update mechanism; `CryptoLib.keccak256`; `NEO.getCommitteeAddress` |
| Domovoi | 5,570,000 | 4,144,000 | |
| Echidna | 7,300,000 | 5,870,000 | **Notary** native contract; Policy gets block time / MaxValidUntilBlockIncrement / MaxTraceableBlocks / attribute-fee getters and setters |
| Faun | 8,800,000 | 12,960,000 | **Treasury** native contract; `Policy.recoverFund`, `blockAccount` v2, fee-contract whitelist; **pico-GAS exec fee factor**; Oracle and Notary supported-standards update |
| Gorgon | 12,020,000 | 17,960,000 | SHL/SHR fix, VM JumpTable refactor, updated crypto verification |
| **Huyao** | **15,990,000**: **live since 2026-12-24 17:50:05 UTC** (block time read from the header) | **21,560,000**: **live since 2026-12-03 17:46:56 UTC** (block time read from `getblock`) | **Scheduled by neo-cli v3.11.3** (released 2026-11-30, `config.mainnet.json` / `config.testnet.json` in tag `832f61d`; heights checked 2026-12-01). **TestNet, checked 2026-12-04 (height 21,584,05x):** all seven public nodes checked (`seed1t5`–`seed5t5` Neo 3.11.3; COZ `testnet1`/`testnet2` and NSPCC `rpc.t5.n3.nspcc.ru` NeoGo 0.124.0) agree: same block hashes **and state roots** at and after the fork, `TemporaryStorage` deployed, `Policy.getTemporaryStorageMaxTTL` = 31,536,000,000, `strLen("e\u0301")` = 2 everywhere, exec pico factor still 10000. Read-call gas fell (`NEO.totalSupply` 65,570 → 36,114, `GAS.symbol` 32,802 → 3,346, `strLen` 35,099 → 3,607); a real NEP-17 mint/transfer sysfee −61…63 % and netfee −82 % (`recipes/n3-testnet-deploy.md`). **MainNet, checked 2026-12-25 (height 16,013,7xx):** ten public nodes (`seed1`–`seed5.neo.org`, `n3seed1`/`2.ngd.network` on Neo 3.11.6; NSPCC `rpc10` and COZ `mainnet1`/`2` on NeoGo 0.125.0) agree: same block hashes and state roots around and after the fork, all confirmed by the state validators, and the same results, read-call gas and network fees as TestNet (`scripts/check_after_huyao.py mainnet`). Neo 3.11.6 and NeoGo 0.125.0 price a caught `THROW` lower after the fork than 3.11.3 and 0.124.0 (G209). **`getversion` shows the configured height, not activation** (G69): compare it with the current height. **Only implemented from Neo v3.11.2** (2026-11-20). In 3.10.x it's an empty enum entry (G69). Brings: **TemporaryStorage** native contract (key-value storage with TTL: `put/get/getExpiration/delete/find/renew`); **`System.Storage.FindWithStart`**; **on-chain hardfork activation** (`Policy.activateHardfork(name, activationDelay)` committee-only, `Policy.getHardforkActivationHeight(name)`, event `HardforkActivationScheduled`); **dynamic opcode pricing** and new prices for most interops (`Runtime.*`, `Notify`, `CheckWitness`, `Contract.Call`, `Storage.*`, `Iterator.*`, `CheckSig/Multisig`) and `MODPOW`, ported from NeoGo; **`StdLib.strLen` counts code points** (was grapheme clusters); `CryptoLib.recoverSecp256K1` changed; blocked accounts' GAS rewards go to Treasury; Main txs can't use the `Conflicts` attribute; tx VM state persisted |
| Iara, Jackalope | not scheduled | not scheduled | Defined in v3.11.2 (no features yet). **Can't be set in config:** `ProtocolSettings` throws for any fork after Huyao (`LastConfigManagedHardfork`); they're activated by a committee tx to `Policy.activateHardfork` (run 2026-11-27). **Check them with `Policy.getHardforkActivationHeight(name)`, not `getversion`** (G87) |

**Iara changes waiting on neo `master-n3`** (from source, not in any release; read 2026-12-14 at `2c71028`): the invocation stack is capped at **255 frames** instead of 1024 (#4847: deep recursion or long chains of contract calls FAULT once Iara is active), `CheckMultisig` decodes and checks **every** public key before matching signatures, so a multisig script with a malformed key that used to pass when enough signatures matched early will fail (#4824), and Policy emits an `AccountBlocked` event (#4870). Iara isn't scheduled on MainNet or TestNet; re-check this list when a release ships and the committee schedules Iara.

Hardfork names used on-chain are the raw form (`Iara`, not `HF_Iara`, case-sensitive). Source for the Huyao row: `neo` v3.10.2 vs v3.11.2 tarballs, checked 2026-11-21 (`grep HF_Huyao src/`: 1 hit in 3.10.2, 19 files in 3.11.2).

**Run-confirmed 2026-11-27** on single-node neo-cli privnets (`scripts/verify_neo311.sh`: neo-cli v3.10.2 vs neo-node master + Neo **3.11.3**, same genesis, ExecFeeFactor 30, StoragePrice 100000, neo-go 0.123.0 as the client, Go starter contract):

| | Neo 3.10.2 | 3.11.3, Huyao off | 3.11.3, Huyao at 0 |
|---|---|---|---|
| GAS transfer (committee → account) sysfee / netfee | 0.0997796 / 0.0124158 | identical | 0.0903288 / 0.0032804 |
| Deploy Go starter (313-byte NEF) sysfee / netfee | 10.0416406 / 0.0225552 | identical | 10.0318569 / 0.0134191 |
| `mint` sysfee / netfee | 0.0827204 / 0.0120252 | identical | 0.0406717 / 0.0028891 (**−51 % / −76 %**) |
| `balanceOf` test invoke | 0.025851 | identical | 0.0047597 (−82 %) |
| `StdLib.strLen("e\u0301")`, `strLen("🇦🇺")`, `strLen("🦀")` | 1, 1, 1 (graphemes) | 1, 1, 1 | **2, 2, 1** (code points) |
| Natives | 11 | 11 | 12 (+ `TemporaryStorage`; `Policy.getTemporaryStorageMaxTTL` = 31,536,000,000) |
| `Policy.activateHardfork` | method doesn't exist | doesn't exist | committee-only; `"Huyao"` refused ("must be activated via ProtocolSettings"); `("Iara", 5)` HALT, sysfee 0.0108 |

So a 3.11 node with Huyao unscheduled behaves exactly like 3.10 (gas to the datoshi), and turning Huyao on mostly lowers costs, the verification part (netfee) most of all. `HF_Iara` in `config.json` stops the node at startup (G69). **A policy-activated fork does not show up in `getversion`** (G87).
**Local chains** (Neo-Express, NeoGo private nets) must enable the same forks you target, or contracts will behave differently from MainNet.

**TemporaryStorage and `FindWithStart` from a contract, run-confirmed 2026-11-28** (`scripts/verify_tempstorage.sh`, same 3.11.3 node, Go probe compiled by neo-go 0.123.0 with NeoGo master's interop, G88). Recipe: `recipes/n3-temporary-storage.md`.
- `validTill` is an absolute block timestamp in **ms**, ≤ now + 1 year. Expired records vanish at once and are purged in the next PostPersist; `renew` then says `old record not found`. Any contract can read another's records via `get(hash, key)`.
- **Price** = `max(10 %, TTL/1 year) × (key + value + 5 bytes) × StoragePrice` + execution. 100-byte value, MainNet policy: 0.00056 GAS for ≤ 36.5 days vs 0.00146 for `Storage.Put`; a 1-byte value saves nothing; a 1-year record costs more than permanent (G89).
- `System.Storage.FindWithStart(ctx, prefix, start, options)` / `System.Storage.Local.FindWithStart`: starts at `prefix + start` **inclusive** (start is a key suffix), `Backwards` walks down from it.
- A contract using either deploys on a pre-Huyao chain and FAULTs when called (G90).

**More Neo 3.11.3 changes, run-confirmed 2026-11-29** (a Go probe contract on neo-cli 3.10.2, 3.11.3 Huyao off/on, NeoGo 0.123.0; **NeoGo 0.124.0 Huyao on/off added 2026-12-02, 0.125.0 on 2026-12-24 with the same results**):

| | 3.10.2 | 3.11.3 Huyao off | 3.11.3 Huyao on | NeoGo 0.123.0 | NeoGo 0.124.0 and 0.125.0 (Huyao on or off) |
|---|---|---|---|---|---|
| Max nesting returned by RPC / app logs (neo#4857, node-side only) | ≥ 200 | **31 arrays, 21 maps** | 31 arrays, 21 maps | ≥ 200 | ≥ 200 |
| Notification nested 40 deep | fine | `invokefunction` RPC error; app log state `"error: recursive reference"` (**3.11.6:** the call works and only the deep item is an error string, G93) | same | fine | fine |
| `strLen("e\u0301")` (G98) | 1 | 1 | 2 | 2 | **2 with Huyao off too** (C#: 1); 2 with it on |

So: keep return values and events shallow (G93), and confirm VM edge cases on a C# node, not only a NeoGo RPC. The probe also found a neo-go compiler miscompile for named functions used as values (G95).

---

## 2. Native tokens

| | NEO | GAS |
|---|---|---|
| Decimals | **0** (indivisible) | **8** |
| Total / initial | 100,000,000 fixed | 52,000,000 at genesis, then minted per block |
| Purpose | Governance: voting for committee and validators | Fees, plus a utility token |
| Smallest unit | n/a | **datoshi** = 1e-8 GAS (NEP-28) |

GAS generated per block is split **10% to NEO holders, 10% to committee, 80% to voters** (`NeoToken.cs` ratios). Holders claim GAS automatically when their NEO balance changes.
GAS per block is a committee-set value (`NEO.getGasPerBlock`). **Live: 1 GAS per block** on both networks, i.e. 28,800 GAS/day at 3 s blocks.
Candidate registration price (`NEO.getRegisterPrice`): **live 750 GAS on MainNet, 1,000 GAS on TestNet.**

---

## 3. Addresses and script hashes

- An account is identified by a **script hash** (`UInt160`, 20 bytes), the Hash160 of its verification script.
- Address = Base58Check(version byte 0x35 + script hash).
- ⚠️ **Byte order:** script hashes are stored **little-endian** but usually displayed **big-endian with `0x`**. Many SDK bugs come from mixing these up. Example, ContractManagement: big-endian display `0xfffdc93764dbaddd97c48f252a53ea4643faa3fd`; raw bytes start `fd a3 fa 43…`.
- **Contract hash** = Hash160 of the script `ABORT, PUSH sender, PUSH nefChecksum, PUSH name` (`Helper.GetContractHash`). So the same contract deployed by a different account, or with a different name, gets a different hash. **The hash is predictable before deployment.**

---

## 4. Transactions

### Fields
`Version`, `Nonce`, `SystemFee`, `NetworkFee`, `ValidUntilBlock`, `Signers[]`, `Attributes[]`, `Script`, `Witnesses[]`

- **Max size:** 102,400 bytes. **Max attributes:** 16.
- **ValidUntilBlock** must be within `MaxValidUntilBlockIncrement` of the current height. **Live: 5,760 blocks**, which at 3 s blocks is only **≈ 4.8 hours**. Older docs say "about a day" because the same number meant 24 h at 15 s blocks. Expired transactions are dropped. This matters for multisig or offline signing flows: collect signatures within that window.
- There's no account nonce like Ethereum. `Nonce` is just a random uint32 for uniqueness, so a transaction sent again is a second payment. Set a short `ValidUntilBlock` when you may have to retry; clients' defaults run from ≈ 30 s to ≈ 5 h (G216).

### Attributes
| Type | Byte | Use |
|---|---|---|
| HighPriority | 0x01 | Committee-only priority |
| OracleResponse | 0x11 | Set by oracle nodes |
| NotValidBefore | 0x20 | Not valid before a height (used with Notary) |
| Conflicts | 0x21 | Mark a tx as conflicting with another hash (replace or cancel a pending tx). Needs a signer in common and a higher network fee than all it names; name every earlier attempt (G216). Attribute fee 0 on MainNet (2026-12-31) |
| NotaryAssisted | 0x22 | Uses the Notary service for multisig collection. *Default* attribute fee 0.1 GAS. |

### Signers and witness scopes (security-critical)
Each signer says **where its signature is valid**. Choose the narrowest scope that works.

| Scope | Value | Meaning |
|---|---|---|
| None | 0x00 | Signs the tx (pays fees) but authorises no contract calls |
| **CalledByEntry** | 0x01 | Valid only when the calling contract is the entry script. **Safe default for transfers.** |
| CustomContracts | 0x10 | Valid only inside listed contract hashes |
| CustomGroups | 0x20 | Valid inside contracts signed by listed group pubkeys |
| WitnessRules | 0x40 | Boolean condition tree (allow/deny by script hash, group, called-by, etc.) |
| **Global** | 0x80 | Valid everywhere. **Dangerous**: any contract you call can spend as you. Can't combine with other flags. |

**When a contract pulls tokens from you** (it calls `token.transfer(you, …)` itself), `CalledByEntry` fails, because the token's caller is that contract, not the entry script. Use `CustomContracts` [token] (G42).

Inside a contract, `Runtime.CheckWitness(account)` is the authorisation check. It passes only if that account signed **and** the scope covers the current context.

---

## 5. Fees

Total cost = **SystemFee** (execution) + **NetworkFee** (size and verification). Both are paid in GAS; the system fee is burned.

**Live fee parameters vs code defaults** (MainNet and TestNet identical, checked 2026-11-17, re-checked unchanged 2026-11-19):
| Parameter | Code default | **Live** | Effect |
|---|---|---|---|
| FeePerByte | 1,000 datoshi | **20 datoshi** | 50× cheaper network fee per byte |
| ExecFeeFactor | 30 | **1** | 30× cheaper execution |
| ExecPicoFeeFactor | n/a | **10,000** (= factor 1 × 10⁴) | Same as above, in pico units |
| StoragePrice | 100,000 datoshi/byte | **1,000 datoshi/byte** (0.00001 GAS) | 100× cheaper storage |
| Oracle request price | n/a | **0.1 GAS** (10,000,000 datoshi) | |

⚠️ Any tutorial, test or hand-written estimate based on the code defaults will **overestimate fees by 30–100×**. Always use `invokefunction` / `calculatenetworkfee` against the target network, or a local chain configured with these values.

**System fee**
- Each opcode has a base price × **ExecFeeFactor** (*default* 30). Since Faun the factor is held in **pico-GAS** (`Policy.getExecPicoFeeFactor`, 1 picoGAS = 1e-12 GAS) for finer adjustment. Pre-Faun getter: `getExecFeeFactor`. **Since Faun the setter `setExecFeeFactor` takes pico units** (set 10,000 for factor 1; setting 1 makes execution ~free, G65).
- Storage writes cost **StoragePrice** per byte (*default* 100,000 datoshi = 0.001 GAS/byte).
- Native method calls have fixed CPU fees (often `1 << 15` datoshi × factor).
- **Test invocations** (`invokefunction` / `invokescript` RPC) run with a 20 GAS cap (`TestModeGas`). Use the returned `gasconsumed` as the system fee.

**Network fee**
- Tx size × **FeePerByte** (*default* 1,000 datoshi), plus the cost of running each witness's verification script, plus any **attribute fees**.
- Use the RPC `calculatenetworkfee` or SDK helpers. Don't hand-roll this.
- For a standard single-signature account it comes to **FeePerByte × size + one CheckSig**: 2,331 datoshi on MainNet and TestNet, with size = script + 158 bytes for one `CalledByEntry` signer (checked 2026-12-25, G182). A page that only has the account's hash (NEP-21) gets the exact figure from `calculatenetworkfee` with a stand-in signer (G182; `templates/n3-dapp-nep17`).

---

## 6. Smart contracts

### Artifacts
- **NEF** (NEP-16): compiled NeoVM bytecode + compiler id + method tokens + checksum.
- **Manifest** (NEP-15) JSON:
  - `name`, `groups` (pubkey + signature), `features`, **`supportedstandards`** (e.g. `NEP-17`), `abi` (methods/events, NEP-25), **`permissions`** (which contracts/methods this contract may call), `trusts`, `extra` (free metadata).
- Debug info: NEP-19 (`.nefdbgnfo`), used by debuggers.

### Lifecycle
- Deploy: `ContractManagement.deploy(nef, manifest, data)`. Then `_deploy(data, update=false)` is called if present (NEP-29).
- Update: the contract's own `update` method (NEP-22) calls `ContractManagement.update`, then `_deploy(data, update=true)`. **The hash doesn't change on update.**
- Destroy: `ContractManagement.destroy` (NEP-31). The hash can't be reused.
- **Counting deploys over a period** without scanning every block: ContractManagement keeps the next contract id under storage key `0x0f` (base64 `Dw==`), little-endian. Read it at the start and end block with `getstateroot <height>` + `getstate <root> 0xfffdc93764dbaddd97c48f252a53ea4643faa3fd Dw==`; the difference is the number of contracts deployed (`getcontractstate <id>` for each id lists them). Checked 2026-12-07 on COZ MainNet (`/gI=` = 766, id 765 exists, 766 unknown). Needs a node that keeps old state roots (`getstate` on a past root).
- Verification: `verify()` method lets a contract act as an account (NEP-30).

### Storage limits
- Key ≤ **64 bytes** (`MaxStorageKeySize`), value ≤ **65,535 bytes** (`MaxStorageValueSize`). Composite keys (prefix + account + id) eat into the 64 quickly (see G31).
- Storage is per contract: each contract reads and writes its own storage. To share data, expose `[Safe]` getter methods.

### Call flags
`ReadStates` 0x01 · `WriteStates` 0x02 · `AllowCall` 0x04 · `AllowNotify` 0x08 · `States` = R+W · `ReadOnly` = ReadStates+AllowCall · `All` = 0x0F.
A method marked `[Safe]` in the ABI runs read-only and can't write storage or emit notifications.

### Token callbacks
- NEP-17 transfer to a contract calls `onNEP17Payment(from, amount, data)` (NEP-27).
- NEP-11 transfer to a contract calls `onNEP11Payment(from, amount, tokenId, data)` (NEP-26).
- If the receiving contract doesn't implement the callback, **the transfer fails**.
- Full token rules, C# base classes and client usage: `token-standards.md`.

---

## 7. Native contracts (fixed hashes, same on every network)

| Contract | Hash | Active from |
|---|---|---|
| ContractManagement | `0xfffdc93764dbaddd97c48f252a53ea4643faa3fd` | Genesis |
| StdLib | `0xacce6fd80d44e1796aa0c2c625e9e4e0ce39efc0` | Genesis |
| CryptoLib | `0x726cb6e0cd8628a1350a611384688911ab75f51b` | Genesis (BLS12-381, keccak256, secp256k1 recovery added over forks). A contract checking signatures with `recoverSecp256K1`/`verifyWithECDsa`: high `s` accepted, so never key replay protection on the signature; inputs and curve codes in G211 (run on both networks, 2026-12-29) |
| LedgerContract | `0xda65b600f7124ce6c79950c1772a36403104f2be` | Genesis |
| NeoToken | `0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5` | Genesis |
| GasToken | `0xd2a4cff31913016155e38e474a2c06d08be276cf` | Genesis |
| PolicyContract | `0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b` | Genesis |
| RoleManagement | `0x49cf4e5378ffcd4dec034fd98a174c5491e395e2` | Genesis |
| OracleContract | `0xfe924b7cfe89ddd271abaf7210a80a7e11178758` | Genesis (standards update at Faun) |
| Notary | `0xc1e14f19c3e60d0b9244d06dd7ba9b113135ec3b` | **Echidna** |
| Treasury | `0x156326f25b1b5d839a4d326aeaa75383c9563ac1` | **Faun** |
| TemporaryStorage | `0x93463501fc72d6a55ba38ead9c8b1ae91b15c2bb` | **Huyao** (live on TestNet since block 21,560,000, 2026-12-03, and on MainNet since 15,990,000, 2026-12-24, both checked; exists only in Neo ≥ 3.11.2; Neo-Express 3.11.3 and devpack/Testing 3.11.3 and later have it (Neo-Express 3.10.1 doesn't)) |

---

## 8. Oracles

- `Oracle.request(url, filter, callback, userData, gasForResponse)` makes an HTTPS (or NeoFS) request. Oracle nodes reach consensus and call `callback(url, userData, code, result)` in a new transaction.
- Limits: URL ≤ 256 bytes, filter (JSONPath) ≤ 128, callback name ≤ 32, userData ≤ 512.
- The request price is committee-set (`Oracle.getPrice`). **Live: 0.1 GAS.**
- The callback must check `Runtime.CallingScriptHash == Oracle.Hash`, or anyone can spoof responses.

## 9. NeoVM (quick facts)
- Stack-based VM. Contracts compile from C#, Go, Python or Java to the same bytecode.
- Types: `Boolean`, `Integer` (BigInteger, max 32 bytes), `ByteString`, `Buffer`, `Array`, `Struct`, `Map`, `Pointer`, `InteropInterface`.
- System calls (`SYSCALL`) reach interop services: `System.Runtime.*`, `System.Storage.*`, `System.Contract.*`, `System.Crypto.*`, `System.Iterator.*`.
- Spec and opcodes: `neo-project/neo-vm`. Opcode prices: `ApplicationEngine.OpCodePrices` in `neo-project/neo`.

## 10. Where to look in source (for agents verifying details)
| Topic | File in `neo-project/neo` |
|---|---|
| Native contracts | `src/Neo/SmartContract/Native/*.cs` |
| Hardfork list | `src/Neo/Hardfork.cs` |
| Fees / gas accounting | `src/Neo/SmartContract/ApplicationEngine.cs` |
| Tx format / attributes / scopes | `src/Neo/Network/P2P/Payloads/` |
| Contract hash | `src/Neo/SmartContract/Helper.cs` |
| Network configs | `neo-node/src/Neo.CLI/config.{mainnet,testnet}.json` |
| Native hashes (Go) | `neo-go/pkg/core/native/nativehashes/hashes.go` |

## Live values
- The Policy/NEO/Oracle values above were read with `scripts/check_live_params.py` (last checked 2026-11-19 on `mainnet1`/`testnet1.neo.coz.io`); the hardfork table above has its own checked dates.
- Re-run the script before relying on any fee or timing value. The committee can change them at any time.
