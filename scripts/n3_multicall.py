#!/usr/bin/env python3
"""Build one N3 transaction with several contract calls (e.g. "transfer GAS to a contract, then call it") for
`neo-go wallet sign` to sign and send. The neo-go CLI's `contract invokefunction` makes one call per transaction, and
nothing in it takes a ready script; its signing command takes a ParameterContext, which this writes.

  n3_multicall.py <rpc> <from N-address> <calls.json> [--out ctx.json] [--blocks N] [--extra-sysfee DATOSHI]
  neo-go wallet sign --wallet-config <cfg.yml> -a <from N-address> --in ctx.json -r <rpc> --await

calls.json: a list of calls, in order, with args as the RPC takes them (invokefunction parameters):
  [{"contract": "0xd2a4cff31913016155e38e474a2c06d08be276cf", "method": "transfer", "abortOnFail": true,
    "args": [{"type": "Hash160", "value": "0x…from"}, {"type": "Hash160", "value": "0x…to"},
             {"type": "Integer", "value": "1"}, {"type": "Any"}]},
   {"contract": "0x…", "method": "…", "args": […]}]
"abortOnFail": true adds ASSERT after the call (use it on a call that returns a bool, G30/G129).

What it does: each call's script from `invokefunction` (the node encodes the arguments), concatenated; a test run
(`invokescript`) with the sender as the only signer, scope CalledByEntry, which must HALT (nothing is written
otherwise); the system fee = its gasconsumed (+ --extra-sysfee); the network fee from `calculatenetworkfee`, priced
with a stand-in single-signature signer of the same size (FEE_PROBE below), because the exact fee of a standard
account doesn't depend on its key, so no wallet file is read (G182). ValidUntilBlock = height + --blocks (default
1000, ≈ 50 min at 3 s blocks). The context's "items" is left empty: `neo-go wallet sign` adds the account's
verification script from the wallet and signs. Only for a standard single-signature sender; a multi-signature or
contract account needs more network fee, and the node refuses the transaction (nothing is spent).

Nothing here signs or sends; neo-go does, with the key staying inside it. The hash printed is the transaction's id.
After sending, check the result: `getapplicationlog`, or `n3_contract.py check-event` when a contract was paid.
A transaction that isn't in a block by its ValidUntilBlock never will be; until then don't build a second one.

Stdlib only. Recipe: recipes/n3-neogo-multicall.md. Tests: scripts/tests/test_n3_multicall.py.
"""
import base64, hashlib, json, os, secrets, struct, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from n3_contract import Fail, Nodes, NET_ERRORS, address_to_hash, first_up, rpc   # noqa: E402

# PUSHDATA1 <the secp256r1 generator point> SYSCALL System.Crypto.CheckSig: a standard account nobody can sign for.
FEE_PROBE_VERIFICATION = bytes.fromhex("0c21036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964156e7b327")
FEE_PROBE_ACCOUNT_LE = hashlib.new("ripemd160", hashlib.sha256(FEE_PROBE_VERIFICATION).digest()).digest()
CALLED_BY_ENTRY = 0x01
ASSERT = 0x39


def varint(n):
    if n < 0xFD: return bytes([n])
    if n <= 0xFFFF: return b"\xfd" + struct.pack("<H", n)
    return b"\xfe" + struct.pack("<I", n)


def unsigned_tx(script, signer_le, sysfee, netfee, vub, nonce):
    """Transaction v0 without witnesses: the bytes that are hashed and signed (neo-go's ParameterContext "data")."""
    return (bytes([0]) + struct.pack("<I", nonce) + struct.pack("<q", sysfee) + struct.pack("<q", netfee)
            + struct.pack("<I", vub) + varint(1) + signer_le + bytes([CALLED_BY_ENTRY]) + varint(0)
            + varint(len(script)) + script)


def tx_hash(unsigned):
    return "0x" + hashlib.sha256(unsigned).digest()[::-1].hex()


def call_script(url, call):
    args = [{"type": "Any"} if a.get("type") == "Any" else a for a in call.get("args", [])]
    r = rpc(url, "invokefunction", [call["contract"], call["method"], args])
    s = base64.b64decode(r["script"])
    return s + (bytes([ASSERT]) if call.get("abortOnFail") else b"")


