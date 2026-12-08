#!/usr/bin/env python3
"""Read every item of an iterator returned by an N3 contract method over JSON-RPC.

Standard library only (Python 3.9+). Two strategies:

1. sessions (default): `invokefunction` -> stack[0] is an InteropInterface with an
   iterator `id` and the result carries a `session` -> page with `traverseiterator`
   -> always `terminatesession`. Works on neo-cli (RpcServer SessionEnabled) and NeoGo
   nodes that enable sessions, and on Neo-Express.
2. in-VM (fallback, or --mode vm): build a script that calls the method and copies the
   iterator into an Array inside the VM, then run it with `invokescript`. Works on nodes
   with sessions off. Limited by the node's MaxGasInvoke, so it suits hundreds of items,
   not millions.

Both are read-only test invocations: nothing is signed or sent.

Usage:
  python3 iterate.py <rpc-url> <contract-hash> <method> [arg ...] [--mode auto|session|vm] [--page N]
  args: hash160:0x<40 hex BE> | int:<n> | str:<text> | bytes:<base64> | bool:true|false
Examples:
  python3 iterate.py https://testnet1.neo.coz.io:443 0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5 getAllCandidates
  python3 iterate.py http://127.0.0.1:50012 0x<nft> tokensOf hash160:0x<owner> --page 2
  python3 iterate.py --selftest
"""
import base64
import hashlib
import itertools
import json
import sys
import urllib.request

USER_AGENT = "neo-field-guide-iterate/1.0"  # some public RPCs return 403 to default library UAs (G15)


class RpcError(Exception):
    pass


_ids = itertools.count(1)


