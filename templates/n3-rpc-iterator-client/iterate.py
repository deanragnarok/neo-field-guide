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


# ---------------------------------------------------------------- strategy 2: in-VM unwrap, in windows

OP = dict(PUSHINT8=0x00, PUSHINT16=0x01, PUSHINT32=0x02, PUSHINT64=0x03, PUSHINT128=0x04, PUSHT=0x08, PUSHF=0x09,
          PUSHDATA1=0x0C, PUSHDATA2=0x0D, PUSHM1=0x0F, PUSH0=0x10, JMP=0x22, JMPIFNOT=0x26, SYSCALL=0x41, DROP=0x45,
          DUP=0x4A, OVER=0x4B, PICK=0x4D, SWAP=0x50, DEC=0x9D, PACK=0xC0, NEWARRAY0=0xC2, APPEND=0xCF)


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


def assemble(parts):
    """parts: bytes, ("label", name) or (jump_opcode, name). Short jumps only (offset -128..127)."""
    pos, labels, size = {}, {}, 0
    for i, x in enumerate(parts):
        if isinstance(x, tuple) and x[0] == "label":
            labels[x[1]] = size
        else:
            pos[i] = size
            size += 2 if isinstance(x, tuple) else len(x)
    out = b""
    for i, x in enumerate(parts):
        if isinstance(x, tuple) and x[0] == "label":
            continue
        if isinstance(x, tuple):
            off = labels[x[1]] - pos[i]
            assert -128 <= off <= 127, "jump too far"
            out += bytes([x[0], off & 0xFF])
        else:
            out += x
    return out


def window_script(contract, method, args, skip=0, take=500):
    """Call the method, step over `skip` items, return an Array of the next <= `take` items.

    Same idea as C# ScriptBuilder.EmitDynamicCall + the loop in templates/n3-csharp-nep11 (G68), but
    bounded: one Array holding the whole iterator hits the VM's MaxStackSize (2048 stack items,
    nested items included) after a few hundred items, so a long list is read in windows.
    """
    call = b""
    for p in reversed(args):
        call += push_param(p)
    call += push_int(len(args)) + bytes([OP["PACK"]])
    call += push_int(15)                                         # CallFlags.All
    call += push_bytes(method.encode())
    call += push_bytes(bytes.fromhex(contract[2:] if contract.startswith("0x") else contract)[::-1])
    call += syscall("System.Contract.Call")                      # [it]
    J, JN = OP["JMP"], OP["JMPIFNOT"]
    return assemble([
        call, push_int(skip),                                    # [it, k]
        ("label", "skip"),
        bytes([OP["DUP"]]), (JN, "skipped"),                     # k == 0 -> done skipping
        bytes([OP["OVER"]]), syscall("System.Iterator.Next"), (JN, "skipped"),  # list ended early
        bytes([OP["DEC"]]), (J, "skip"),
        ("label", "skipped"),
        bytes([OP["DROP"], OP["NEWARRAY0"], OP["SWAP"]]), push_int(take),       # [arr, it, n]
        ("label", "loop"),
        bytes([OP["DUP"]]), (JN, "done"),                        # window full
        bytes([OP["OVER"]]), syscall("System.Iterator.Next"), (JN, "done"),
        bytes([OP["OVER"]]), syscall("System.Iterator.Value"),   # [arr, it, n, val]
        bytes([0x13, OP["PICK"], OP["SWAP"], OP["APPEND"]]),     # PUSH3 PICK SWAP APPEND -> [arr, it, n]
        bytes([OP["DEC"]]), (J, "loop"),
        ("label", "done"),
        bytes([OP["DROP"], OP["DROP"]]),                         # [arr]
    ])


def iterate_vm(url, contract, method, args, window=500):
    """Read the whole iterator with one invokescript per window. Each call re-runs the method and
    steps over the items already read, so the method must return the same order every time (storage
    Find does). A window that hits MaxStackSize (big items) is halved and retried."""
    out = []
    start = rpc(url, "getblockcount", [])
    while True:
        script = base64.b64encode(window_script(contract, method, args, len(out), window)).decode()
        res = rpc(url, "invokescript", [script])
        if res.get("state") != "HALT":
            exc = str(res.get("exception"))
            if window > 1 and ("stack is too big" in exc or "MaxStackSize" in exc):
                window //= 2
                continue
            raise RpcError(f"invokescript FAULT: {exc} (gas {res.get('gasconsumed')})")
        chunk = res["stack"][0]["value"]
        out.extend(chunk)
        if len(chunk) < window:
            if rpc(url, "getblockcount", []) != start:
                # Each window ran at the then-current block: a list that changed in between can skip or
                # repeat items. Fine for display; for payouts or snapshots read again (or use an indexer).
                sys.stderr.write("iterate: new block(s) during the read; the list may have changed between windows\n")
            return out


