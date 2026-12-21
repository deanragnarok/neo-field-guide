#!/usr/bin/env python3
"""Read-only before/after check for Huyao on public N3 nodes (no keys, no transactions).

For each RPC: user agent, height, whether getversion lists Huyao, Policy pico fee factor,
and gas + result of three read calls. Baseline 2026-12-01 (pre-Huyao, both networks, NeoGo 0.123.0
and Neo 3.10.2 alike): NEO.totalSupply 65570, GAS.symbol 32802, strLen("e\\u0301") 35099 with
result 2 on NeoGo and 1 on C# (G98). Huyao heights: TestNet 21,560,000, MainNet 15,990,000.
After Huyao (TestNet, 2026-12-04, every node incl. NeoGo 0.124.0): NEO.totalSupply 36114, GAS.symbol 3346,
strLen 3607 with result 2 everywhere; pico factor unchanged (10000). getversion lists the *configured* height.
After the fork a node can list Huyao and still be wrong (upgraded late, not resynced), so past the fork each node's
state root is compared with a known good node's (REFS, always asked, also when you check only your own node) at a
height past the fork (G207).
Exit 0: every node passed (before the fork: every node lists it, which says nothing about the state after it).
Exit 2: a node past the fork has wrong state or doesn't know the fork. Exit 3: a node isn't proven good (unreachable, not upgraded yet,
no getstateroot, not past the fork yet, no known good node to compare with, unknown network). Use only nodes from an exit 0.
Usage: python3 scripts/check_huyao_live.py [testnet|mainnet|<rpc url> ...]   (default: testnet)
"""
import json, sys, urllib.request

NETS = {
    "testnet": ["https://testnet1.neo.coz.io:443", "http://seed1t5.neo.org:20332"],
    "mainnet": ["https://mainnet1.neo.coz.io:443", "https://mainnet2.neo.coz.io:443", "https://rpc10.n3.nspcc.ru:10331",
                "https://n3seed1.ngd.network:10332", "https://n3seed2.ngd.network:10332"] + [f"http://seed{i}.neo.org:10332" for i in range(1, 6)],
}
HUYAO = {860833102: 15_990_000, 894710606: 21_560_000}
# Known good nodes: they listed Huyao before the fork height (MainNet read 2026-12-21, TestNet 2026-12-04).
REFS = {860833102: ["https://mainnet1.neo.coz.io:443", "https://mainnet2.neo.coz.io:443", "https://rpc10.n3.nspcc.ru:10331"],
        894710606: ["http://seed1t5.neo.org:20332", "https://testnet1.neo.coz.io:443", "https://rpc.t5.n3.nspcc.ru:20331"]}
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

def compare(net, group, given):
    """Past the fork: each given node's state root against a known good node's (REFS), pair by pair near the lower tip.
    Returns (bad, unproven): nodes with wrong state, and nodes nothing could be proven about."""
    at, bad, unproven = HUYAO[net], set(), set()
    # (url, height, lists Huyao) of the reference nodes that know the fork and are past it
    refs = [(u, h) for _, u, h, ok in group if u in REFS[net] and ok and h - 3 > at]
    for _, u, h, ok in group:
        if u not in given: continue
        if not ok:
            if h >= at: bad.add(u)
            else: unproven.add(u); print(f"  NOT PROVEN: {u}: at block {h}, the chain is past the fork at {at} and this node doesn't know it (G207)")
            continue
        if h - 3 <= at:
            unproven.add(u); print(f"  NOT PROVEN: {u}: at block {h}, not far enough past the fork at {at} to compare"); continue
        verdict = None
        for ref, rh in refs:
            if ref == u: continue
            b = min(h, rh) - 3
            try: mine = rpc(u, "getstateroot", [b])["roothash"]
            except Exception as e: verdict = f"no state root at {b} ({str(e)[:80]})"; break
            try: theirs = rpc(ref, "getstateroot", [b])["roothash"]
            except Exception: continue
            if mine == theirs: verdict = ""; print(f"  state root ok: {u} agrees with {ref} at block {b}")
            else: bad.add(u); verdict = ""; print(f"  STATE DIFFERS: {u} and {ref} at block {b}: one of the two has wrong state, don't use it until it's resynced (G207)")
            break
        if verdict is None: verdict = "no other known good node to compare with"
        if verdict: unproven.add(u); print(f"  NOT PROVEN: {u}: {verdict}")
    return bad, unproven


def read(u):
    v = rpc(u, "getversion", []); h = rpc(u, "getblockcount", []) - 1
    return v, h, {x["name"].replace("HF_", ""): x["blockheight"] for x in v["protocol"].get("hardforks", [])}


def main(argv):
    urls = []
    for a in (argv or ["testnet"]): urls += [u for u in NETS.get(a, [a]) if u not in urls]
    info, bad, unproven = [], set(), set()
    for u in urls:
        try:
            v, h, hf = read(u)
            pico = stack0(rpc(u, "invokefunction", [POLICY, "getExecPicoFeeFactor", []]))
            out = []
            for name, c, m, p in CALLS:
                r = rpc(u, "invokefunction", [c, m, p]); out.append(f"{name}={r['gasconsumed']}/{stack0(r)}")
            print(f"{u} {v['useragent']} height {h} Huyao={hf.get('Huyao', 'not listed')} pico={pico} " + " ".join(out))
            net = v["protocol"]["network"]; at = HUYAO.get(net); info.append((net, u, h, "Huyao" in hf))
            if at and "Huyao" not in hf:
                print("  NOT UPGRADED: " + (f"past block {at}, its results are wrong, don't use it (G207)" if h >= at else f"wrong results from block {at} ({at - h} blocks to go), G207"))
        except Exception as e:
            unproven.add(u); print(f"{u} ERROR {e}")
    for net in sorted({i[0] for i in info}):
        group = [i for i in info if i[0] == net]
        if net not in HUYAO:
            unproven |= {i[1] for i in group}; print(f"network {net}: not MainNet or TestNet, nothing to compare with"); continue
        for u in REFS[net]:                     # the known good nodes always take part, also when you check only your own
            if u in urls: continue
            try:
                v, h, hf = read(u)
                if v["protocol"]["network"] == net: group.append((net, u, h, "Huyao" in hf))
            except Exception as e: print(f"  reference node {u}: {str(e)[:80]}")
        tip = max(i[2] for i in group)
        if tip < HUYAO[net]:
            unproven |= {u for _, u, _, ok in group if u in urls and not ok}   # will be wrong from the fork on unless upgraded
            print(f"network {net}: at block {tip}, before the fork at {HUYAO[net]}: this says nothing yet about the state after it, run it again then"); continue
        print(f"network {net}: at block {tip}, past the fork at {HUYAO[net]}: state roots")
        b, n = compare(net, group, urls); bad |= b; unproven |= n
    print(f"RESULT: {len(urls) - len(bad | unproven)} of {len(urls)} without a finding, {len(bad)} wrong, {len(unproven - bad)} not proven")
    return 2 if bad else 3 if unproven else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
