#!/usr/bin/env python3
"""Free test runs of the N3 NeoFS contract's withdraw(user, 1): nothing is signed or sent. Shows the fee transfers
(1 GAS to each alphabet node, G147) and the scope it needs (G148); a test run accepts any signer.
TestNet user = n3-account (an ordinary account with > 7 GAS): CalledByEntry alone FAULTs on the fee transfer.
MainNet user = the contract's own hash (it holds the deposits): only the fee count means anything there, because a
contract may always move its own GAS, so CalledByEntry alone passes. Checked 2026-12-07: 7 × 1 GAS on both."""
import json, urllib.request
def rpc(u, m, p):
    r = urllib.request.Request(u, json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": p}).encode(),
                               {"content-type": "application/json", "user-agent": "neo-kb-check"})  # G15
    return json.load(urllib.request.urlopen(r, timeout=60))["result"]
GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf"
import os, sys
N3T = os.environ.get("N3_ACCOUNT_HASH") or sys.exit("set N3_ACCOUNT_HASH to the 0x script hash of a TestNet account holding > 7 GAS")
for net, u, nfs, user in (("MainNet", "https://mainnet1.neo.coz.io:443", "0x2cafa46838e8b564468ebd868dcafdd99dce6221", None),
                          ("TestNet", "https://testnet1.neo.coz.io:443", "0x3c3f4b84773ef0141576e48c3ff60e5078235891", N3T)):
    user = user or nfs
    for scope in ("CalledByEntry", "CustomContracts", "CalledByEntry, CustomContracts"):
        s = {"account": user, "scopes": scope, **({"allowedcontracts": [GAS]} if "Custom" in scope else {})}
        r = rpc(u, "invokefunction", [nfs, "withdraw", [{"type": "Hash160", "value": user}, {"type": "Integer", "value": 1}], [s]])
        tr = [n for n in r.get("notifications", []) if n["eventname"] == "Transfer"]
        print(f"{net} withdraw(1) scope [{scope}]: {r['state']} {r.get('exception') or ''} fee transfers {len(tr)} × "
              f"{int(tr[0]['state']['value'][2]['value']) / 1e8 if tr else 0} GAS")
