#!/usr/bin/env python3
"""G211: do N3 nodes accept two different signatures for one message? Free `invokefunction` calls on the native CryptoLib.
Read-only, no keys: it uses two published test signatures (go-ethereum's ecrecover precompile vector for secp256k1, RFC 6979
A.2.5 "sample" for secp256r1 + SHA-256) and derives the second signature of each by arithmetic, as anyone could.

  python3 scripts/probes/sig-malleability/sigcheck.py [rpc ...]      (default: two TestNet nodes, NeoGo and C#)

Exit 0 if every node answers as G211 says. Python standard library only."""
import base64
import json
import sys
import urllib.request

CRYPTOLIB = "0x726cb6e0cd8628a1350a611384688911ab75f51b"
N_K1 = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
N_R1 = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
# go-ethereum core/vm/testdata/precompiles/ecRecover.json
HASH = bytes.fromhex("18c547e4f7b0f325ad1e56f57e26c745b09a3e503d86e00e5255ff7f715d3d1c")
K_V, K_R, K_S = 28, 0x73B1693892219D736CABA55BDB67216E485557EA6B6AF75F37096C9AA6A5A75F, 0xEEB940B1D03B21E36B0E47E79769F095FE2AB855BD91E3A38756B7D75A9C4549
# RFC 6979 A.2.5, message "sample", SHA-256
MSG = b"sample"
PUB = bytes.fromhex("0360fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6")
R_R, R_S = 0xEFD48B2AACB6A8FD1140DD9CD45E81D69D2C877B56AAF991C34D0EA84EAF3716, 0xF7CB1C942D657C41D436C7A1B6E29F65F3E900DBB9AFF4064DC4AB2F843ACDA8


def call(rpc, method, *args):
    params = [{"type": "Integer", "value": str(a)} if isinstance(a, int) else
              {"type": "ByteArray", "value": base64.b64encode(a).decode()} for a in args]
    req = urllib.request.Request(rpc, json.dumps({"jsonrpc": "2.0", "id": 1, "method": "invokefunction",
                                                  "params": [CRYPTOLIB, method, params]}).encode(), {"Content-Type": "application/json", "User-Agent": "neo-kb-probe/1.0"})
    r = json.load(urllib.request.urlopen(req, timeout=20))["result"]
    if r["state"] != "HALT":
        return "FAULT"
    v = r["stack"][0]
    if v["type"] in ("ByteString", "Buffer"):
        return base64.b64decode(v["value"]).hex()
    return None if v["type"] == "Any" else v["value"]


def main(nodes):
    b32 = lambda x: x.to_bytes(32, "big")
    ok = True
    for rpc in nodes:
        rec = lambda s, v: call(rpc, "recoverSecp256K1", HASH, b32(K_R) + b32(s) + bytes([v]))
        ver = lambda m, sig: call(rpc, "verifyWithECDsa", m, PUB, sig, 23)
        first = rec(K_S, K_V)
        rows = [
            ("recover: signature gives a compressed key", first, isinstance(first, str) and len(first) == 66),
            ("recover: twin (r, n-s, other v) gives the same key", (t := rec(N_K1 - K_S, 55 - K_V)), t == first),
            ("recover: s = 0 gives null", (z := rec(0, K_V)), z is None),
            ("verify: signature", (a := ver(MSG, b32(R_R) + b32(R_S))), a is True),
            ("verify: twin (r, n-s)", (a := ver(MSG, b32(R_R) + b32(N_R1 - R_S))), a is True),
            ("verify: another message", (a := ver(MSG + b"0", b32(R_R) + b32(R_S))), a is False),
            ("verify: 63-byte signature FAULTs", (a := ver(MSG, (b32(R_R) + b32(R_S))[:63])), a == "FAULT"),
        ]
        print(rpc)
        for name, got, good in rows:
            ok &= good
            print(f"  {'ok   ' if good else 'WRONG'} {name}: {got}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or ["https://rpc.t5.n3.nspcc.ru:20331", "http://seed1t5.neo.org:20332"]))
