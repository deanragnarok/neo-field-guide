# Recipe: Build and unit-test an N3 contract in Go (NeoGo + neotest)

**Status:** ✅ Tested end to end, 2026-11-19; §8 (GAS auction) 2026-12-06; §7 (NeoGo privnet) 2026-11-22; **§2–§6 re-run on neo-go v0.124.0, 2026-12-02** (`verify_go.sh`: 313-byte NEF, 96.8 % coverage; `verify_go_e2e.sh` on Neo-Express passes)
**Tested on:** macOS arm64 · Go 1.27.4 (Homebrew) · NeoGo CLI **v0.124.0** (built with `go install`, 2026-12-02) · `pkg/interop` **v0.0.0-20261202125046-48225b62a467** (the v0.124.0 commit; has the Huyao wrappers, G88). Earlier: v0.123.0 with interop `…45263cbaf873`
**Automated check:** `scripts/verify_go.sh` reproduces §3–§5 and re-checks the G51/G52 compiler behaviour. `scripts/verify_go_e2e.sh` adds §6 (Neo-Express). `scripts/verify_go_privnet.sh` runs §7 (NeoGo privnet).
**Time:** ~5 min the first time (Go module downloads), ~30 s after that.

Starts from `templates/n3-go-starter/`. §6 deploys it to a local Neo-Express chain (tested 2026-11-19), §7 to a single-node NeoGo privnet (tested 2026-11-22).

