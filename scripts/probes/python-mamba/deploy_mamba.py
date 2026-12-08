"""Deploy and call templates/n3-python-nep17 with neo-mamba, signing from a NEP-6 wallet file + password.

Usage: NEO_WALLET_PASSWORD=... python deploy_mamba.py <rpc> <wallet.json> <address> <nef> <manifest>
Tested 2026-11-25: neo-mamba 3.3.0, neo3-boa 1.5.0, NeoGo v0.123.0 privnet with NeoGo's public test wallet.
Prints no key material. Exit code 0 only if every check passed."""
import asyncio
import json
import os
import sys

from neo3.api.helpers.signing import sign_with_account
from neo3.api.wrappers import ChainFacade, GenericContract, NEP17Contract
from neo3.contracts import manifest, nef
from neo3.network.payloads.verification import Signer, WitnessScope
from neo3.wallet import wallet


def load_account(path: str, address: str, password: str):
    data = json.load(open(path))
    # neo-mamba's schema requires a wallet "name" and a per-account "extra"; NeoGo wallets omit both (G82).
    data.setdefault("name", "wallet")
    for a in data["accounts"]:
        a.setdefault("extra", None)
    try:
        # One password per account. Accounts with another password would fail here: drop them from data first.
        w = wallet.Wallet.from_json(data, passwords=[password] * len(data["accounts"]))
    except Exception as e:  # jsonschema errors print the whole wallet incl. NEP-2 keys: keep the first line only
        raise SystemExit(f"wallet load failed: {str(e).splitlines()[0]}")
    return next(a for a in w.accounts if a.address == address)


async def main(rpc, wpath, address, nef_path, man_path) -> int:
    ok = True

    def check(label, cond, detail=""):
        nonlocal ok
        ok &= bool(cond)
        print(("  ✅ " if cond else "  ❌ ") + label + (f" ({detail})" if detail else ""))

    acc = load_account(wpath, address, os.environ["NEO_WALLET_PASSWORD"])
    check("account loaded from NEP-6 + password", not acc.is_watchonly, acc.address)
    facade = ChainFacade(rpc_host=rpc)
    facade.add_signer(sign_with_account(acc), Signer(acc.script_hash, WitnessScope.CALLED_BY_ENTRY))

    r = await facade.invoke(GenericContract.deploy(nef.NEF.from_file(nef_path),
                                                   manifest.ContractManifest.from_file(man_path)))
    check("deploy HALT", r.state == "HALT", f"tx {r.tx_hash}, gas {r.gas_consumed}, exception {r.exception}")
    if r.state != "HALT":  # e.g. "contract already exists" when re-deploying the same NEF from the same sender
        return 1
    h = r.result
    print(f"CONTRACT=0x{h}")
    token, c = NEP17Contract(h), GenericContract(h)

    sym = (await facade.test_invoke(token.symbol())).result
    dec = (await facade.test_invoke(token.decimals())).result
    check("symbol/decimals", (sym, dec) == ("MYT", 8), f"{sym}, {dec}")
    # neo3-boa exports snake_case names as camelCase: get_owner -> getOwner
    # call_function without a result unwrapper returns the raw ExecutionResultResponse: read the stack yourself
    owner = await facade.test_invoke(c.call_function("getOwner"))
    got = owner.result.stack[0].as_uint160() if owner.state == "HALT" else owner.exception
    check("getOwner == deployer", got == acc.script_hash, str(got))

    m = await facade.invoke(c.call_function("mint", [acc.script_hash, 1000]))
    ev = [n.event_name for n in m.result.notifications]
    check("mint 1000 HALT + Transfer event", m.state == "HALT" and "Transfer" in ev, f"gas {m.gas_consumed}")
    bal = (await facade.test_invoke(token.balance_of(acc.script_hash))).result
    check("balanceOf(deployer) == 1000", bal == 1000, str(bal))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main(*sys.argv[1:6])))