def build(url, sender, calls, blocks=1000, extra_sysfee=0, nonce=None):
    """→ (context dict, summary dict). Raises Fail if the test run doesn't HALT."""
    signer_hash = address_to_hash(sender)                        # display order, 0x…
    signer_le = bytes.fromhex(signer_hash[2:])[::-1]
    magic = rpc(url, "getversion", [])["protocol"]["network"]
    script = b"".join(call_script(url, c) for c in calls)
    b64 = base64.b64encode(script).decode()
    test = rpc(url, "invokescript", [b64, [{"account": signer_hash, "scopes": "CalledByEntry"}]])
    if test["state"] != "HALT":
        raise Fail(f"test run {test['state']}: {test.get('exception')}. Nothing written; fix the calls first.", 1)
    sysfee = int(test["gasconsumed"]) + int(extra_sysfee)
    probe = unsigned_tx(script, FEE_PROBE_ACCOUNT_LE, 0, 0, 0, 1) + varint(1) + varint(0) + varint(len(FEE_PROBE_VERIFICATION)) + FEE_PROBE_VERIFICATION
    netfee = int(rpc(url, "calculatenetworkfee", [base64.b64encode(probe).decode()])["networkfee"])
    height = rpc(url, "getblockcount", [])
    vub = height + int(blocks)
    nonce = secrets.randbits(32) if nonce is None else nonce
    un = unsigned_tx(script, signer_le, sysfee, netfee, vub, nonce)
    h = tx_hash(un)
    ctx = {"type": "Neo.Network.P2P.Payloads.Transaction", "network": magic, "hash": h,
           "data": base64.b64encode(un).decode(), "items": {}}
    summary = {"hash": h, "network": magic, "sender": sender, "signer": signer_hash, "scope": "CalledByEntry",
               "calls": len(calls), "script": b64, "sysfee": sysfee, "netfee": netfee, "validUntilBlock": vub,
               "height": height, "size_signed": len(un) + 1 + 1 + 66 + 1 + len(FEE_PROBE_VERIFICATION),   # + witness: signature push, CheckSig script
               "stack": test.get("stack"), "notifications": [n["eventname"] for n in test.get("notifications", [])]}
    return ctx, summary


def main(argv):
    opts = {}
    args = []
    it = iter(argv)
    for a in it:
        if a in ("--out", "--blocks", "--extra-sysfee"): opts[a] = next(it)
        elif a == "--no-backups": opts[a] = True
        else: args.append(a)
    if len(args) != 3:
        print(__doc__, file=sys.stderr); return 64
    url, sender, calls_file = args
    calls = json.load(open(calls_file))
    if not isinstance(calls, list) or not calls:
        print("n3_multicall: calls.json must be a non-empty list", file=sys.stderr); return 64
    out = opts.get("--out", "ctx.json")
    try:
        ctx, s = first_up(Nodes(url, not opts.get("--no-backups")),
                          lambda u: build(u, sender, calls, int(opts.get("--blocks", 1000)), int(opts.get("--extra-sysfee", 0))))
    except Fail as e:
        print(f"n3_multicall: {e}", file=sys.stderr); return e.code
    except NET_ERRORS as e:
        print(f"n3_multicall: RPC: {e}", file=sys.stderr); return 3
    with open(out, "w") as f: json.dump(ctx, f)
    g = lambda d: f"{d / 1e8:.8f}"
    print(f"tx {s['hash']} ({s['calls']} calls, signer {s['sender']} CalledByEntry, valid until block {s['validUntilBlock']})", file=sys.stderr)
    print(f"test run HALT, events {', '.join(s['notifications']) or 'none'}", file=sys.stderr)
    print(f"fees: system {g(s['sysfee'])} + network {g(s['netfee'])} = {g(s['sysfee'] + s['netfee'])} GAS", file=sys.stderr)
    print(f"context → {out}; sign and send with:\n  neo-go wallet sign --wallet-config <cfg.yml> -a {sender} --in {out} -r <rpc> --await", file=sys.stderr)
    print(s["hash"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
