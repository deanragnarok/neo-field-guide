#!/usr/bin/env python3
"""Read live network parameters from Neo N3 and Neo X public RPCs.

Usage:  python3 scripts/check_live_params.py [--json]
Needs:  Python 3.8+, standard library only. Read-only: sends no transactions and needs no keys.

Output feeds knowledge/concepts/*.md, so the knowledge base holds real on-chain values
instead of code defaults.
"""
import json
import sys
import urllib.request
from datetime import datetime, timezone

# Tried in order; the first endpoint that answers getversion is used.
N3 = {
    "mainnet": [
        "https://mainnet1.neo.coz.io:443",
        "https://mainnet2.neo.coz.io:443",   # only nodes that pass check_huyao_live.py (G207)
        "https://rpc10.n3.nspcc.ru:10331",
    ],
    "testnet": [
        "https://testnet1.neo.coz.io:443",
        "http://seed1t5.neo.org:20332",
        "http://seed2t5.neo.org:20332",
    ],
}
# Some providers sit behind a firewall that rejects Python's default user agent (HTTP 403).
HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "User-Agent": "neo-dev-kb/1.1 (+https://github.com/deanragnarok/neo-field-guide)",
}
NEOX = {
    "mainnet": "https://mainnet-1.rpc.banelabs.org",
    "testnet": "https://neoxt4seed1.ngd.network",
}
POLICY = "0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b"
NEO = "0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5"
ORACLE = "0xfe924b7cfe89ddd271abaf7210a80a7e11178758"

N3_CALLS = [
    ("blockTimeMs", POLICY, "getMillisecondsPerBlock"),
    ("feePerByte_datoshi", POLICY, "getFeePerByte"),
    ("execFeeFactor", POLICY, "getExecFeeFactor"),
    ("execPicoFeeFactor", POLICY, "getExecPicoFeeFactor"),
    ("storagePrice_datoshi", POLICY, "getStoragePrice"),
    ("maxValidUntilBlockIncrement", POLICY, "getMaxValidUntilBlockIncrement"),
    ("maxTraceableBlocks", POLICY, "getMaxTraceableBlocks"),
    ("gasPerBlock_datoshi", NEO, "getGasPerBlock"),
    ("registerPrice_datoshi", NEO, "getRegisterPrice"),
    ("oraclePrice_datoshi", ORACLE, "getPrice"),
]


def rpc(url, method, params=None, timeout=15):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or []}).encode()
    req = urllib.request.Request(url, data=body, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.loads(r.read())
    if "error" in data:
        raise RuntimeError(data["error"].get("message", data["error"]))
    return data["result"]


def stack_value(result):
    if result.get("state") != "HALT":
        return f"FAULT: {result.get('exception')}"
    item = result["stack"][0]
    return int(item["value"]) if item["type"] == "Integer" else item["value"]


def check_n3(name, urls):
    out, ver, failures = {}, None, {}
    for url in urls:
        try:
            ver = rpc(url, "getversion")
            out["rpc"] = url
            break
        except Exception as e:  # noqa: BLE001
            failures[url] = str(e)
    if failures:
        out["failedEndpoints"] = failures
    if ver is None:
        out["error"] = "no endpoint answered"
        return out
    url = out["rpc"]
    try:
        proto = ver.get("protocol", {})
        out["nodeVersion"] = ver.get("useragent")
        out["network"] = proto.get("network")
        out["blockHeight"] = rpc(url, "getblockcount") - 1
        out["hardforks"] = {h["name"]: h["blockheight"] for h in proto.get("hardforks", [])}
        out["configMsPerBlock"] = proto.get("msperblock")
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)
        return out
    for key, contract, method in N3_CALLS:
        try:
            out[key] = stack_value(rpc(url, "invokefunction", [contract, method, []]))
        except Exception as e:  # noqa: BLE001
            out[key] = f"error: {e}"
    return out


def check_neox(name, url):
    out = {"rpc": url}
    try:
        out["chainId"] = int(rpc(url, "eth_chainId"), 16)
        out["clientVersion"] = rpc(url, "web3_clientVersion")
        block = rpc(url, "eth_getBlockByNumber", ["latest", False])
        out["blockHeight"] = int(block["number"], 16)
        if block.get("baseFeePerGas"):
            out["baseFee_gwei"] = int(block["baseFeePerGas"], 16) / 1e9
        out["gasPrice_gwei"] = int(rpc(url, "eth_gasPrice"), 16) / 1e9
        try:
            out["maxPriorityFee_gwei"] = int(rpc(url, "eth_maxPriorityFeePerGas"), 16) / 1e9
        except Exception as e:  # noqa: BLE001
            out["maxPriorityFee_gwei"] = f"error: {e}"
        out["blockGasLimit"] = int(block["gasLimit"], 16)
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)
    return out


def main():
    report = {
        "checkedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "n3": {n: check_n3(n, u) for n, u in N3.items()},
        "neox": {n: check_neox(n, u) for n, u in NEOX.items()},
    }
    if "--json" in sys.argv:
        print(json.dumps(report, indent=2))
        return
    print(f"Checked at {report['checkedAt']}\n")
    for chain in ("n3", "neox"):
        for net, vals in report[chain].items():
            print(f"== {chain.upper()} {net}")
            for k, v in vals.items():
                print(f"  {k}: {v}")
            print()
    print("Paste the output (or run with --json) back to Claude to update the knowledge base.")


if __name__ == "__main__":
    main()
