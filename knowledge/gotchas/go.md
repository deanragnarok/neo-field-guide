# Gotchas: Go contracts (NeoGo)

Read this when the task involves NeoGo contracts, NeoGo SDK clients, the `neo-go` CLI (deploying/calling from scripts). Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G71](n3-protocol.md#g71), [G84](notary.md#g84), [G100](n3-hardforks.md#g100).

<a id="g51"></a>
### G51 · Go
**Gotcha:** `storage.Get` returns **`nil` for a missing key**, and a single-value assertion `storage.Get(...).(int)` does **not** panic: it compiles to `CONVERT Integer`, which passes Null through. So an unchecked `balanceOf` for a new account **HALTs and returns Null** (not the Integer NEP-17 requires), and any arithmetic on it FAULTs (`ADD: invalid conversion: Null/Integer`).

**Fix:** Check `if v == nil { return 0 }` before asserting (pattern from NeoGo's `examples/token/nep17`, used in `templates/n3-go-starter`).

**Confirmed:** 2026-11-19, NeoGo v0.123.0 + neotest: unchecked read → HALT Null; `+ 1` → FAULT. Re-checked by `scripts/verify_go.sh` probes

<a id="g52"></a>
### G52 · Go
**Gotcha:** **Closures compile without any error or warning, but captured variables read as Null on chain.** `x := 5; f := func() int { return x }; return f()` returns **Null** (HALT); closures over a `for` loop variable FAULT when used in arithmetic. Off-chain Go gives 5 and 3. NeoGo's `docs/compiler.md` says "closures are not supported" and that loop vars use pre-Go 1.22 semantics, but the compiler doesn't enforce either.

**Fix:** Never capture variables. Lambdas are fine if everything they use comes in as parameters (`f := func(x int) int { return x * 2 }` works). Review any `func` literal in a contract for captured names.

**Confirmed:** 2026-11-19, NeoGo v0.123.0 + neotest (captureLocal → Null, captureLoop → FAULT, lambda → 6). Re-checked by `scripts/verify_go.sh` probes

<a id="g53"></a>
### G53 · Go/Java
**Gotcha:** In `_deploy`/`@OnDeployment`, the **calling script hash is ContractManagement**, not the deployer. Using it as "owner" locks the contract.

**Fix:** Use the tx sender: Go `runtime.GetScriptContainer().Sender`, C# `Runtime.Transaction.Sender`, Python `runtime.script_container.sender`, Java `((Transaction) Runtime.getScriptContainer()).sender` (there's no `Runtime.getTransaction()` in neow3j 3.24.2), or pass the owner in `data`.

**Confirmed:** Core semantics + neo-go runtime API, 2026-11-18. **Go confirmed** 2026-11-19: owner stored from `GetScriptContainer().Sender` in `_deploy` equals the deploying committee account (neotest, `templates/n3-go-starter`). **Go and Java confirmed on Neo-Express** 2026-11-19: `owner()` == alice, the deploying account (`scripts/neoxp_smoke.sh`)

<a id="g62"></a>
### G62 · Go
**Gotcha:** A `Hash160` read back from storage with `.(interop.Hash160)` (or `[]byte`) is returned as a **Buffer** stack item, not a ByteString: the assertion compiles to `CONVERT Buffer`. neotest's `Invoke(t, hash.BytesBE(), …)` then fails with `expected *stackitem.ByteArray, actual *stackitem.Buffer`, and RPC clients see type `Buffer`.

**Fix:** In neotest compare with `stackitem.NewBuffer(h.BytesBE())`. Clients: accept both `ByteString` and `Buffer` for Hash160/ByteArray results. **Not in events:** the same Buffer passed to `runtime.Notify` arrives in the notification as a **ByteString** (the node stores an immutable copy of the event state), so `CheckTxNotificationEvent` wants `stackitem.NewByteArray(...)`; and a raw `storage.Get(...)` returned without the assertion is a ByteString too.

**Confirmed:** 2026-11-19, NeoGo v0.123.0: `neo-go contract inspect` shows `CONVERT Buffer (30)`; neotest diff as above. **Events:** run 2026-12-06, neo-go v0.124.0 neotest (`templates/n3-go-gas-auction`, `Finished` event: expected Buffer, got `*stackitem.ByteArray`); `status()` over RPC on a NeoGo privnet returned the bidder as `ByteString` (`scripts/verify_go_auction.sh`). C# nodes do the same by source: neo v3.11.3 `ApplicationEngine.Runtime.cs` `SendNotification` stores `state.DeepCopy(asImmutable: true, …)` (checked 2026-12-06; not run on a C# node)

<a id="g88"></a>
### G88 · Go / Huyao
**Gotcha:** **Go wrappers for Huyao features (`interop/native/tempstorage`, `storage.FindWithStart`, `storage.LocalFindWithStart`) need the `pkg/interop` of neo-go v0.124.0 or later.** A project made with neo-go v0.123.0 pins the interop version that goes with it (`v0.0.0-20260827144453-45263cbaf873`), which doesn't have them; importing them fails with the unhelpful `could not import github.com/nspcc-dev/neo-go/pkg/interop/native/tempstorage (invalid package name: "")`. Related small traps: a `permissions` hash in the NeoGo `.yml` must have **no `0x`** (`bad config: expected string size of 40 got 42`), and so must a `hash160:` argument on the neo-go CLI.

**Fix:** Use neo-go v0.125.0 and pin its interop in the contract's `go.mod`: `go get github.com/nspcc-dev/neo-go@v0.125.0 github.com/nspcc-dev/neo-go/pkg/interop@42f0f7b051aa` (→ `v0.0.0-20261207171658-42f0f7b051aa`, the version in neo-go v0.125.0's own `go.mod`). Add a `permissions` entry for `93463501fc72d6a55ba38ead9c8b1ae91b15c2bb` (TemporaryStorage). **Stuck on the v0.123.0 CLI?** Pin master interop instead (`go get github.com/nspcc-dev/neo-go/pkg/interop@a4b585589757` → `v0.0.0-20261116120251-a4b585589757`) and compile with v0.123.0; the output is byte-identical to NeoGo master's compiler (NEF and manifest compared).

**Confirmed:** Run 2026-11-28 (`scripts/verify_tempstorage.sh` step 1: positive and negative compile; `cmp` of NEF + manifest against NeoGo master `fc0a592ed`). **2026-12-02:** packages listed in the v0.124.0 interop module; Go starter compiles and its tests pass on it

<a id="g95"></a>
### G95 · Go
**Gotcha:** **A named function used as a value compiles to Null, silently.** `var f func() int = seven; return f` and `f := seven; return f()` compile with no error or warning; neo-go 0.123.0 emits an uninitialised local (`LDLOC1`) instead of `PUSHA`, and `seven` isn't even emitted. On chain the first returns Null, the second FAULTs (`CALLA`: C# `The item can't be casted to type Neo.VM.Types.Pointer`, NeoGo `interface conversion: stackitem.Item is stackitem.Null, not *stackitem.Pointer`). Function literals work (`f := func() int { return 7 }` → `PUSHA`). **Same in neo-go v0.124.0** (`namedPtr()` → Null, `callNamed()` FAULTs).

**Fix:** Don't store named functions in variables, maps or struct fields; call them directly, or wrap them in a literal (`f := func() int { return seven() }`). Check `neo-go contract inspect` for `PUSHA` if you use function values. Related: G52 (closures).

**Confirmed:** 2026-11-29, neo-go 0.123.0 **and a NeoGo master build (fc0a592, 2026-11-26)**: bytecode `INITSLOT LDLOC1 STLOC0 LDLOC0 RET`; on chain on all four test chains (a maintainers' probe). Not in NeoGo's `docs/compiler.md`. Re-run with neo-go v0.124.0 2026-12-02, neo-go v0.124.0 binary first on PATH, passed; the same on neo-go v0.125.0, 2026-12-24

<a id="g112"></a>
### G112 · NeoGo CLI
**Gotcha:** **The `neo-go` CLI reads flags only before the first positional argument; anything after it is an argument.** (1) `neo-go contract invokefunction <hash> mint … -r <rpc> --wallet-config … --force --await` fails with `Required flag "rpc-endpoint" not set` (harmless). (2) **Worse:** with the flags in front, a stray flag after the arguments, e.g. `… balanceOf <addr> --await`, becomes an **extra contract argument**: the test run FAULTs (`method not found: balanceOf/2`), and with `--force` (which "ignores errors") a signing command sends that FAULTing tx and you pay for it. Also, in v0.124.0: `contract calc-hash` prints `-i nef` in its usage line, but only `--in` exists (`flag provided but not defined: -i`); and a `go install` build has no version string, so `neo-go --version` fails with `flag provided but not defined: -version` (the node's `getversion` user agent is `/NEO-GO:/` for the same reason).

**Fix:** Write `neo-go <cmd> <subcmd> [all flags] <positional args> [-- signers]`, always. Test-run a call before sending it with `--force` (`testinvokefunction`, or RPC `invokefunction` with the signer), or leave `--force` out when a person is at the keyboard. Use `calc-hash --in`. Tools that send a FAULTing transaction and charge for it: `neoxp contract run` (G172), `neoxp policy set` on Neo-Express 3.10.1 (G65), neo-mamba `facade.invoke` (G83), `neo-go contract invokefunction --force` (G112, G146). **`wallet nep17 transfer` is the safe exception:** it test-runs the transfer and refuses to send one that FAULTs, even with `--force` (`can't make transaction: script failed (FAULT state) due to an error: … "bid too low"`, exit non-zero, nothing on chain); so a receiver's `onNEP17Payment` rejection costs nothing there, unlike `contract invokefunction --force`. Get the version with `go version -m "$(command -v neo-go)"` (the `mod` line). A URL argument needs a type: `string:https://…`, or neo-go reads `https` as the type (`bad parameter type: https`; `recipes/n3-go-contract-setup.md`). Security review §0 step 5 (rule `SEND-FORCE-UNTESTED`).

**Confirmed:** **Run** 2026-12-03, neo-go v0.124.0 (`go install`), read-only against N3 TestNet (`rpc.t5.n3.nspcc.ru:20331`): `testinvokefunction <DemoToken> symbol -r <rpc>` → `Required flag "rpc-endpoint" not set`; `testinvokefunction -r <rpc> <DemoToken> balanceOf <addr> --await` → `FAULT … method not found: balanceOf/2`; `calc-hash -i …` → `flag provided but not defined: -i`, `--in` works; `--version` refused. First seen writing `scripts/verify_testnet_deploy.sh` (case 1; nothing was signed). Source: `cli/smartcontract/smart_contract.go` (calc-hash `UsageText` vs its `in` flag), `cli/app/app.go` (version from `config.Version`, set by the Makefile's ldflags, empty under `go install`). **`nep17 transfer` refusal run** 2026-12-06, neo-go v0.124.0, NeoGo privnet: three GAS transfers to `templates/n3-go-gas-auction` whose `onNEP17Payment` panics ("not started", "bid too low", "auction ended") were refused with `--force --await` and never reached the chain (`scripts/verify_go_auction.sh`)

<a id="g122"></a>
### G122 · Go tests (neotest)
**Gotcha:** **In `neotest`, time barely moves: every block is stamped 1 ms after the previous one** (`NewUnsignedBlock`: `Timestamp: lastBlock.Timestamp + 1`), and there's no helper to jump ahead. So anything based on `runtime.GetTime()` (auction end, vesting, lock-ups, expiry) can't reach its "later" branch: `GenerateNewBlocks(t, n)` only adds n ms. `runtime.GetTime()` inside a tx is the timestamp of the block that contains it.

**Fix:** Add a block with a later timestamp yourself:
```go
func advance(t *testing.T, e *neotest.Executor, ms uint64) {
	b := e.NewUnsignedBlock(t)
	b.Timestamp += ms
	e.SignBlock(b)                     // sign after changing the header
	require.NoError(t, e.Chain.AddBlock(b))
}
```
The next tx then runs in a block at that time + 1 ms. For an expected value, read the block that held a tx: `_, idx := e.GetTransaction(t, h); e.GetBlockByIndex(t, idx).Timestamp`. On a real or privnet chain, wait for a block whose `time` (ms) passes the deadline instead.

**Confirmed:** **Run** 2026-12-06, neo-go v0.124.0: `templates/n3-go-gas-auction/tests` (`finish` FAULTs "auction still running" before `advance(60_000)`, succeeds after; a bid after it FAULTs "auction ended"; 4 tests pass, also in `scripts/verify_go_auction.sh`). Source: `pkg/neotest/basic.go` `NewUnsignedBlock`, `AddNewBlock`

<a id="g133"></a>
### G133 · NeoGo CLI
**Gotcha:** **`neo-go contract testinvokefunction` prints no JSON when the test run FAULTs** (v0.124.0): only `Warning: FAULT VM state returned from the RPC node: … Reason: <message>`, so a script that pipes the output into a JSON parser crashes exactly on the cases it wanted to check.

**Fix:** Look for that warning line first and take the reason from it (`re.search(r"FAULT VM state returned from the RPC node: (.*)", out)`), and parse JSON only otherwise; or call the RPC `invokefunction` directly, which always returns JSON with `state` and `exception`.

**Confirmed:** 2026-12-07, neo-go v0.124.0: a re-run went through the warning-line branch for every FAULT trial. Also noted as a code comment in `scripts/verify_tempstorage.sh`.

<a id="g141"></a>
### G141 · neo-go CLI
**Gotcha:** **`neo-go util convert <address>` labels the stored (little-endian) byte order "BE ScriptHash"**, the reverse of the `0x…` form that RPC signers, explorers and `invokescript` expect (G12). Passing that value with `0x` as a signer is accepted without complaint, it just names another account: a dry-run deploy via `invokescript` then lands at a different contract hash, and later calls fail "contract not found". Separately, `neo-go contract calc-hash` prints `Contract hash: <hex>` with no `0x`, so piping it into a tool that wants `0x…` breaks.

**Fix:** Pass addresses where a tool accepts them. If you need the `0x` form, take util convert's **"LE ScriptHash"** line and prefix `0x` (yes, the other label). From calc-hash take the last field and add `0x` (`awk '{print "0x"$NF}'`). `scripts/probes/n3-testnet/dryrun_deploy.py` accepts an address as sender and calc-hash's whole output as the hash.

**Confirmed:** 2026-12-07: `neo-go util convert Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn` (v0.124.0) → `BE ScriptHash ee9ea22c…48b2`, `LE ScriptHash b248508f…9eee`; the account signs as `0xb248508f4ef7088e10c48f14d04be3272ca29eee` (a privnet tx and `dryrun_deploy.py`'s address conversion agree). The silent wrong-hash dry-run deploy was seen on an NSPCC and a C# TestNet node.

**A contract's address (2026-12-07, 0.9 TestNet GAS lost):** the same applies. For the NeoFS contract `0x3c3f4b84…5891`, `util convert`'s first address line, "BE ScriptHash to Address", gives `NRQXZ5XGj6WSHcVoeV7XDhVV2MWeGGRmC2`: the address of the byte-reversed hash, an account with no contract and no key. A GAS transfer to it with `wallet nep17 transfer` HALTed (a transfer to a plain address never FAULTs), and the 0.9 GAS is gone (tx `0xb11e8cf3…bd68`). For a `0x…` hash the right line is **"LE ScriptHash to Address"** (`NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV`). **Fix, too:** take a contract's address only from `scripts/n3_contract.py address <rpc> <hash>` (asks `getcontractstate`; refuses the reversed form and names the real contract), and after paying run `n3_contract.py check-event <rpc> <txid> <contract> Deposit`: a bare GAS `Transfer` means the GAS went to an account (SKILL.md rule). G71 is the same trap for `--to`. `scripts/tests/test_n3_contract.py` replays this tx.


<a id="g183"></a>
### G183 · neo-go CLI / multi-call transactions
**Gotcha:** **The neo-go CLI sends one contract call per transaction.** `contract invokefunction` takes one method, and `testinvokescript` only test-runs. So "transfer GAS to the contract, then call it" (a stake, a deposit plus an action) becomes two transactions from a script, while a page sends it as one (NEP-21 `invoke` with two invocations). Two transactions aren't atomic: if the second FAULTs or never gets sent, the first has already moved the money. The contract then needs a credit or refund path, and the script needs a recovery step. Calling the CLI twice also means two fees and two waits.

**Fix:** Build the transaction yourself and let neo-go sign and send it: `scripts/n3_multicall.py <rpc> <from> calls.json --out ctx.json`, then `neo-go wallet sign --wallet-config <cfg.yml> -a <from> --in ctx.json -r <rpc> --await` (recipe `recipes/n3-neogo-multicall.md`). Security review §4.1 (rule `SEND-NOT-ATOMIC`).
- The script concatenates each call's script from `invokefunction`, plus ASSERT after an `abortOnFail` call, and test-runs it with the sender as `CalledByEntry` signer.
- It takes the system fee from that test run and the network fee from `calculatenetworkfee` with a stand-in signer (G182), so the wallet file is never read.
- It writes a neo-go `ParameterContext`: `{"type": "Neo.Network.P2P.Payloads.Transaction", "network": <magic>, "hash": "0x…", "data": <unsigned tx, base64>, "items": {}}`. Empty `items` is enough: `wallet sign` adds the account's verification script from the wallet when it signs, and refuses a context whose `hash` doesn't match `data`.
- The key stays inside neo-go. Re-running `wallet sign` on the same `ctx.json` re-sends the same transaction (same hash), so a retry after an RPC error can't pay twice (G181).

**Confirmed:** 2026-12-09, neo-go v0.124.0 (`cli/wallet/multisig.go` `signStoredTransaction`, `pkg/smartcontract/context` `getItemForContract`, `UnmarshalJSON` hash check).
- **TestNet:** two GAS transfers in one tx from a throwaway account (`0x27b885895f7901dbe0d7572943f62140368a697720e073ae942b220dc9d4260c`: HALT, two `Transfer` events, sysfee 368,861 = the test run, netfee 9,351 as computed).
- **Offline:** neo-go signed a context for its public test wallet and refused one with a wrong `hash` (`scripts/tests/test_n3_multicall.py`).
- **In a dApp's headless tests:** whole games played on TestNet this way, with the stand-in wallet handing each transaction to `neo-go wallet sign`.

<a id="g201"></a>
### G201 · neo-go CLI / multitransfer arguments
**Gotcha:** **`neo-go wallet nep17 multitransfer` wants each recipient as its own argument, with every flag before the first recipient, and its error for anything else points at the amount.** It splits each argument on `:` into at most three parts (`token`, `address`, the rest) and parses the rest as the amount. So several recipients in one argument fail with **`invalid amount: invalid decimal format`**, whatever amount format you try (`1`, `1.0`, `1.00000000`): the "amount" it parsed is `1 GAS:N…:1`. That happens when the list is a quoted variable (`"$LIST"`, space- or newline-joined, `"$(cat list.txt)"`), and also with an **unquoted** `$LIST` in **zsh**, which doesn't split variables into words (macOS's default shell, and the shell an agent's tool often runs). A flag after the recipients (`… GAS:N…:1 --force`) is read as one more recipient and fails with `send format must be '<token>:<addr>:<amount>`. One recipient in a quoted variable works, which hides the bug until the list grows.

**Fix:** Pass recipients as separate arguments: an array (`R=(GAS:$A:1 GAS:$B:2)` then `"${R[@]}"`, same in bash and zsh), and put `-r`, `--from`, `--force`, `--await`, `--out` before them; cosigners go after `--` at the end. Six single `nep17 transfer` calls also work but cost six fees and six waits. Before batching at all, see G189: a payout to contract recipients goes one per transaction. The same "flags first" trap in Foundry is G184. Review rule `MULTITRANSFER-ARGS` (`scripts/review_sends.py`).

**Confirmed:** 2026-12-17, neo-go v0.124.0 on a single-node privnet, `scripts/probes/neogo-multitransfer/run.sh`: two recipients as separate arguments HALT in one transaction; the same two as one quoted argument (space- or newline-joined) and as an unquoted variable in zsh give `invalid amount: invalid decimal format`; `--force` after the recipients gives `send format must be…`; one recipient in a quoted variable, an unquoted variable in bash and a zsh array all HALT. Source: `cli/wallet/nep17.go` `multiTransferNEP17` (`strings.SplitN(arg, ":", 3)`, then `fixedn.FromString(ss[2], …)`, whose error is `pkg/encoding/fixedn` `ErrInvalidFormat`).