## 1. Install Go
```bash
brew install go
```
Any Go ≥ 1.26 (the NeoGo examples' `go.mod` say `go 1.26`).

## 2. Install the NeoGo CLI
```bash
go install github.com/nspcc-dev/neo-go/cli@v0.124.0
```
```bash
mv ~/go/bin/cli ~/go/bin/neo-go
```
`go install` names the binary after its package folder (`cli`), hence the rename. Make sure `~/go/bin` is on your `PATH`. `neo-go contract --help` should list `init`, `compile`, `inspect`. (There's no `--version` flag.)

## 3. Start from the template
```bash
cp -R templates/n3-go-starter mycontract
```
```bash
cd mycontract && go mod download
```
The template's `go.mod` pins `github.com/nspcc-dev/neo-go v0.124.0` (needed for `neotest`) and the matching `pkg/interop` (`go get github.com/nspcc-dev/neo-go@v0.124.0 github.com/nspcc-dev/neo-go/pkg/interop@48225b62a467`; `go mod tidy` alone keeps whatever interop is already pinned). A project made with `neo-go contract init` instead gets `interop latest`, i.e. master (see `go-java-contracts.md` A1).

## 4. Compile
```bash
neo-go contract compile -i mycontract.go -c mycontract.yml -o mycontract.nef -m mycontract.manifest.json
```
Expected: no output, a **313-byte** `mycontract.nef`, and a manifest named `MyContract` with methods `_deploy, balanceOf, mint, owner` (exported Go names, first letter lower-cased). The compiler also checks that every `runtime.Notify` matches an event in the YAML.

## 5. Unit-test on an in-process chain
```bash
go test ./tests/ -v -coverprofile=cover.out
```
```bash
go tool cover -func=cover.out
```
Expected: `TestABINames`, `TestOwnerIsDeployTxSender`, `TestBalanceOfUnknownIsZero`, `TestMint` all PASS, total contract coverage **96.8%**. Ignore the `coverage: [no statements]` line that `go test` prints; the profile has the contract coverage.

What the tests show:
- The owner saved in `_deploy` from `runtime.GetScriptContainer().Sender` is the deploying account (G53).
- `balanceOf` of an unknown account is 0 because of the nil check (G51).
- Only the owner can mint (`InvokeFail(t, "only owner", …)` matches the panic message); the `Mint` event is checked with `CheckTxNotificationEvent`.

## 6. Deploy and call on Neo-Express
A NeoGo-compiled NEF deploys to the C# node like any other. Follow `recipes/n3-neoexpress-deploy.md` §2 and §4–§6 with `mycontract.nef`, or from the repo root:
```bash
bash scripts/verify_go_e2e.sh
```
Expected (Neo.Express 3.11.3, Huyao on, MainNet policy; 2026-12-09, 2 runs): `contract deploy` HALTs (gasconsumed 10.00057191 GAS; charged ~1.1 GAS more, G58). `owner()` = alice (the deployer, G53), `balanceOf` unknown = 0, `mint @bob 10` → HALT at **0.00080905** GAS (Huyao off, = MainNet until ≈ 2026-12-24: 0.00221068), `balanceOf @bob` = 10, `mint` signed by bob → FAULT `only owner`. On Neo-Express 3.10.1 the deploy exits 0 but FAULTs a few datoshi short, and the script redeploys through ContractManagement (G58).

## 7. Deploy and call on a NeoGo privnet (no .NET needed)
A single-node NeoGo chain, started from NeoGo's own privnet config and test wallet. Both ship in the Go module that `go install` downloaded, so nothing else is needed. The wallet `wallet1_solo.json` (password `one`) is NeoGo's **public** test wallet: fine for a throwaway local chain, never for anything else. It holds three accounts: `Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn` (single-sig, used as the deployer), `NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP` (1-of-1 committee multisig, holds all NEO and 52M GAS) and a 4-node multisig you don't need.

Fastest: from the repo root,
```bash
bash scripts/verify_go_privnet.sh plain
```
By hand (run each in a fresh empty folder; the script does the same with an in-memory DB and binds to 127.0.0.1):
```bash
M="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@v0.124.0"
```
```bash
cp "$M/.docker/wallets/wallet1_solo.json" "$M/.docker/wallets/wallet1.json" . && chmod u+w *.json
```
Copy `$M/config/protocol.privnet.docker.single.yml` to `single.yml` and change: `DataDirectoryPath` to a local folder, the three wallet `Path`s (`/wallet1.json`, `/wallet1_solo.json`) to the copies, `node_single` to `127.0.0.1`. Then put the password in a wallet config so the CLI doesn't prompt:
```bash
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$PWD" > wc.yml
```
```bash
neo-go node --config-file single.yml
```
In a second terminal (RPC on :30333, 1 s blocks):
```bash
neo-go wallet nep17 transfer -r http://127.0.0.1:30333 --wallet-config wc.yml --from NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP --to Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --token GAS --amount 1000 --force --await
```
```bash
neo-go contract deploy -r http://127.0.0.1:30333 --wallet-config wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn -i mycontract.nef -m mycontract.manifest.json --force --await
```
The output ends with `Contract: <hash>`. **`_deploy` data** goes after all flags as typed arguments; nested arrays use `[ … ]` with spaces, e.g. `… --force --await [ [ string:Alice hash160:N… ] [ string:Bob hash160:N… ] ]` (checked 2026-12-07). **Live fees on this chain** (G18/G19, G65): three Policy calls signed by the committee account, `for c in "setExecFeeFactor 10000" "setFeePerByte 20" "setStoragePrice 1000"; do neo-go contract invokefunction -r http://127.0.0.1:30333 --wallet-config wc.yml -a NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP --force --await 0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b $c -- NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP:CalledByEntry; done` (2026-12-07: deploy 10.00306 GAS vs 10.00315 on TestNet). Then:
```bash
neo-go contract testinvokefunction -r http://127.0.0.1:30333 <hash> owner
```
```bash
neo-go contract invokefunction -r http://127.0.0.1:30333 --wallet-config wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --force --await <hash> mint NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP 10 -- Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn:CalledByEntry
```
Without `--force`, `invokefunction` and `deploy` stop and ask before relaying. Arguments after the method are auto-typed (addresses become Hash160); signers go after `--` as `<address>:<scope>`.

**Expected with NeoGo v0.124.0** (2026-12-02, `NEOGO_MOD=v0.124.0 scripts/verify_go_privnet.sh plain oracle`, passes): hardforks Aspidochelone…Gorgon **and Huyao** at 0 (0.124.0's privnet config has no `Hardforks` list, so every fork it knows is on), deploy **10.0318569 GAS**, mint **0.03967149 GAS** (−51 %, the same Huyao drop as on neo-cli 3.11.3, `n3-core.md`), oracle response netfee 0.01328081 at genesis policy (0.0220765 before Huyao). To get MainNet's current (pre-Huyao) behaviour, add `Hardforks:` under `ProtocolConfiguration` listing the older forks at 0 and `Huyao: 100000000`.

**Expected** (NeoGo v0.123.0, 2026-11-22): `getversion` useragent `/NEO-GO:/` (no version in a `go install` build), `msperblock` 1000, hardforks Aspidochelone…**Gorgon** at 0 (NeoGo 0.123.0 has no Huyao, unlike Neo-Express, G9/G69). Deploy HALT at **10.0416406 GAS**, `owner()` = `Buffer` with the deployer's stored-order bytes `ee9ea22c…48b2` (G62; that's the "BE" value in `neo-go util convert`, see G71), `balanceOf` unknown = `Integer 0`, `mint` by owner HALT at **0.0817204 GAS**, `mint` signed by the committee account → FAULT `"only owner"`. Gas is at **genesis policy** (ExecFeeFactor 30, FeePerByte 1000, StoragePrice 100000), so execution costs ~30× MainNet (G18, G19); use Neo-Express after `policy sync MainNet` or TestNet for real costs.

## 8. A contract that receives and pays out GAS (auction template)
`templates/n3-go-gas-auction` (tested 2026-12-06, neo-go v0.124.0) adds what the starter doesn't have: `onNEP17Payment`, `gas.Transfer` from the contract, a `runtime.GetTime` deadline, and tests that move time. From the repo root:
```bash
bash scripts/verify_go_auction.sh
```
Expected: `compile (1310-byte NEF)`, `neotest: 4 tests, 94.7% contract coverage`, then on a privnet: bid before start refused, `start` HALT, alice bids 2 GAS, bob's 2.05 refused (`bid too low`), bob bids 2.1, `refundOf(alice)` = 2 GAS, withdraw, early `finish` FAULT, late bid refused, `finish` HALT, owner + exactly 2.1 GAS, contract balance 0, `ALL PASSED` (≈ 1 min, 30 s of it waiting for the end time).

Three things the run showed (all in the template README):
- **Send GAS to a contract:** get its address from the chain with the hash `deploy` printed, `ADDR="$(python3 scripts/n3_contract.py address <rpc> 0x<hash>)"`, send with `neo-go wallet nep17 transfer -r … --wallet-config … --from <addr> --to "$ADDR" --token GAS --amount 2 --force --await`, then check the contract's own event: `python3 scripts/n3_contract.py check-event <rpc> <txid> 0x<hash> Bid`. The first address `neo-go util convert <hash>` prints is the wrong one (G71, G141); `scripts/review_sends.py` flags a contract payment that skips either step.
- **`nep17 transfer` won't send a transfer your `onNEP17Payment` rejects** (G112): it stops with `can't make transaction: script failed (FAULT state)` and the reason.
- **Extra privnet accounts:** NeoGo's module ships `wallet2.json`, `wallet3.json`, `wallet4.json` next to `wallet1_solo.json` (passwords `two`, `three`, `four`; single-sig `NMUedC8TSV2rE17wGguSvPk9XcmHSaT275`, `NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo`, `NPrB7BmTMYxf9UVroJp4RQExM9tqKmsHTz`). Public keys for throwaway chains only. Fund them from the committee account. **Don't use `Nhfg3Tbpwog…` to check a payout:** it is the single node's validator key, so every block's network fees land on it too.

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `expected *stackitem.ByteArray, actual *stackitem.Buffer` in a neotest `Invoke` | Hash160/`[]byte` read from storage comes back as a Buffer | Compare with `stackitem.NewBuffer(...)` (G62) |
| A method returns Null instead of a number | Unchecked `storage.Get(...).(int)` on a missing key, or a closure reading a captured variable | Nil-check before asserting (G51). Don't capture variables in `func` literals (G52) |
| `FAULT … (ADD): invalid conversion: Null/Integer` | Same causes, followed by arithmetic | Same fixes |
| `failed to parse argument #1: bad parameter type: https` | The CLI reads `type:value`, so a string containing `:` (URLs, JSONPath `$.x`) is split | Prefix it: `string:https://…`, `'string:$.name'` |
| `neo-go contract deploy` waits for input | It asks before relaying | Add `--force` (and `--await` to wait for the block) |
| A script hash from `neo-go util convert` doesn't match neo-cli / explorers | NeoGo calls the display form "LE" and the stored form "BE" (G71) | Use its LE value with `0x` for RPC and C# tools |
| Tokens sent to your contract "succeed" (HALT) but the contract saw nothing | Sent to the reversed-hash address (`util convert`'s first, "BE", line) | `--to <hash as deploy printed it>`, or the **LE** address line (G71) |
| A time-based branch never runs in neotest (`still running` forever) | neotest blocks are 1 ms apart | Add a block with a later `Timestamp` (G122, `advance()` in the auction template) |
| neotest event check: `expected *stackitem.Buffer, actual *stackitem.ByteArray` | Event state is stored as an immutable copy | Use `stackitem.NewByteArray` for Hash160s in events (G62) |
| `neo-go: command not found` after `go install` | Binary is `~/go/bin/cli` | §2 rename, add `~/go/bin` to `PATH` |
