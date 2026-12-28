# Recipe: Build and test an N3 NEP-17 token in Python

**Status:** ✅ Tested end to end, 2026-12-28 (compile, tests, privnet with `scripts/verify_python_mamba.sh`, and **a deploy + mint on TestNet**, §6)
**Tested on:** macOS, Python 3.13.1 · neo3-boa 1.5.0 · boa-test-constructor 0.7.0 (bundled NeoGo node) · neo-mamba 3.3.0. Compile also verified on Linux (Python 3.13.18).
**Automated check:** `scripts/verify_python.sh` reproduces every step.
**Time:** ~1–3 min first run (pip), tests take ~3 s.

## 1. Prerequisites
- **Python 3.13 or 3.14** (neo3-boa requires ≥3.13, <3.15, G47). macOS: `brew install python@3.13`.

## 2. Set up
```bash
cp -R templates/n3-python-nep17 mytoken && cd mytoken
python3.13 -m venv .venv
source .venv/bin/activate
pip install neo3-boa==1.5.0 boa-test-constructor==0.7.0
```

## 3. Compile
```bash
neo3-boa compile mytoken.py --debug --exclude-warnings method_warning
```
Produces `mytoken.nef` (~840 bytes), `mytoken.manifest.json` (declares `NEP-17`; boa fails the build if a standard method is missing or misnamed, G48), and `mytoken.nefdbgnfo`.

## 4. Test
```bash
python -m unittest discover -s tests -v
```
Expected: `Ran 10 tests … OK`:
- metadata and owner
- invalid account asserts
- mint is owner-only
- mint emits `Transfer`
- transfer **without witness → `false`**, and **insufficient balance → `false`** (both with no event, G30)
- successful transfer: event and balances
- zero and self transfers still emit the event
- **a transfer to a contract that rejects in `onNEP17Payment` aborts**
- burn is the holder's own (the owner can't burn other balances) and updates supply

## 5. Customise, then re-run step 3–4
Change `TOKEN_SYMBOL`, `TOKEN_DECIMALS` and `meta.name`. Keep storage prefixes (`b"o"`, `b"s"`, `b"b"`). Add tests for any new method, using `signing_accounts=[...]` for state-changing calls.

## 6. Deploy and call with neo-mamba (✅ run 2026-12-28 on a NeoGo v0.125.0 privnet and on TestNet)
**Tested with:** neo-mamba 3.3.0, neo3-boa 1.5.0, Python 3.13.18, NeoGo v0.125.0 single-node privnet, 2026-12-28. `bash scripts/verify_python_mamba.sh` does all of this (temp venv, compile, privnet, funding, probe) plus the G82 and G83 checks. Huyao is on at block 0 there (G100), as on MainNet and TestNet: deploy 1003185601, mint 6638810, G83 FAULT re-deploy 10.03247488 = sysfee 10.00100577 + netfee 0.03146911. Not run on Neo-Express (signing there needs a key out of the chain file).

1. Start the privnet and fund the deployer: `recipes/n3-go-contract-setup.md` §7, up to and including the GAS transfer (NeoGo's **public** test wallet `wallet1_solo.json`, password `one`).
2. In the venv from §1:
```bash
pip install neo-mamba==3.3.0
```
3. Compile (§2) and run the probe from the folder with `mytoken.nef`:
```bash
NEO_WALLET_PASSWORD=one python /path/to/neo-dev-kb/scripts/probes/python-mamba/deploy_mamba.py http://127.0.0.1:30333 /path/to/wallet1_solo.json Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn mytoken.nef mytoken.manifest.json
```
**Expected:** 6 ✅ lines and exit code 0: account loaded, deploy HALT (gas 1003185601 = 10.03 GAS at genesis policy, Huyao on), `CONTRACT=0x…`, `MYT`/8, `getOwner` = deployer (`b248508f…9eee`), `mint` 1000 HALT with a `Transfer` event (0.0664 GAS), `balanceOf` 1000.

What the probe handles for you:
- NeoGo wallets fail neo-mamba's schema (`name`, per-account `extra`), and the error dumps the wallet's NEP-2 keys (G82).
- **On TestNet** (2026-12-28, NeoGo 0.125.0 node, prices as on MainNet): the same probe deployed token `0x023f369d629def3460a3a38f6a019ba0ee725c8e` for 10.00057187 + 0.00063871 GAS and minted 1000 for 0.00160627 GAS; every check passed in 19 s. Fund the deployer with about 10.1 GAS and check first that the contract isn't there yet (next point).
- `facade.invoke` sends even if the test run FAULTs (G83). Running the probe twice on the same chain sends a deploy that FAULTs with `contract already exists` and is charged 10.03 GAS (sysfee 10.00100577 + netfee 0.03146911); the probe reports ❌ and exits 1.
- Don't measure costs from the deployer's balance on this privnet: its key is also the committee member, so it earns 0.5 GAS per block and the balance drop understates fees by ~1 GAS. Read `sysfee`/`netfee` from `getrawtransaction`.
- neo3-boa exports `get_owner` as `getOwner`; `call_function` without an unwrapper returns the raw result, so read `result.stack[0]`.
- Wrong password: `wallet load failed: Wrong passphrase or key was encrypted with an address version that is not 53`.
- neo-mamba signs fine through NeoGo nodes (G80 is neow3j-only).

## Notes from the run
- The test chain enables hardforks only up to Faun (G50), so gas numbers are approximate.
- `self.call(...)` without `signing_accounts` is a test-invoke (nothing persisted). With it, the call is a real invoke.
- Void contract methods were avoided: `mint`/`burn` return `bool` so `return_type=bool` unwraps reliably.
