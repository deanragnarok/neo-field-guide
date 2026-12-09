# Gotchas: Python (neo3-boa, boa-test-constructor, neo-mamba)

Read this when the task involves neo3-boa contracts, their tests, neo-mamba clients. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

<a id="g47"></a>
### G47 · Python
**Gotcha:** Tutorials and older examples import from `boa3.builtin.*` (pre-1.0 API). neo3-boa **1.x** uses **`boa3.sc.*`** (`boa3.sc.runtime`, `.storage`, `.compiletime`, `.contracts`, `.types`, `.utils`). Also **neo3-boa needs Python ≥3.13 and <3.15**.

**Fix:** Use the `boa3.sc` imports from `concepts/python-contracts.md`. Create the venv with `python3.13`/`python3.14`.

**Confirmed:** neo3-boa 1.5.0 package + METADATA, 2026-11-18

<a id="g48"></a>
### G48 · Python
**Gotcha:** neo3-boa puts Python function names in the manifest **verbatim** (`def Main` → `Main`, `def balance_of` → `balance_of`). Unlike C#, there's no camelCasing, so NEP-17/11 methods come out wrong.

**Fix:** Use `@public(name="balanceOf", safe=True)` etc. Declaring `meta.supported_standards = ["NEP-17"]` makes the compiler fail on missing/misnamed standard methods.

**Confirmed:** manifests compiled with neo3-boa 1.5.0, 2026-11-18

<a id="g49"></a>
### G49 · Python
**Gotcha:** neo3-boa 1.5.0 has **no `Notary` or `Treasury` native wrappers** (Echidna/Faun contracts).

**Fix:** Call them by hash with `call_contract(UInt160(...), "method", [args])` and add a manifest permission.

**Confirmed:** `boa3/sc/contracts/` in 1.5.0, 2026-11-18

<a id="g50"></a>
### G50 · Python testing
**Gotcha:** boa-test-constructor's bundled NeoGo test chain enables hardforks **up to Faun only, not Gorgon** (`boaconstructor/data/protocol.unittest.yml`), runs 100 ms blocks and uses NeoGo default fees.

**Fix:** Treat VM-edge-case and gas results as approximate. Confirm on Neo-Express (`policy sync`) or TestNet.

**Confirmed:** boa-test-constructor 0.7.0 package, 2026-11-18

<a id="g82"></a>
### G82 · Python SDK / wallets
**Gotcha:** **neo-mamba 3.3.0 can't load a NeoGo NEP-6 wallet**: `Wallet.from_file` fails JSON-schema validation with `'name' is a required property`, then (after adding it) `'extra' is a required property` (per account). NEP-6 doesn't require either and NeoGo omits both. Worse, the `jsonschema` error message **prints the whole wallet, including every NEP-2 encrypted key**, so an unhandled error puts them in logs/CI output. `from_json` also needs **one password per account** (`passwords=[pw] * n`).

**Fix:** Load the JSON yourself, `setdefault("name", …)` and per-account `setdefault("extra", None)`, then `Wallet.from_json(data, passwords=[…])`, and catch the exception and print only its first line. See `scripts/probes/python-mamba/deploy_mamba.py`.

**Confirmed:** Run 2026-11-25: neo-mamba 3.3.0 + NeoGo v0.123.0 `wallet1_solo.json` (public test wallet, so nothing sensitive was printed); schema `required` lists in `neo3/wallet/wallet.py` and `account.py`

<a id="g83"></a>
### G83 · Python SDK
**Gotcha:** **neo-mamba's `ChainFacade.invoke` sends a transaction even when its test run FAULTs**, and you pay for it. `calculate_system_fee` copies the test run's `gas_consumed` and never checks the state. Re-running a deploy of an already deployed NEF from the same sender sent a tx that FAULTed on chain (`contract already exists`) and **cost 10.05 GAS** (sysfee 10.0108 + netfee 0.0404 at genesis policy; the deploy fee is charged before the check). neow3j and the neo-go CLI refuse to send in this case.

**Fix:** `await facade.test_invoke(…)` first and only `invoke` on `HALT`, or check `receipt.state` and treat it as an error. For deploys, check `getcontractstate` for the hash first. Tools that send a FAULTing transaction and charge for it: `neoxp contract run` (G172), `neoxp policy set` on Neo-Express 3.10.1 (G65), neo-mamba `facade.invoke` (G83), `neo-go contract invokefunction --force` (G112, G146). Security review §0 step 5 (rule `MAMBA-INVOKE-UNTESTED`).

**Confirmed:** Run 2026-11-25 on a NeoGo v0.123.0 privnet (receipt state FAULT, gas 1001075800); **re-confirmed 2026-11-26 by `scripts/verify_python_mamba.sh` step 5** (FAULT tx on chain, fees read from `getrawtransaction`); **2026-12-03 on NeoGo v0.124.0** (Huyao on, G100): still sent and charged, 10.03223488 GAS; source `neo3/api/helpers/txbuilder.py calculate_system_fee`
