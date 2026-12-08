#!/usr/bin/env python3
"""Pay N3 contracts safely: get a contract's address FROM THE CHAIN, and check the contract reacted after you paid it.

  n3_contract.py address     <rpc> <contract>          → prints the contract's N-address (stdout), name + hash (stderr)
  n3_contract.py is-contract <rpc> <address|hash>      → exit 0 if a contract is deployed there, 1 if it's a plain account
  n3_contract.py check-event <rpc> <txid> <contract> [Event] [--wait S]
                                                       → exit 0 if the tx HALTed and <contract> emitted [Event]
                                                         (any event if none named); 1 if not; 2 if the tx FAULTed/is missing

<contract> = 0x… hash (display order), 40 hex chars, N… address, a native contract name (GasToken, NeoToken, …) or a
contract id. The node's `getcontractstate` decides: nothing is converted by hand or read from `neo-go util convert`
output (its "BE"/"LE" lines are both plausible-looking addresses; on 2026-12-07 the BE one cost 0.9 TestNet GAS, G141).
If the input names no contract but its byte-reversed form does, it says so and exits 1.

Why check-event: a NEP-17 transfer to a plain account always HALTs, so "HALT" doesn't mean the contract got paid.
A contract that accepts payments runs onNEP17Payment and usually emits its own event (NeoFS: Deposit, an auction: Bid).

Stdlib only. Tests: scripts/tests/test_n3_contract.py (offline, recorded TestNet replies; --live hits TestNet).
"""
import base64, hashlib, itertools, json, sys, time, urllib.error, urllib.request

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
ADDRESS_VERSION = 0x35
_ids = itertools.count(1)  # fresh id per request (G70)


class Fail(Exception):
    def __init__(self, msg, code=1):
        super().__init__(msg); self.code = code


def rpc(url, method, params):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params}).encode(),
                                 {"content-type": "application/json", "user-agent": "neo-kb-check"})  # G15
    with urllib.request.urlopen(req, timeout=60) as r:
        d = json.load(r)
    if "error" in d:
        raise Fail(f"{method}: {d['error'].get('message')} ({d['error'].get('code')})", 3)
    return d["result"]


def _b58(b):
    n, s = int.from_bytes(b, "big"), ""
    while n:
        n, r = divmod(n, 58); s = B58[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s


def hash_to_address(h):
    """0x display-order hash → N-address (the stored bytes are the reverse of the display form, G12)."""
    raw = bytes.fromhex(h.removeprefix("0x"))[::-1]
    p = bytes([ADDRESS_VERSION]) + raw
    return _b58(p + hashlib.sha256(hashlib.sha256(p).digest()).digest()[:4])


def address_to_hash(a):
    n = 0
    for c in a:
        if c not in B58: raise Fail(f"not an N3 address: {a!r}")
        n = n * 58 + B58.index(c)
    b = n.to_bytes(25, "big")
    if b[0] != ADDRESS_VERSION or hashlib.sha256(hashlib.sha256(b[:21]).digest()).digest()[:4] != b[21:]:
        raise Fail(f"not an N3 address (bad version or checksum): {a!r}")
    return "0x" + b[1:21][::-1].hex()


def _norm(x):
    x = str(x).strip()
    if x.startswith("N") and len(x) == 34: return address_to_hash(x)
    h = x.lower().removeprefix("0x")
    if len(h) == 40 and all(c in "0123456789abcdef" for c in h): return "0x" + h
    return x  # native name or id: the node resolves it


def _reverse(h): return "0x" + bytes.fromhex(h[2:])[::-1].hex()


def contract_state(url, contract):
    """getcontractstate via the node; Fail(1) with a byte-order hint when only the reversed hash is a contract."""
    key = _norm(contract)
    try:
        return rpc(url, "getcontractstate", [key])
    except Fail as e:
        if e.code != 3: raise
        hint = ""
        if key.startswith("0x") and len(key) == 42:
            try:
                other = rpc(url, "getcontractstate", [_reverse(key)])
                hint = (f"\n  but its byte-reversed hash {other['hash']} IS the contract {other['manifest']['name']} "
                        f"(address {hash_to_address(other['hash'])}): you have the stored byte order (G141). Don't send to {contract}.")
            except Fail:
                pass
        raise Fail(f"{contract}: no contract deployed there ({e}).{hint}", 1)


def contract_address(url, contract):
    st = contract_state(url, contract)
    return hash_to_address(st["hash"]), st


def check_event(url, txid, contract, event=None, wait=30):
    want = contract_state(url, contract)["hash"].lower()
    txid = "0x" + txid.lower().removeprefix("0x")
    deadline = time.time() + wait
    while True:
        try:
            log = rpc(url, "getapplicationlog", [txid]); break
        except Fail as e:
            if time.time() > deadline: raise Fail(f"{txid}: no application log ({e})", 2)
            time.sleep(2)
    ex = log["executions"][0]
    if ex["vmstate"] != "HALT":
        raise Fail(f"{txid}: {ex['vmstate']} {ex.get('exception') or ''}", 2)
    notes = ex.get("notifications", [])
    mine = [n["eventname"] for n in notes if n["contract"].lower() == want]
    if (event and event in mine) or (not event and mine):
        return mine
    seen = ", ".join(f"{n['eventname']} from {n['contract']}" for n in notes) or "none"
    raise Fail(f"{txid} HALTed but {want} emitted {'no ' + event if event else 'no event'} (events: {seen}). "
               "If you meant to pay that contract, the tokens went to a plain account instead.", 1)


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    wait = 30
    if "--wait" in argv: wait = float(argv[argv.index("--wait") + 1]); args.remove(argv[argv.index("--wait") + 1])
    if len(args) < 3: print(__doc__, file=sys.stderr); return 64
    cmd, url = args[0], args[1]
    try:
        if cmd == "address":
            addr, st = contract_address(url, args[2])
            print(f"{st['manifest']['name']} {st['hash']} (id {st['id']})", file=sys.stderr)
            print(addr)
        elif cmd == "is-contract":
            _, st = contract_address(url, args[2])
            print(f"contract {st['manifest']['name']} {st['hash']}")
        elif cmd == "check-event" and len(args) >= 4:
            mine = check_event(url, args[2], args[3], args[4] if len(args) > 4 else None, wait)
            print(f"ok: {', '.join(mine)}")
        else:
            print(__doc__, file=sys.stderr); return 64
        return 0
    except Fail as e:
        print(f"n3_contract: {e}", file=sys.stderr); return e.code
    except (urllib.error.URLError, OSError) as e:
        print(f"n3_contract: RPC {url}: {e}", file=sys.stderr); return 3


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
