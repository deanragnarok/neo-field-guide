"""Print getnep17transfers for an address on a local node, marking txhash values that are block hashes."""
import json, sys, urllib.request

url, addr = sys.argv[1], sys.argv[2]


def rpc(method, params):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 {"content-type": "application/json", "User-Agent": "neo-kb-probe/1.0"})
    return json.load(urllib.request.urlopen(req, timeout=10))["result"]


r = rpc("getnep17transfers", [addr, 0])
for k in ("sent", "received"):
    for t in r[k]:
        bh = rpc("getblockhash", [t["blockindex"]])
        kind = "BLOCK hash" if t["txhash"] == bh else "tx hash"
        print(f"  {k:8} block {t['blockindex']:>3} other {str(t.get('transferaddress')):34} "
              f"amount {t['amount']:>12} txhash {t['txhash'][:12]}… ({kind})")
