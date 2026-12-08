#!/usr/bin/env python3
"""Read-only checks that settle open (⏳) items in the knowledge base. No keys, no funds, no transactions.

  1. Neo X EVM opcodes live (PUSH0, TSTORE/TLOAD, MCOPY, BLOBBASEFEE, CLZ) via eth_call of tiny init codes
     -> confirms Shanghai/Cancun/Osaka support (G6) on MainNet and TestNet
  2. Neo X contract addresses have code (Multicall3, x402 proxy, EntryPoints, CreateX, Permit2, bridge, EIP-2935)
  3. N3 bridge contracts exist on MainNet/TestNet (settles G45: are MessageBridge/ExecutionManager hashes really shared?)
  4. Alternate endpoints answer: viem's T4 RPC (G36), NeoFS REST gateway

Usage:  python3 scripts/check_live_addresses.py [--json]
"""
import json
import sys
import urllib.request
from datetime import datetime, timezone

HEADERS = {"Content-Type": "application/json", "Accept": "application/json",
           "User-Agent": "neo-dev-kb/1.1 (+https://github.com/deanragnarok/neo-field-guide)"}

NEOX = {"mainnet": "https://mainnet-1.rpc.banelabs.org", "testnet": "https://neoxt4seed1.ngd.network"}
N3 = {"mainnet": "https://mainnet1.neo.coz.io:443", "testnet": "https://testnet1.neo.coz.io:443"}

# init code that RETURNs 32 bytes; expected result in hex (32-byte word)
OPCODE_TESTS = {
    "PUSH0 (Shanghai)":       ("602a5f5260205ff3",                     0x2a),
    "TSTORE/TLOAD (Cancun)":  ("602a60015d60015c5f5260205ff3",         0x2a),
    "MCOPY (Cancun)":         ("602a5f5260205f60205e60206020f3",       0x2a),
    "BLOBBASEFEE (Cancun)":   ("4a5f5260205ff3",                       None),   # any value = opcode exists
    "CLZ (Osaka, EIP-7939)":  ("60011e5f5260205ff3",                   255),
}

NEOX_ADDRESSES = {
    "Multicall3 canonical 0xcA11…CA11":  {"mainnet": "0xcA11bde05977b3631167028862bE2a173976CA11", "testnet": "0xcA11bde05977b3631167028862bE2a173976CA11"},
    "Multicall3 (docs)":                 {"mainnet": "0xD6010D102015fEa9cB3a9AbFBB51994c0Fd6E672", "testnet": "0x82096F92248dF7afDdef72E545F06e5be0cf0F99"},
    "x402ExactPermit2Proxy":             {"mainnet": "0x402085c248EeA27D92E8b30b2C58ed07f9E20001", "testnet": "0x402085c248EeA27D92E8b30b2C58ed07f9E20001"},
    "Permit2":                           {"mainnet": "0x000000000022D473030F116dDEE9F6B43aC78BA3", "testnet": "0x000000000022D473030F116dDEE9F6B43aC78BA3"},
    "CreateX":                           {"mainnet": "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed", "testnet": "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed"},
    "CREATE2 deployer":                  {"mainnet": "0x4e59b44847b379578588920cA78FbF26c0B4956C", "testnet": "0x4e59b44847b379578588920cA78FbF26c0B4956C"},
    "EntryPoint v0.9":                   {"mainnet": "0x433709009B8330FDa32311DF1C2AFA402eD8D009", "testnet": "0x433709009B8330FDa32311DF1C2AFA402eD8D009"},
    "EntryPoint v0.7":                   {"mainnet": "0x0000000071727De22E5E9d8BAf0edAc6f37da032", "testnet": "0x0000000071727De22E5E9d8BAf0edAc6f37da032"},
    "TokenBridge 0x1212…04":             {"mainnet": "0x1212000000000000000000000000000000000004", "testnet": "0x1212000000000000000000000000000000000004"},
    "MessageBridge 0x1212…09":           {"mainnet": "0x1212000000000000000000000000000000000009", "testnet": "0x1212000000000000000000000000000000000009"},
    "GovPaymaster 0x1212…0A":            {"mainnet": "0x121200000000000000000000000000000000000A", "testnet": "0x121200000000000000000000000000000000000A"},
    "EIP-2935 history (Prague)":         {"mainnet": "0x0000F90827F1C53a10cb7A02335B175320002935", "testnet": "0x0000F90827F1C53a10cb7A02335B175320002935"},
    "Oracle Gateway (docs)":             {"mainnet": "0xce6138E61e5727a318D0DebEaD99Aff24B929131", "testnet": "0xce6138E61e5727a318D0DebEaD99Aff24B929131"},
    "NEO ERC-20 (docs, T4)":             {"testnet": "0xc28736dc83f4fd43d6fb832Fd93c3eE7bB26828f"},
}

