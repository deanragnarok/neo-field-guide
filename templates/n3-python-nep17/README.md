# Template: N3 NEP-17 token in Python (neo3-boa)

Minimal, safe NEP-17 token. The owner (deployer) can mint, holders can transfer and burn their own tokens (no owner burn, so the owner can't destroy anyone's balance), storage keys are prefixed, and the contract rejects incoming tokens.

| Status | Detail |
|---|---|
| ✅ Compiles | neo3-boa 1.5.0, Python 3.13 (2026-11-18). Manifest declares `NEP-17`; boa enforced the standard's method set at compile time. |
| ✅ Tests | 10 tests pass (boa-test-constructor 0.7.0 / bundled NeoGo, Python 3.13.1, macOS, 2026-11-18) |

## Use
```bash
python3.13 -m venv .venv && source .venv/bin/activate      # Python 3.13 or 3.14 only
pip install neo3-boa==1.5.0 boa-test-constructor==0.7.0
neo3-boa compile mytoken.py --debug
python -m unittest discover -s tests -v
```

## What the tests cover
Metadata; invalid account asserts; mint is owner-only; mint emits `Transfer(null → to)`; transfer without witness and with insufficient balance **returns `false`** (no event); successful transfer event and balances; zero/self transfers still emit the event; a transfer to a contract whose `onNEP17Payment` aborts reverts the whole transfer; the owner can't burn a holder's tokens, the holder can, and supply drops.

## Customise
- Change `TOKEN_SYMBOL`, `TOKEN_DECIMALS` and `meta.name`.
- To accept GAS in this contract, replace `on_nep17_payment`'s `abort()` with a `runtime.calling_script_hash == GasToken.hash` check (token-standards §4).
- Keep the `b"o"`, `b"s"`, `b"b"` prefixes, or move everything to your own (G33 idea, G31 key length).
