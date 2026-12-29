#!/usr/bin/env python3
"""G214: the transaction a contract sees in a test run (System.Runtime.GetScriptContainer through invokescript).
Read-only, no keys. Usage: fields.py [rpc ...]. Exit 0 if both fees are 0 on every node."""
import base64, hashlib, json, sys, urllib.request

SCRIPT = b"\x41" + hashlib.sha256(b"System.Runtime.GetScriptContainer").digest()[:4]
SIGNER = {"account": "0xd2a4cff31913016155e38e474a2c06d08be276cf", "scopes": "None"}   # C# nodes need a sender; any hash will do
NODES = ["https://rpc.t5.n3.nspcc.ru:20331", "http://seed1t5.neo.org:20332", "https://rpc10.n3.nspcc.ru:10331", "http://seed1.neo.org:10332"]


def call(rpc, method, params):
    req = urllib.request.Request(rpc, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 {"Content-Type": "application/json", "User-Agent": "n3-probe"})
    return json.load(urllib.request.urlopen(req, timeout=20))["result"]


ok = True
for rpc in sys.argv[1:] or NODES:
    r = call(rpc, "invokescript", [base64.b64encode(SCRIPT).decode(), [SIGNER]])
    tx = [i.get("value") for i in r["stack"][0]["value"]]   # hash, version, nonce, sender, system fee, network fee, valid until, script
    good = r["state"] == "HALT" and tx[4] == "0" and tx[5] == "0"
    ok &= good
    print(f"{'ok   ' if good else 'OTHER'} {call(rpc, 'getversion', [])['useragent']:<18} system fee {tx[4]}, network fee {tx[5]}, valid until {tx[6]}  {rpc}")
sys.exit(0 if ok else 1)
