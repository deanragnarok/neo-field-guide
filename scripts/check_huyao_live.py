#!/usr/bin/env python3
"""Read-only before/after check for Huyao on public N3 nodes (no keys, no transactions).

For each RPC: user agent, height, whether getversion lists Huyao, Policy pico fee factor,
and gas + result of three read calls. Baseline 2026-12-01 (pre-Huyao, both networks, NeoGo 0.123.0
and Neo 3.10.2 alike): NEO.totalSupply 65570, GAS.symbol 32802, strLen("e\\u0301") 35099 with
result 2 on NeoGo and 1 on C# (G98). Huyao heights: TestNet 21,560,000, MainNet 15,990,000.
After Huyao (TestNet, 2026-12-04, every node incl. NeoGo 0.124.0): NEO.totalSupply 36114, GAS.symbol 3346,
strLen 3607 with result 2 everywhere; pico factor unchanged (10000). getversion lists the *configured* height.
After the fork a node can list Huyao and still be wrong (upgraded late, not resynced): the state roots of all nodes
are compared at one height with the first node in the list that knows the fork (G207). Exit 2 if a node is flagged
past the fork.
Usage: python3 scripts/check_huyao_live.py [testnet|mainnet|<rpc url> ...]   (default: testnet)
"""
import json, sys, urllib.request

NETS = {
    "testnet": ["https://testnet1.neo.coz.io:443", "http://seed1t5.neo.org:20332"],
    "mainnet": ["https://mainnet1.neo.coz.io:443", "https://mainnet2.neo.coz.io:443", "https://rpc10.n3.nspcc.ru:10331",
                "https://n3seed1.ngd.network:10332", "https://n3seed2.ngd.network:10332"] + [f"http://seed{i}.neo.org:10332" for i in range(1, 6)],
}
HUYAO = {860833102: 15_990_000, 894710606: 21_560_000}
NEO = "0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5"
GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf"
STD = "0xacce6fd80d44e1796aa0c2c625e9e4e0ce39efc0"
POLICY = "0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b"
CALLS = [("NEO.totalSupply", NEO, "totalSupply", []),
         ("GAS.symbol", GAS, "symbol", []),
         ("strLen(e+U+0301)", STD, "strLen", [{"type": "String", "value": "é"}])]

def rpc(url, method, params):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 {"content-type": "application/json", "user-agent": "neo-kb-check"})
    d = json.load(urllib.request.urlopen(req, timeout=20))
    if "error" in d: raise RuntimeError(d["error"])
    return d["result"]

def stack0(r):
    if r.get("state") != "HALT": return f"FAULT({r.get('exception')})"
    return r["stack"][0]["value"] if r["stack"] else None

urls = []
for a in (sys.argv[1:] or ["testnet"]):
    urls += NETS.get(a, [a])
info, bad = [], False
for u in urls:
    try:
        v = rpc(u, "getversion", []); h = rpc(u, "getblockcount", []) - 1
        hf = {x["name"].replace("HF_", ""): x["blockheight"] for x in v["protocol"].get("hardforks", [])}
        pico = stack0(rpc(u, "invokefunction", [POLICY, "getExecPicoFeeFactor", []]))
        out = []
        for name, c, m, p in CALLS:
            r = rpc(u, "invokefunction", [c, m, p]); out.append(f"{name}={r['gasconsumed']}/{stack0(r)}")
        print(f"{u} {v['useragent']} height {h} Huyao={hf.get('Huyao', 'not listed')} pico={pico} " + " ".join(out))
        net = v["protocol"]["network"]; at = HUYAO.get(net); info.append((net, u, h, "Huyao" in hf))
        if at and "Huyao" not in hf:
            bad = bad or h >= at
            print(f"  NOT UPGRADED: " + (f"past block {at}, its results are wrong, don't use it (G207)" if h >= at else f"wrong results from block {at} ({at - h} blocks to go), G207"))
    except Exception as e:
        print(f"{u} ERROR {e}")
for net in sorted({i[0] for i in info}):
    group = sorted((i for i in info if i[0] == net), key=lambda i: not i[3])     # nodes that know the fork first
    at = min(i[2] for i in group) - 3; roots = {}
    for _, u, _, _ in group:
        try: roots[u] = rpc(u, "getstateroot", [at])["roothash"]
        except Exception as e: print(f"{u} state root at {at}: can't tell ({str(e)[:80]})")
    if len(roots) < 2: print(f"network {net}: fewer than two state roots, can't compare"); continue
    ref = next(iter(roots))
    off = [u for u, r in roots.items() if r != roots[ref]]
    print(f"network {net}: state root at block {at}: {len(roots) - len(off)} of {len(roots)} nodes agree with {ref}")
    for u in off: bad = True; print(f"  STATE DIFFERS: {u}: one of the two has wrong state, don't use it until it's resynced (G207)")
sys.exit(2 if bad else 0)
