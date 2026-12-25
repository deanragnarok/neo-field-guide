# Recipe: deploy and call an N3 contract on TestNet from an agent (neo-go CLI)

**Status:** ✅ Tested 2026-12-03 (macOS arm64), unattended, with `bash scripts/verify_testnet_deploy.sh` **before Huyao** (heights 21,550,542–21,550,602), and again 2026-12-04 **after Huyao** (heights 21,584,078–101, same contract, no redeploy); both sets of costs are in the table. Re-run 2026-12-12 with the current script (stops with exit 3 instead of deploying) on the current build `0xd0f396…8a6d` (heights 21,773,715–753): every check passes, same post-Huyao fees. Re-run 2026-12-14 (heights 21,828,305–341) with RPC lists, a dead node first in each: it picked the next node, every check passed, same fees (0.00373657 GAS for the three calls). Re-run 2026-12-25 with neo-go v0.125.0 (heights 22,155,003–010; NSPCC on NeoGo 0.125.0, `seed1t5` on Neo 3.11.6): every check passed, same fees. Tools: neo-go **v0.124.0** (`go install`), .NET SDK 11.0.100 (`DOTNET_ROLL_FORWARD=Major`, G24), devpack/Testing **3.11.3**. Network: **N3 TestNet T5** (magic 894710606; Huyao fork height 21,560,000, live 2026-12-03 17:46:56 UTC; G69). RPCs: lists, the first node that answers with the TestNet magic is used (`N3_RPC`, default NSPCC `https://rpc.t5.n3.nspcc.ru:20331`, then COZ `testnet1`/`testnet2`, all NeoGo 0.124.0; `N3_RPC_CS`, default `seed1t5`–`seed3t5`, C# Neo 3.11.3, for the cross-check). A node of another network stops the script before anything is signed. Reads fail over to the next node; sends stay on the chosen node and are never repeated: if a send's outcome can't be read, the script says "outcome unknown", exits 4, and you check that tx hash later instead of re-running (G181). **No second deploy:** before deploying, every reachable node in both lists must report the contract missing (a node that is behind can't trigger a duplicate), and a sent deploy's tx hash is kept in `~/.local/state/neo-dev-kb/testnet-deploy-pending-<hash>` until its outcome is known; while that file names a tx no node has a result for, the script refuses to deploy. A duplicate deploy FAULTs (the contract exists) but its ≥ 10 GAS system fee is still charged. Checked 2026-12-14: a planted pending tx with no result stops at step 2 with nothing sent; a settled one is cleared and the run continues (all passed).
**Task it answers:** "deploy my contract to TestNet and call it", unattended, with a wallet the agent may sign with but must never read.
**A deploy is never sent on its own:** when the contract isn't on TestNet yet (first run, or the template changed, so the hash changed), `verify_testnet_deploy.sh` prints the estimated cost (≈ 10.0006 GAS system fee + ≈ 0.001 GAS network fee on 2026-12-08) and stops with exit code 3. Re-run with `DEPLOY=1` to deploy.
**Code:** the contract is `templates/n3-dapp-nep17` (DemoToken, C# NEP-17, owner-only mint); `scripts/verify_testnet_deploy.sh` does every step below; `scripts/probes/n3-testnet/n3rpc.py` is the read-only RPC helper it uses (stdlib, fresh request id per call, G70).

## 0. The wallet (set up by a person, once)
An agent never creates, reads or prints keys. The person creates a NEP-6 wallet with neo-go, funds it from the TestNet faucet or another account, and writes a **wallet config** file that neo-go reads with `--wallet-config`:
```yaml
Path: "/Users/<you>/.neo-go/wallets/n3-account.json"
Password: "<the wallet password>"
```
Both files `chmod 600`, their folder `700`. The agent only passes the file path: `--wallet-config ~/.neo-go/wallets/n3-account.yml`. **Never** `cat`, copy or commit either file, and never run `wallet dump` / `export` on it. For a person at the keyboard, `-w <wallet.json>` and typing the password works the same.

## 1. Build and unit-test the contract
```bash
cp -R templates/n3-dapp-nep17 /tmp/mytoken && cd /tmp/mytoken/contract
```
```bash
DOTNET_ROLL_FORWARD=Major dotnet test DemoToken.sln -m:1
```
`Passed: 9`. If it fails with `…/obj/DemoToken.csproj.nuget.g.props' already exists`, run it again on a clean tree (G29: seen again 2026-12-03 even with `-m:1`). NEF and manifest: `DemoToken/bin/sc/`.

## 2. Check the network before you sign anything
```bash
curl -s https://rpc.t5.n3.nspcc.ru:20331 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getversion","params":[]}'
```
`protocol.network` must be **894710606** (TestNet T5); MainNet is 860833102. The script stops on any other value before it signs anything. Read the balance with `neo-go wallet nep17 balance -w <wallet.json> -r <rpc> --token GAS` (reading needs no password).

Live policy on 2026-12-03 (TestNet = MainNet values, G18): `getMinimumDeploymentFee` 10 GAS, `getExecPicoFeeFactor` 10000, `getFeePerByte` 20, `getStoragePrice` 1000. Huyao was already *listed* in NeoGo's `getversion` hardforks at height 21,550,485 even though it activates at 21,560,000 (the list is the configured forks, not the active ones).

## 3. Know the contract hash before deploying
```bash
neo-go contract calc-hash -s <deployer address> --in DemoToken/bin/sc/DemoToken.nef -m DemoToken/bin/sc/DemoToken.manifest.json
```
It prints `Contract hash: <hex>` without `0x` (take `awk '{print "0x"$NF}'`). Give the deployer as an **address**: `neo-go util convert`'s "BE ScriptHash" line is the stored byte order, and with `0x` it names a different account, so a dry run silently deploys to another hash (G141).
(`--in`, not `-i`, although the help says `-i`: G112.) The hash depends only on deployer + NEF checksum + contract name, so a second deploy of the same build from the same account fails. Check whether it exists first: RPC `getcontractstate` → `Unknown contract` (-102) means it doesn't exist yet; if it does exist, compare `nef.checksum`.

## 4. Test-run, then deploy
Test-run the deploy for free: RPC `invokefunction` on ContractManagement `0xfffdc93764dbaddd97c48f252a53ea4643faa3fd`, method `deploy`, params `[{"type":"ByteArray","value":<NEF base64>},{"type":"String","value":<manifest text>}]`, signer `[{"account":"<deployer 0x… hash>","scopes":"CalledByEntry"}]` (`n3rpc.py <rpc> testdeploy <nef> <manifest> <address>`). Expect `HALT`, gasconsumed **10.00132909** GAS (NeoGo 0.124.0 and C# 3.11.3 gave the same).

**Going further for free: deploy and call in one test run.** `invokescript` with a script that calls `ContractManagement.deploy` and then the new contract's methods runs the contract against **live state at live prices** without a wallet or any GAS: the new contract exists inside that test run. `scripts/probes/n3-testnet/dryrun_deploy.py <rpc> <nef> <manifest> <sender 0x… hash> <hash from calc-hash> --case 'name:method:[args]'` builds the script and prints each case's gas over a deploy-only baseline. Each test run starts from the chain state, so state written in one case isn't there in the next; put dependent calls in one case (`m1:[…];m2:[…]`). Run 2026-12-04 on TestNet and MainNet, C# and NeoGo nodes (`scripts/check_tempstorage_live.sh`, `n3-temporary-storage.md` §"On live networks"); both node types accepted a test run of 10.0004 GAS. Use it to measure costs before paying the 10 GAS deploy, or to see whether a feature exists on a network (G90).

Then:
```bash
neo-go contract deploy -r https://rpc.t5.n3.nspcc.ru:20331 --wallet-config ~/.neo-go/wallets/n3-account.yml -a <deployer address> -i DemoToken/bin/sc/DemoToken.nef -m DemoToken/bin/sc/DemoToken.manifest.json --force --await
```
Any node from G181's list works for `-r`; use one that answers `getversion` with magic 894710606.
**Flags go before the positional arguments** (G112). `--force` skips the confirmation prompt **and ignores a FAULTing test run**, so only use it after your own test run HALTed. `--await` waits for the block and prints `VMState: HALT` and `Contract: <hash>`.

**Result 2026-12-03:** ⚠️ this run deployed an earlier build that still had the template's `Verify() => IsOwner()` (its owner can sign as the contract and move anything at its address), so don't use it for anything that holds funds; the current build without `verify` is `0xd0f396d094bd56733ac27591fed9ce48410e8a6d` (`templates/n3-dapp-nep17/web/config.testnet-demo.json`). Contract **`0xd6df456ceba6ce48ba9168489999e8da86afd446`** (DemoToken, id 7737, NEF checksum 2237466314), deploy tx **`0x9d0ac684c96ad1def745b46af7799ea3ff1a4ec837043987b57a2553b7162a90`**, block 21,550,546: sysfee **10.00132909** + netfee **0.00105104** = **10.00238013 GAS**. The contract's owner is the deployer (`getOwner` stack bytes `DOqLqT9BjsccviywA0510gMR1AY=` = `0x06d41103…ea0c` reversed, G12/G71).

## 5. Call it: test-run, send, check
For every state-changing call: (a) test-run with RPC `invokefunction` and the signer; (b) send with `neo-go contract invokefunction`; (c) read the app log and check `vmstate` **and** the return value **and** the `Transfer` event (G30: a failed NEP-17 transfer HALTs with `false`).
```bash
neo-go contract invokefunction -r https://rpc.t5.n3.nspcc.ru:20331 --wallet-config ~/.neo-go/wallets/n3-account.yml -a <owner> --force --await <contract hash> mint <owner> 100000000000 -- <owner>:CalledByEntry
```
```bash
neo-go contract invokefunction -r https://rpc.t5.n3.nspcc.ru:20331 --wallet-config ~/.neo-go/wallets/n3-account.yml -a <owner> --force --await <contract hash> transfer <owner> <to> 150000000 nil -- <owner>:CalledByEntry
```
`<contract hash>` is your deployed contract (the current DemoToken build on TestNet is `d0f396d094bd56733ac27591fed9ce48410e8a6d`; neo-go accepts it with or without `0x`). Amounts are raw units (8 decimals: 100000000000 = 1000 DEMO). Addresses are taken as Hash160; `nil` is the `data` argument (Any/null). The signer after `--` uses `CalledByEntry` (the narrowest scope that works for a direct call; never `Global`). (`neo-go wallet nep17 transfer` is the exception to the return-value check: its script ends with `ASSERT`, so the stack is empty on HALT and HALT means `true`; check HALT + the `Transfer` event, G30.)

**If the outcome is unclear, don't run the deploy, mint or transfer again.** A connection error after neo-go sent, an `--await` that times out, or check-event exit 3 all mean *unknown*, not failed: a re-run builds a new transaction and pays twice (G181). Look the txid up with `python3 scripts/n3_contract.py check-event <rpc1>,<rpc2> <txid> <contract>` (or `getapplicationlog` on another node) and send again only after the tx's ValidUntilBlock has passed with no node holding it. For a send you may have to retry, build it with `scripts/n3_multicall.py` first (`recipes/n3-neogo-multicall.md`): the hash is known before sending, and re-running `neo-go wallet sign` on the same `ctx.json` re-sends the same transaction.

**Free checks run before the real calls (test runs, nothing sent):** `symbol` = `DEMO`, `decimals` = 8; `mint` with another signer → `FAULT … No Authorization!`; `transfer` of balance + 1 → `HALT` with `false` (the G30 trap a wallet's `abortOnFail` turns into a FAULT).

**Results** (each HALT, return value checked, `Transfer` event present, and the **same app log on the C# node** `seed1t5`, compared field by field):

| Call | Conditions | Tx | sysfee + netfee (GAS) |
|---|---|---|---|
| mint 1000 DEMO to the owner | pre-Huyao, new keys | `0xa2d26eced1d131f9890a58975a05b84c27c4fddd4c5af830a39f3d2b5bb1ba61` | 0.00338330 + 0.00037284 |
| transfer 1.5 DEMO → `Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn` | pre-Huyao, new keys | `0x9bca1b211dc1064566e687b186dceb60f0cb560ce46fd36a903aadcbe6306c93` | 0.00308733 + 0.00037744 |
| transfer 10 DEMO → a NeoLine TestNet address `<maintainer's NeoLine address>` | pre-Huyao, new keys | `(tx omitted)` | 0.00308733 + 0.00037744 |
| mint 1000 DEMO | pre-Huyao, keys exist | `0x2543dae86d7f5a2ba37944f0ecb2579541ae58b82f59624692adbda7e0aca131` | 0.00326703 + 0.00037284 |
| transfer 1.5 DEMO | pre-Huyao, keys exist | `0x5932cf2fcced4a5febba1fc49df56405c0ea8578e6a3dcc029414fe8c9c98391` | 0.00292920 + 0.00037744 |
| transfer 10 DEMO | pre-Huyao, keys exist | `0x9e1e93aaae3f5d7460592cc90afb0399884bc44522dee16e9776db6fa01cd6f8` | 0.00292920 + 0.00037744 |
| mint 1000 DEMO, **after Huyao** | post-Huyao | `0x0a2cc9daa051ad9b376f2913b4687b63cb8cbbd0ab3d72005d8057e2e40d97b3` | **0.00122276 + 0.00006831** |
| transfer 1.5 DEMO, after Huyao | post-Huyao | `0xab7e90a74b60cc9aeaa34676a973ec3cbfab17f4033ee1d39ec66b400d245397` | **0.00114484 + 0.00007291** |
| transfer 10 DEMO, after Huyao | post-Huyao | `(tx omitted)` | **0.00115484 + 0.00007291** |

Calls on existing storage keys (balances, total supply) are cheaper than the first calls: a new key is charged for its whole key + value, an existing one only for the change (roughly), so the first calls that touch an account cost more. The three calls together cost ≈ **0.0103–0.0107 GAS** before Huyao. Compare the local privnet with genesis policy in `recipes/n3-dapp-nep17.md` §4: mint 0.067 GAS there, ≈ 20× dearer (G18/G19). The **pre-Huyao** figures are only for reading older costs. **Post-Huyao** figures are what TestNet and MainNet charge: mint sysfee −63 %, transfer −61 %, netfee −82 %, so the three calls cost ≈ **0.0037 GAS** (measured 0.00373657). **Same figures on 2026-12-12** on the current build `0xd0f396…8a6d` (id 7738, no redeploy, `verify_testnet_deploy.sh` all checks pass, app logs identical on `seed1t5`): mint `0x27632c0983acb0966ae52028589a6a81b629b4483d2fc7b2d61e614c353e68c1` 0.00122276 + 0.00006831, transfers `0xfafac341677dad2c7fd8482378a0c6e1195c8096e2dcdc63fd6de4facbd3a224` 0.00114484 + 0.00007291 and `0x055a973d83a9109c53df4d331400073a3488db4e0c8ff29b72aca096cceef733` 0.00115484 + 0.00007291, together 0.00373657. **MainNet costs the same:** a free test run of DemoToken's deploy, `mint` and `transfer` gave identical gas on `seed1.neo.org`, COZ `mainnet1` and `seed1t5.neo.org` (2026-12-25; deploy 10.00059579, first `mint` 0.00150281), and a single-signature network fee is priced the same too (G182).


## 6. Use the page with the TestNet token
`templates/n3-dapp-nep17/web/config.testnet-demo.json` points at the TestNet DemoToken. Serve `web/` (`python3 -m http.server 8001 --bind 127.0.0.1`) and open `http://localhost:8001/?config=config.testnet-demo.json` with a NeoLine wallet on TestNet. Each run of `verify_testnet_deploy.sh` sends that NeoLine address 10 DEMO on this token. Not opened in a browser yet; the page's code is the one tested in `recipes/n3-dapp-nep17.md`.

## Failure modes
- `Required flag "rpc-endpoint" not set`, or a test run that FAULTs with `method not found: <method>/<n+1>`: a flag after the positional arguments (G112).
- Deploy HALTs on the test run but the contract hash already exists: same deployer + NEF + name; bump the version in the contract or deploy from another account.
- `--await` with a C# node on 3.11.3 and deep notifications can say "not accepted" for a HALTed tx (G93); DemoToken's events are flat.
- COZ `testnet1` was down / incomplete on 2026-12-03 (G111): use NSPCC or `seed1t5`/`seed3t5.neo.org:20332`; COZ endpoints also need a `User-Agent` (G15) and a fresh request id per call (G70).
- Transactions are valid for `MaxValidUntilBlockIncrement` blocks (≈ 4.8 h at 3 s, G17); neo-go sets it.