N3_CONTRACTS = {
    "NeoXBridgeManagement": {"mainnet": "0x148b3e0ca4f77476252862645e58f06b2562c414", "testnet": "0x7c83816fb00b95b87119f7e28f7b044e4ac7bac8"},
    "NeoXBridge":           {"mainnet": "0xbb19cfc864b73159277e1fd39694b3fd5fc613d2", "testnet": "0x2ba94444d43c9a084a5660982a9f95f43f07422e"},
    "MessageBridge":        {"mainnet": "0xde9cc59df7484ae2f2d2c1ce7a66dccbd5c8bd11", "testnet": "0xde9cc59df7484ae2f2d2c1ce7a66dccbd5c8bd11"},
    "ExecutionManager":     {"mainnet": "0x1c8a07253c148555bb22cfd514ef7f8777b0dfea", "testnet": "0x1c8a07253c148555bb22cfd514ef7f8777b0dfea"},
    "Notary (native)":      {"mainnet": "0xc1e14f19c3e60d0b9244d06dd7ba9b113135ec3b", "testnet": "0xc1e14f19c3e60d0b9244d06dd7ba9b113135ec3b"},
    "Treasury (native)":    {"mainnet": "0x156326f25b1b5d839a4d326aeaa75383c9563ac1", "testnet": "0x156326f25b1b5d839a4d326aeaa75383c9563ac1"},
    "TemporaryStorage (Huyao, expect absent)": {"mainnet": "0x93463501fc72d6a55ba38ead9c8b1ae91b15c2bb", "testnet": "0x93463501fc72d6a55ba38ead9c8b1ae91b15c2bb"},
}

EXTRA_ENDPOINTS = {
    "viem neoxT4 RPC (G36)": ("rpc", "https://testnet.rpc.banelabs.org/", "eth_chainId"),
    "NeoFS REST MainNet":    ("get", "https://rest.fs.neo.org/v1/network-info", None),
}


def post(url, method, params, timeout=20):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=body, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": HEADERS["User-Agent"], "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read(400).decode("utf-8", "replace")


def neox_opcodes(url):
    out = {}
    for name, (code, expect) in OPCODE_TESTS.items():
        try:
            res = post(url, "eth_call", [{"data": "0x" + code}, "latest"])
            if "error" in res:
                out[name] = f"NOT SUPPORTED ({res['error'].get('message')})"
                continue
            val = int(res["result"], 16) if res["result"] not in ("0x", "") else None
            ok = val is not None and (expect is None or val == expect)
            out[name] = f"{'OK' if ok else 'UNEXPECTED'} (returned {val})"
        except Exception as e:  # noqa: BLE001
            out[name] = f"error: {e}"
    return out


def neox_codes(net, url):
    out = {}
    for name, addrs in NEOX_ADDRESSES.items():
        if net not in addrs:
            continue
        try:
            res = post(url, "eth_getCode", [addrs[net], "latest"])
            code = res.get("result", "0x")
            out[name] = f"code {(len(code) - 2) // 2} bytes" if code not in ("0x", "0x0") else "NO CODE"
        except Exception as e:  # noqa: BLE001
            out[name] = f"error: {e}"
    return out


def n3_contracts(net, url):
    out = {}
    for name, hashes in N3_CONTRACTS.items():
        try:
            res = post(url, "getcontractstate", [hashes[net]])
            if "error" in res:
                out[name] = f"ABSENT ({res['error'].get('message')})"
            else:
                r = res["result"]
                out[name] = f"present: id={r.get('id')} name={r['manifest'].get('name')!r} updates={r.get('updatecounter')}"
        except Exception as e:  # noqa: BLE001
            out[name] = f"error: {e}"
    return out


def main():
    report = {"checkedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "neox": {}, "n3": {}, "endpoints": {}}
    for net, url in NEOX.items():
        report["neox"][net] = {"opcodes": neox_opcodes(url), "addresses": neox_codes(net, url)}
    for net, url in N3.items():
        report["n3"][net] = n3_contracts(net, url)
    for name, (kind, url, method) in EXTRA_ENDPOINTS.items():
        try:
            if kind == "rpc":
                res = post(url, method, [])
                report["endpoints"][name] = f"OK {res.get('result', res.get('error'))}"
            else:
                status, body = get(url)
                report["endpoints"][name] = f"HTTP {status}: {body[:160]}"
        except Exception as e:  # noqa: BLE001
            report["endpoints"][name] = f"error: {e}"

    if "--json" in sys.argv:
        print(json.dumps(report, indent=2))
        return
    print(f"Checked at {report['checkedAt']}\n")
    for net, d in report["neox"].items():
        print(f"== Neo X {net}: opcodes")
        for k, v in d["opcodes"].items():
            print(f"  {k:28s} {v}")
        print(f"== Neo X {net}: contract code")
        for k, v in d["addresses"].items():
            print(f"  {k:36s} {v}")
    for net, d in report["n3"].items():
        print(f"== N3 {net}: contracts")
        for k, v in d.items():
            print(f"  {k:42s} {v}")
    print("== Other endpoints")
    for k, v in report["endpoints"].items():
        print(f"  {k:24s} {v}")
    print("\nPaste the output (or run with --json) back to Claude.")


if __name__ == "__main__":
    main()
