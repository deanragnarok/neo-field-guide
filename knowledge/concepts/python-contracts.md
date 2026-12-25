# Writing Neo N3 Contracts in Python (neo3-boa)

**Sources:** `CityOfZion/neo3-boa` (master 2026-02-12, PyPI **1.5.0**), its `boa3_test/examples/`, the installed package source, `CityOfZion/boa-test-constructor` (PyPI 0.7.0, 2026-02-02), `CityOfZion/neo-mamba` (PyPI **3.3.0**, 2026-10-01).
**Compile-verified ✅ 2026-11-18** (Linux, Python 3.13.18): the `hello_world`, `simple_nep17`, `nep17` and `nep11_non_divisible` examples compile, and so does an API-check contract using every call shown below (`storage.get/put_int|uint160|bool|str`, `runtime.check_witness|calling_script_hash|script_container`, `GasToken.hash`, `UInt160/UInt256/ECPoint`).
**Unit tests ✅ 2026-11-18** (macOS, Python 3.13.1): the template's 10 tests pass against boa-test-constructor's bundled NeoGo node. See `recipes/n3-python-nep17.md`.
**Gotchas for this area:** the core list in [`../gotchas.md`](../gotchas.md), then [`gotchas/python.md`](../gotchas/python.md).

---

## 1. Toolchain

| Piece | Package | Notes |
|---|---|---|
| Compiler | `neo3-boa` 1.5.0 (`pip install neo3-boa`) | **Requires Python 3.13 or 3.14.** CLI: `neo3-boa compile file.py` |
| Testing | `boa-test-constructor` 0.7.0 | `unittest`-style async tests against a **real NeoGo node** bundled in the wheel (in-memory chain, 100 ms blocks) |
| SDK (deploy/invoke) | `neo-mamba` 3.3.0 (import name **`neo3`**) | `ChainFacade`, `GenericContract`, wallets, NEP-17/11 wrappers |
| Docs | dojo.coz.io/neo3/boa | API reference: `docs/source/auto-package/` in the repo |

```bash
python3.13 -m venv .venv && source .venv/bin/activate
pip install neo3-boa boa-test-constructor            # boa-test-constructor pulls in neo-mamba
neo3-boa compile contract.py --debug                 # writes contract.nef, contract.manifest.json, contract.nefdbgnfo
```
CLI options: `-db/--debug` (debug info for NeoDebug), `-o/--output-path`, `--project-path`, `-e/--env`, `--no-failfast`, `--exclude-warnings type_casting method_warning …`.
The NEF header records the compiler: `NEF3neo3-boa by COZ-1.5.0`.

**Coming, not released: a contract compiler inside neo-mamba** (from source, not run-verified; read 2026-12-14 at `CityOfZion/neo-mamba` `master` `440bf6a`). Since 2026-05 neo-mamba's `master` has its own Python contract compiler (`neo3/compiler`, contract API under `neo3.sc`, command in `cli/cmd_compile.py` that writes `<name>.nef` and `<name>.manifest.json`; about 30 compiler commits, the latest 2026-12-07). The repo has a migration guide, `docs/migrate_boa_mamba.md`: imports move from `boa3.sc.*` to `neo3.sc.*`, events become an `@event("Name")` decorator, manifest metadata becomes a `ContractManifest(...)` call, and boa's `to_int`/`to_bytes`/`to_str`/`to_bool` give way to plain `int()`/`bytes()`/`str()`/`bool()`. **It isn't in any release:** PyPI's neo-mamba 3.3.0 (tag 2025-12-23) has no `neo3/compiler`, and `pyproject.toml` on `master` still says 3.3.0. Until it ships, write contracts with neo3-boa 1.5.0 as this file describes. When a neo-mamba release includes it, check this section against the released docs before using it.

## 2. Contract anatomy (neo3-boa 1.x API)