def iterate(url, contract, method, args=(), mode="auto", page=100):
    args = list(args)
    if mode == "session":
        return iterate_session(url, contract, method, args, page)
    if mode == "vm":
        return iterate_vm(url, contract, method, args)
    try:
        return iterate_session(url, contract, method, args, page)
    except RpcError as e:
        # The method itself FAULTed: the in-VM read would FAULT the same way, so report it as is.
        if str(e).startswith(f"{method} FAULT"):
            raise
        # Anything else from the session path (no session, sessions switched off partway through:
        # traverseiterator -601 "Sessions disabled", the G70 replay guard, an expired session) ->
        # start again with the in-VM read. Nothing from the session pages is kept, so no partial list.
        sys.stderr.write(f"iterate: session read failed ({e}); falling back to the in-VM read\n")
        return iterate_vm(url, contract, method, args)


# ---------------------------------------------------------------- self-test (offline)

def selftest():
    # Known syscall encodings, as seen in real neoxp transaction scripts (2026-11-21).
    assert syscall("System.Contract.Call") == bytes.fromhex("41627d5b52"), syscall("System.Contract.Call").hex()
    assert push_int(10000) == bytes.fromhex("011027")  # PUSHINT16 10000, from a neoxp policy-set tx
    assert push_int(15) == b"\x1f" and push_int(-1) == b"\x0f" and push_int(100000000000)[0] == OP["PUSHINT64"]
    s = window_script("0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5", "tokensOf",
                      [{"type": "Hash160", "value": "0x" + "11" * 19 + "22"}], skip=1000, take=200)
    assert s[:2] == bytes([OP["PUSHDATA1"], 20]) and s[2] == 0x22, "Hash160 must be pushed little-endian"
    assert push_int(1000) in s and push_int(200) in s
    # every short jump lands on an instruction boundary inside the script
    nxt, jumps = syscall("System.Iterator.Next"), [i for i in range(len(s) - 1) if s[i] in (OP["JMP"], OP["JMPIFNOT"])]
    call_end = s.index(syscall("System.Contract.Call")) + 5
    for i in [j for j in jumps if j >= call_end]:
        t = i + int.from_bytes(s[i + 1:i + 2], "little", signed=True)
        assert call_end <= t < len(s), (i, t)
    assert s.endswith(bytes([OP["DROP"], OP["DROP"]])) and s.count(nxt) == 2
    _selftest_auto_fallback()
    print("selftest OK")


def _selftest_auto_fallback():
    """auto mode falls back to the VM read for any session-path failure (G186), not for a FAULT."""
    import io
    g, saved_rpc, saved_vm, saved_err = globals(), rpc, iterate_vm, sys.stderr
    ok = {"state": "HALT", "session": "s1", "stack": [{"type": "InteropInterface", "id": "i1"}]}

    def stub(make_traverse):
        state = {}
        def fake(url, method, params):
            if method == "invokefunction":
                state["t"] = make_traverse()  # a fresh iterator per read
                return ok
            if method == "traverseiterator":
                return state["t"]()
            return True  # terminatesession
        return fake

    def disabled_midway():
        pages = iter([[1, 2]])
        def t():
            p = next(pages, None)
            if p is None:
                raise RpcError("traverseiterator: {'code': -601, 'message': 'Sessions disabled'}")
            return p
        return t
    cases = {
        "sessions off partway": stub(disabled_midway),
        "G70 replay guard": stub(lambda: (lambda: [1, 2])),
    }
    try:
        sys.stderr = io.StringIO()
        g["iterate_vm"] = lambda *a: ["vm"]
        for name, fake in cases.items():
            g["rpc"] = fake
            assert iterate("u", "0x00", "m", [], "auto", page=2) == ["vm"], name
            try:
                iterate("u", "0x00", "m", [], "session", page=2)
                raise AssertionError(name + ": session mode must raise")
            except RpcError:
                pass
        g["rpc"] = lambda url, method, params: {"state": "FAULT", "exception": "boom"}
        try:
            iterate("u", "0x00", "m", [], "auto")
            raise AssertionError("a FAULT must not fall back")
        except RpcError as e:
            assert "FAULT" in str(e)
    finally:
        g["rpc"], g["iterate_vm"], sys.stderr = saved_rpc, saved_vm, saved_err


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