def rpc(url, method, params):
    # A fresh JSON-RPC id on every call. COZ public endpoints (mainnet1/testnet1.neo.coz.io) sit behind a
    # cache keyed on the request body that replays identical requests for ~1-2 s, so repeated
    # traverseiterator calls with the same id all returned the first page (G70, 2026-11-22).
    body = json.dumps({"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params}).encode()
    req = urllib.request.Request(url, body, {"content-type": "application/json", "user-agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as r:
        d = json.load(r)
    if "error" in d:
        raise RpcError(f"{method}: {d['error']}")
    return d["result"]


# ---------------------------------------------------------------- args

def parse_arg(s):
    """CLI arg -> RPC ContractParameter JSON."""
    kind, _, v = s.partition(":")
    kind = kind.lower()
    if kind == "hash160":
        return {"type": "Hash160", "value": v if v.startswith("0x") else "0x" + v}
    if kind == "int":
        return {"type": "Integer", "value": str(int(v))}
    if kind == "str":
        return {"type": "String", "value": v}
    if kind == "bytes":
        return {"type": "ByteArray", "value": v}
    if kind == "bool":
        return {"type": "Boolean", "value": v.lower() == "true"}
    raise ValueError(f"unknown arg type in {s!r}")


# ---------------------------------------------------------------- strategy 1: sessions

def iterate_session(url, contract, method, args, page=100):
    res = rpc(url, "invokefunction", [contract, method, args])
    if res.get("state") != "HALT":
        raise RpcError(f"{method} FAULT: {res.get('exception')}")
    item = res["stack"][0]
    session = res.get("session")
    # Some nodes expand the iterator inline: {"type":"InteropInterface","iterator":[...],"truncated":bool}
    # (sessions off, or NeoGo SessionExpansionEnabled). Seen on testnet2.neo.coz.io, 2026-11-21.
    inline = item.get("iterator", item.get("value") if item.get("type") == "Iterator" else None)
    if not session or "id" not in item:
        if inline is not None and not item.get("truncated", False):
            return inline
        raise RpcError("node returned no iterator session (sessions disabled, or result truncated)")
    out = list(inline or [])  # with expansion + sessions the first batch is inline, the rest via traverse
    first = None
    try:
        while True:
            chunk = rpc(url, "traverseiterator", [session, item["id"], page])
            if first is None:
                first = chunk
            elif chunk and chunk == first:
                # Guard: a page identical to the first one means the endpoint replays responses (G70:
                # body-keyed cache on COZ endpoints, avoided by the unique ids in rpc()) or restarts the
                # iterator. Either way paging can't finish correctly, so let auto mode fall back to vm.
                raise RpcError("traverseiterator returned the first page again; can't page on this node")
            out.extend(chunk)
            if len(chunk) < page:
                return out
    finally:
        try:
            rpc(url, "terminatesession", [session])  # sessions also expire on their own (SessionExpirationTime)
        except Exception:
            pass


# ---------------------------------------------------------------- strategy 2: in-VM unwrap

OP = dict(PUSHINT8=0x00, PUSHINT16=0x01, PUSHINT32=0x02, PUSHINT64=0x03, PUSHINT128=0x04, PUSHT=0x08, PUSHF=0x09,
          PUSHDATA1=0x0C, PUSHDATA2=0x0D, PUSHM1=0x0F, PUSH0=0x10, JMP=0x22, JMPIFNOT=0x26, SYSCALL=0x41, DROP=0x45,
          DUP=0x4A, PICK=0x4D, SWAP=0x50, PACK=0xC0, NEWARRAY0=0xC2, APPEND=0xCF)


def syscall(name):
    return bytes([OP["SYSCALL"]]) + hashlib.sha256(name.encode()).digest()[:4]


def push_bytes(b):
    if len(b) < 0x100:
        return bytes([OP["PUSHDATA1"], len(b)]) + b
    return bytes([OP["PUSHDATA2"]]) + len(b).to_bytes(2, "little") + b


def push_int(n):
    if -1 <= n <= 16:
        return bytes([OP["PUSH0"] + n]) if n >= 0 else bytes([OP["PUSHM1"]])
    for op, size in (("PUSHINT8", 1), ("PUSHINT16", 2), ("PUSHINT32", 4), ("PUSHINT64", 8), ("PUSHINT128", 16)):
        try:
            return bytes([OP[op]]) + n.to_bytes(size, "little", signed=True)
        except OverflowError:
            continue
    raise ValueError("integer too large")


def push_param(p):
    t, v = p["type"], p["value"]
    if t == "Hash160":
        return push_bytes(bytes.fromhex(v[2:] if v.startswith("0x") else v)[::-1])  # BE display -> LE (G12)
    if t == "Integer":
        return push_int(int(v))
    if t == "String":
        return push_bytes(v.encode())
    if t == "ByteArray":
        return push_bytes(base64.b64decode(v))
    if t == "Boolean":
        return bytes([OP["PUSHT"] if v else OP["PUSHF"]])
    raise ValueError(f"unsupported param type {t}")


def unwrap_script(contract, method, args):
    """Same as C# ScriptBuilder.EmitDynamicCall + the loop in templates/n3-csharp-nep11 (G68)."""
    s = b""
    for p in reversed(args):
        s += push_param(p)
    s += push_int(len(args)) + bytes([OP["PACK"]])
    s += push_int(15)                                  # CallFlags.All
    s += push_bytes(method.encode())
    s += push_bytes(bytes.fromhex(contract[2:] if contract.startswith("0x") else contract)[::-1])
    s += syscall("System.Contract.Call")               # [it]
    s += bytes([OP["NEWARRAY0"], OP["SWAP"]])          # [arr, it]
    s += bytes([OP["DUP"]])                            # loop: [arr, it, it]
    s += syscall("System.Iterator.Next")               # [arr, it, more]
    s += bytes([OP["JMPIFNOT"], 14])                   # -> end
    s += bytes([OP["DUP"]]) + syscall("System.Iterator.Value")  # [arr, it, val]
    s += bytes([0x12, OP["PICK"], OP["SWAP"], OP["APPEND"]])     # PUSH2 PICK SWAP APPEND -> [arr, it]
    s += bytes([OP["JMP"], (-18) & 0xFF])              # -> loop
    s += bytes([OP["DROP"]])                           # end: [arr]
    return s


def iterate_vm(url, contract, method, args):
    script = base64.b64encode(unwrap_script(contract, method, args)).decode()
    res = rpc(url, "invokescript", [script])
    if res.get("state") != "HALT":
        raise RpcError(f"invokescript FAULT: {res.get('exception')} (gas {res.get('gasconsumed')})")
    return res["stack"][0]["value"]


def iterate(url, contract, method, args=(), mode="auto", page=100):
    args = list(args)
    if mode == "session":
        return iterate_session(url, contract, method, args, page)
    if mode == "vm":
        return iterate_vm(url, contract, method, args)
    try:
        return iterate_session(url, contract, method, args, page)
    except RpcError as e:
        if "session" not in str(e):
            raise
        return iterate_vm(url, contract, method, args)


# ---------------------------------------------------------------- self-test (offline)

def selftest():
    # Known syscall encodings, as seen in real neoxp transaction scripts (2026-11-21).
    assert syscall("System.Contract.Call") == bytes.fromhex("41627d5b52"), syscall("System.Contract.Call").hex()
    assert push_int(10000) == bytes.fromhex("011027")  # PUSHINT16 10000, from a neoxp policy-set tx
    assert push_int(15) == b"\x1f" and push_int(-1) == b"\x0f" and push_int(100000000000)[0] == OP["PUSHINT64"]
    s = unwrap_script("0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5", "tokensOf",
                      [{"type": "Hash160", "value": "0x" + "11" * 19 + "22"}])
    assert s[:2] == bytes([OP["PUSHDATA1"], 20]) and s[2] == 0x22, "Hash160 must be pushed little-endian"
    loop = s.index(bytes([OP["NEWARRAY0"], OP["SWAP"]])) + 2       # DUP at loop start
    jmpifnot = loop + 6
    assert s[jmpifnot] == OP["JMPIFNOT"] and s[jmpifnot + s[jmpifnot + 1]] == OP["DROP"]
    jmp = len(s) - 3
    assert s[jmp] == OP["JMP"] and jmp - 18 == loop
    print("selftest OK")


def main(argv):
    if argv[1:2] == ["--selftest"]:
        selftest()
        return 0
    mode, page, pos = "auto", 100, []
    it = iter(argv[1:])
    for a in it:
        if a == "--mode":
            mode = next(it)
        elif a == "--page":
            page = int(next(it))
        else:
            pos.append(a)
    if len(pos) < 3:
        print(__doc__)
        return 2
    url, contract, method, *raw = pos
    items = iterate(url, contract, method, [parse_arg(a) for a in raw], mode, page)
    print(json.dumps(items))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