```python
from typing import Any
from boa3.sc import runtime, storage
from boa3.sc.compiletime import NeoMetadata, public
from boa3.sc.contracts import ContractManagement, GasToken
from boa3.sc.types import UInt160
from boa3.sc.utils import Nep17TransferEvent, abort, call_contract   # check_witness is runtime.check_witness

def manifest_metadata() -> NeoMetadata:           # any top-level function returning NeoMetadata
    meta = NeoMetadata()
    meta.name = "MyToken"                          # default = file name
    meta.supported_standards = ["NEP-17"]
    meta.add_permission(methods=["onNEP17Payment"])
    meta.author = "…"; meta.description = "…"; meta.email = "…"
    return meta

on_transfer = Nep17TransferEvent                   # events are module-level

@public(name="balanceOf", safe=True)               # ← set NEP names explicitly (G48)
def balance_of(account: UInt160) -> int:
    assert len(account) == 20
    return storage.get_int(b"b" + account)         # prefix your keys (see §4)

@public
def _deploy(data: Any, update: bool):
    if not update:
        storage.put_uint160(b"owner", runtime.script_container.sender)
```

- **Imports:** v1.x uses `boa3.sc.*` (`runtime`, `storage`, `compiletime`, `contracts`, `types`, `utils`, `math`). Pre-1.0 tutorials use `boa3.builtin.*`. Don't copy those (G47).
- **`@public`** exposes a method. `@public(safe=True)` makes it read-only. `@public(name="…")` sets the ABI name.
- **Method names are not camelCased.** `def Main()` shows up as `Main`. NEP-17/11 need `name="balanceOf"`, `"totalSupply"`, `"onNEP17Payment"` and so on (G48).
- **Permissions:** boa **infers permissions for calls it can resolve** (e.g. it added `ContractManagement.getContract` automatically). Add the rest with `meta.add_permission(contract=…, methods=[…])`.
- **Declared standards are enforced at compile time.** With `meta.supported_standards = ["NEP-17"]`, a missing method fails the build (`ERROR: 'NEP-17': Missing 'symbol' method definition 'safe public () -> str'`).
- Authorisation is `runtime.check_witness(account)`. Caller is `runtime.calling_script_hash`. Native hashes are `GasToken.hash` and so on.
- `len(some_str)` compiles to a `StdLib.strLen` call (counts code points, not bytes; G98), and the permission is added automatically. For the byte length use `len(to_bytes(some_str))` with `from boa3.sc.utils import to_bytes` (run 2026-12-25, neo3-boa 1.5.0); `some_str.to_bytes()` doesn't compile.
- The ABI gets a compiler-generated `_initialize` when there are module-level variables to initialise (same as C#, G27).
- Native contract wrappers in `boa3.sc.contracts`: `ContractManagement`, `CryptoLib`, `GasToken`, `LedgerContract`, `NeoToken`, `OracleContract`, `PolicyContract`, `RoleManagement`, `StdLib`. **There's no `Notary` or `Treasury` wrapper in 1.5.0** (Echidna/Faun features). Call them with `call_contract(hash, method, args)` (G49).

## 3. Language rules
- Type hints are **required** (the compiler is type-driven). Use `int` (arbitrary precision), `bool`, `str`, `bytes`, `list`, `dict`, `UInt160`, `UInt256`, `ECPoint`, `Any`, `X | None`.
- `assert cond` faults the tx. `abort()` faults unconditionally. Exceptions can be raised and caught within the same execution.
- No floats, no imports outside `boa3` (plus `typing` and your own modules), no async, no reflection.
- Compiler warnings to take seriously:
  - `type_casting`: `cast()` / `Union` narrowing can fault at runtime.
  - `storage.put_int` / `get_int` warnings: they use **little-endian signed** encoding. Fine if you only read them back with `get_int`, but other languages' readers must match.

## 4. Storage
`storage.get/put/delete/find` plus typed helpers `get_int/put_int`, `get_str/put_str`, `get_uint160/put_uint160`, `get_bool/put_bool`…, and `storage.find(prefix, options)` for iteration.
**Prefix every key.** The boa examples store balances under the raw 20-byte account (`storage.get_int(account)`), which can collide with any other 20-byte key. Use `b"b" + account`, `b"o"` (owner) and so on, and remember the 64-byte key limit (G31).

## 5. Testing with boa-test-constructor
```python
from boaconstructor import SmartContractTestCase, AbortException, AssertException
from neo3.api.wrappers import GenericContract
from neo3.contracts.contract import CONTRACT_HASHES

class MyTokenTest(SmartContractTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.user = cls.node.wallet.account_new("alice")
        asyncio.run(cls.asyncSetupClass())
    @classmethod
    async def asyncSetupClass(cls):
        cls.genesis = cls.node.wallet.account_get_by_label("committee")
        await cls.transfer(CONTRACT_HASHES.GAS_TOKEN, cls.genesis.script_hash, cls.user.script_hash, 100, 8)
        cls.contract_hash = await cls.deploy("./resources/mytoken.nef", cls.genesis)
        cls.contract = GenericContract(cls.contract_hash)
    async def test_symbol(self):
        result, _ = await self.call("symbol", return_type=str)
        self.assertEqual("MYT", result)
```
Run with `python -m unittest -v`. `self.call(method, args, return_type=…, signing_accounts=[…])` returns `(result, notifications)`. Failures raise `AbortException` / `AssertException`.
⚠️ The bundled test node's protocol enables hardforks **up to Faun only, not Gorgon** (`boaconstructor/data/protocol.unittest.yml`), so VM behaviour can differ slightly from MainNet (G50). Fees are also NeoGo defaults, so don't trust absolute gas numbers (same idea as G19).

## 6. Deploy and invoke (neo-mamba)
```python
from neo3.api.wrappers import ChainFacade, GenericContract
from neo3.api.helpers.signing import sign_with_account
from neo3.contracts import nef, manifest
from neo3.network.payloads.verification import Signer

facade = ChainFacade(rpc_host="https://testnet1.neo.coz.io:443")
facade.add_signer(sign_with_account(account), Signer(account.script_hash))   # default scope CalledByEntry
receipt = await facade.invoke(GenericContract.deploy(nef.NEF.from_file("c.nef"),
                                                    manifest.ContractManifest.from_file("c.manifest.json")))
contract = GenericContract(receipt.result)
r = await facade.test_invoke(contract.call_function("symbol"))       # free read
```
**Run 2026-11-25** (neo-mamba 3.3.0, NeoGo privnet, `scripts/probes/python-mamba/deploy_mamba.py`, Python recipe §6): deploy, reads and mint work. Watch for G82 (NeoGo NEP-6 wallets fail neo-mamba's schema; the error prints the NEP-2 keys) and **G83 (`invoke` sends FAULTing txs and you pay; `test_invoke` first)**. Load a wallet with `Wallet.from_json(data, passwords=[pw] * len(accounts))`.

More in `neo-mamba/examples/`: `nep17-transfer.py`, `nep17-airdrop.py`, `nep-11-airdrop.py`, `vote.py`, `contract-deploy-update-destroy.py`.
⚠️ Python's default HTTP user agent can get **403** from COZ RPCs (G15). aiohttp's UA isn't tested yet. If you get 403, use `seed1t5.neo.org:20332` or set a UA.

## 7. Examples worth copying (`boa3_test/examples/`)
`simple_nep17.py` (minimal), `nep17.py` (owner mint/burn/update), `nep11_non_divisible.py` (full NFT with pause, update, royalties as **`getRoyalties`** in GhostMarket style, not NEP-24 `royaltyInfo` (G32)), `wrapped_gas.py`/`wrapped_neo.py`, `amm.py`, `htlc.py`, `ico.py`, `update_contract.py`.
