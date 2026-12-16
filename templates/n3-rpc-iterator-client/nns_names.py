#!/usr/bin/env python3
"""List the NNS names an N3 account owns, with each name's expiry and address (TXT) record. Read-only.

  python3 nns_names.py <rpc url> <N… address or 0x script hash> [--max 20] [--nns 0x…]
  python3 nns_names.py --selftest

Works on public nodes with RPC sessions off (most of them, G186): `tokensOf` is read inside the VM with one
`invokescript` (iterate.py's window script, at most --max names), never through RPC iterator sessions. Then, per
name, `properties` (expiry) and `resolve(name, 16)` (the TXT record wallets use for the address, G145) as
separate read-only calls. A name that has expired is still listed by `tokensOf`, but `properties` and
`resolve` FAULT for it ("The name has expired."): each call's FAULT is caught and reported for that name
only, so one expired name doesn't sink the list. Output: a JSON array of
  {"name", "expires" (ms since epoch or null), "expired" (bool), "txt" (string or null), "error" (or null)}.
Python standard library only. NameService 0x50ac1c37690cc2cfc594472833cf57505d5f46de is the same on MainNet
and TestNet; --nns points at a local stand-in.
"""
import base64
import hashlib
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from iterate import RpcError, rpc, window_script  # noqa: E402

NNS = "0x50ac1c37690cc2cfc594472833cf57505d5f46de"
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def script_hash(account: str) -> str:
    """N… address (version 0x35, checksum checked) or 0x hash -> big-endian 0x hash, as RPC Hash160 params take."""
    if account.startswith("0x") and len(account) == 42:
        return account.lower()
    n = 0
    for c in account:
        if c not in B58:
            raise ValueError(f"not an N3 address or 0x hash: {account!r}")
        n = n * 58 + B58.index(c)
    raw = n.to_bytes(25, "big")
    if raw[0] != 0x35 or hashlib.sha256(hashlib.sha256(raw[:21]).digest()).digest()[:4] != raw[21:]:
        raise ValueError(f"bad N3 address (version or checksum): {account!r}")
    return "0x" + raw[1:21][::-1].hex()      # stored little-endian, shown big-endian (G12)


def owned_names(url, owner, max_names=20, nns=NNS):
    if not 1 <= max_names <= 100:
        raise ValueError("--max must be 1..100")
    script = window_script(nns, "tokensOf", [{"type": "Hash160", "value": script_hash(owner)}], 0, max_names)
    res = rpc(url, "invokescript", [base64.b64encode(script).decode()])
    if res.get("state") != "HALT":
        raise RpcError(f"tokensOf FAULT: {res.get('exception')}")
    names = [base64.b64decode(item["value"]).decode() for item in res["stack"][0]["value"]]
    return [name_info(url, n, nns) for n in names]


def name_info(url, name, nns=NNS):
    out = {"name": name, "expires": None, "expired": False, "txt": None, "error": None}
    props = rpc(url, "invokefunction", [nns, "properties", [{"type": "ByteArray", "value": base64.b64encode(name.encode()).decode()}]])
    if props.get("state") == "HALT":
        for kv in props["stack"][0].get("value") or []:
            if base64.b64decode(kv["key"].get("value", "")) == b"expiration":
                out["expires"] = int(kv["value"]["value"])
    else:
        out["error"] = props.get("exception")
        out["expired"] = "expired" in str(out["error"]).lower()
        return out                            # resolve would FAULT the same way
    res = rpc(url, "invokefunction", [nns, "resolve", [{"type": "String", "value": name}, {"type": "Integer", "value": "16"}]])
    if res.get("state") != "HALT":            # e.g. expired between the two calls; never fail the whole list
        out["error"] = res.get("exception")
        out["expired"] = "expired" in str(out["error"]).lower()
    elif res["stack"] and res["stack"][0]["type"] != "Any":
        out["txt"] = base64.b64decode(res["stack"][0]["value"]).decode(errors="replace")
    return out


def selftest():
    assert script_hash("NbTiM6h8r99kpRtb428XcsUk1TzKed2gTc") == script_hash(script_hash("NbTiM6h8r99kpRtb428XcsUk1TzKed2gTc"))
    try:
        script_hash("NbTiM6h8r99kpRtb428XcsUk1TzKed2gTd")
        raise AssertionError("bad checksum accepted")
    except ValueError:
        pass
    # Stubbed RPC: two names, the second expired (properties FAULTs); the list still comes back.
    import iterate
    b = lambda s: base64.b64encode(s.encode()).decode()
    def stub(url, method, params):
        if method == "invokescript":
            return {"state": "HALT", "stack": [{"type": "Array", "value": [{"type": "ByteString", "value": b("a.neo")}, {"type": "ByteString", "value": b("old.neo")}]}]}
        name = base64.b64decode(params[2][0]["value"]).decode() if params[1] == "properties" else params[2][0]["value"]
        if name == "old.neo":
            return {"state": "FAULT", "exception": "The name has expired.", "stack": []}
        if params[1] == "properties":
            return {"state": "HALT", "stack": [{"type": "Map", "value": [{"key": {"type": "ByteString", "value": b("expiration")}, "value": {"type": "Integer", "value": "1828175921603"}}]}]}
        return {"state": "HALT", "stack": [{"type": "ByteString", "value": b("NbTiM6h8r99kpRtb428XcsUk1TzKed2gTc")}]}
    real, g = iterate.rpc, globals()
    g["rpc"] = stub
    try:
        r = owned_names("stub", "NbTiM6h8r99kpRtb428XcsUk1TzKed2gTc")
    finally:
        g["rpc"] = real
    assert [x["name"] for x in r] == ["a.neo", "old.neo"], r
    assert r[0]["expires"] == 1828175921603 and r[0]["txt"] == "NbTiM6h8r99kpRtb428XcsUk1TzKed2gTc" and not r[0]["expired"], r[0]
    assert r[1]["expired"] and r[1]["txt"] is None, r[1]
    print("selftest OK")


def main(argv):
    if argv[1:2] == ["--selftest"]:
        return selftest()
    args, max_names, nns = [], 20, NNS
    it = iter(argv[1:])
    for a in it:
        if a == "--max":
            max_names = int(next(it))
        elif a == "--nns":
            nns = next(it)
        else:
            args.append(a)
    if len(args) != 2:
        sys.exit(__doc__)
    print(json.dumps(owned_names(args[0], args[1], max_names, nns), indent=1))


if __name__ == "__main__":
    main(sys.argv)
