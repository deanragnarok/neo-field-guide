#!/usr/bin/env python3
"""Small stdlib JSON-RPC helper for scripts/verify_testnet_deploy.sh (N3 TestNet, read-only calls).

Every request gets a fresh id (G70) and an explicit User-Agent (G15). Nothing here signs or sends a transaction:
test runs go through invokefunction/invokescript with the signer given as a script hash, so they are free.

Usage (prints one line, exit 1 on RPC error):
  n3rpc.py <rpc> magic
  n3rpc.py <rpc> height
  n3rpc.py <rpc> useragent
  n3rpc.py <rpc> hash160 <address>                           display 0x… script hash (G12/G71)
  n3rpc.py <rpc> state <0xcontract>                          "absent" or "<id> <nef checksum> <name>"
  n3rpc.py <rpc> testdeploy <nef> <manifest> <signer addr>   "<vmstate> <gasconsumed> <exception>"
  n3rpc.py <rpc> test <0xcontract> <method> <signer addr|-> <arg>...   "<vmstate> <gasconsumed> <stack json> <exception>"
        args: h:<address> (Hash160), i:<int>, s:<string>, n (Any null)
  n3rpc.py <rpc> balance <0xtoken> <address>                 raw integer
  n3rpc.py <rpc> tx <txhash>                                 "<sysfee> <netfee> <blockheight>" (GAS, 8 decimals)
  n3rpc.py <rpc> applog <txhash>                             "<vmstate> <gasconsumed> <stack json> <notifications json>"
  n3rpc.py <rpc> waittx <txhash> [seconds]                   waits until the tx has an app log on this node
"""
import base64, hashlib, json, random, sys, time, urllib.request

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def call(rpc, method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": random.randint(1, 2**31), "method": method, "params": params}).encode()
    req = urllib.request.Request(rpc, body, {"content-type": "application/json", "user-agent": "neo-dev-kb-verify/1.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        out = json.load(r)
    if "error" in out:
        raise RuntimeError(f"{method}: {out['error']}")
    return out["result"]


def addr_to_hash(addr):
    n = 0
    for c in addr:
        n = n * 58 + B58.index(c)
    raw = n.to_bytes(25, "big")
    payload, check = raw[:21], raw[21:]
    if hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4] != check:
        raise ValueError("bad address checksum")
    return "0x" + payload[1:][::-1].hex()   # stored bytes → display order (G12)


def signer(addr):
    return [] if addr == "-" else [{"account": addr_to_hash(addr), "scopes": "CalledByEntry"}]


def arg(a):
    if a == "n":
        return {"type": "Any"}
    kind, val = a.split(":", 1)
    return {"h": lambda v: {"type": "Hash160", "value": addr_to_hash(v)},
            "i": lambda v: {"type": "Integer", "value": v},
            "s": lambda v: {"type": "String", "value": v}}[kind](val)


def main():
    rpc, cmd, rest = sys.argv[1], sys.argv[2], sys.argv[3:]
    if cmd == "magic":
        print(call(rpc, "getversion", [])["protocol"]["network"])
    elif cmd == "useragent":
        print(call(rpc, "getversion", [])["useragent"])
    elif cmd == "height":
        print(call(rpc, "getblockcount", []))
    elif cmd == "hash160":
        print(addr_to_hash(rest[0]))
    elif cmd == "state":
        try:
            s = call(rpc, "getcontractstate", [rest[0]])
            print(s["id"], s["nef"]["checksum"], s["manifest"]["name"])
        except RuntimeError as e:
            if "Unknown contract" in str(e):
                print("absent")
            else:
                raise
    elif cmd == "testdeploy":
        nef = base64.b64encode(open(rest[0], "rb").read()).decode()
        man = open(rest[1]).read()
        r = call(rpc, "invokefunction", ["0xfffdc93764dbaddd97c48f252a53ea4643faa3fd", "deploy",
                                         [{"type": "ByteArray", "value": nef}, {"type": "String", "value": man}],
                                         signer(rest[2])])
        print(r["state"], r["gasconsumed"], json.dumps(r.get("exception")))
    elif cmd == "test":
        contract, method, who, *args = rest
        r = call(rpc, "invokefunction", [contract, method, [arg(a) for a in args], signer(who)])
        print(r["state"], r["gasconsumed"], json.dumps(r["stack"], separators=(",", ":")), json.dumps(r.get("exception")))
    elif cmd == "balance":
        r = call(rpc, "invokefunction", [rest[0], "balanceOf", [arg("h:" + rest[1])]])
        print(r["stack"][0]["value"])
    elif cmd == "tx":
        t = call(rpc, "getrawtransaction", [rest[0], True])
        print("%.8f %.8f %s" % (int(t["sysfee"]) / 1e8, int(t["netfee"]) / 1e8,
                                call(rpc, "getblockheader", [t["blockhash"], True])["index"]))
    elif cmd == "applog":
        e = call(rpc, "getapplicationlog", [rest[0]])["executions"][0]
        print(e["vmstate"], e["gasconsumed"], json.dumps(e["stack"], separators=(",", ":")),
              json.dumps([[n["contract"], n["eventname"]] for n in e["notifications"]], separators=(",", ":")))
    elif cmd == "waittx":
        end = time.time() + float(rest[1] if len(rest) > 1 else 60)
        while True:
            try:
                call(rpc, "getapplicationlog", [rest[0]])
                print("ok")
                return
            except RuntimeError:
                if time.time() > end:
                    print("timeout")
                    sys.exit(1)
                time.sleep(2)
    else:
        sys.exit(f"unknown command {cmd}")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # one-line errors for the shell script
        print(f"ERROR {e}")
        sys.exit(1)
