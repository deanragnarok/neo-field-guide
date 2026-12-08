#!/usr/bin/env python3
"""Free dry run of a contract on a live N3 network: one `invokescript` that deploys the NEF + manifest through
ContractManagement and then calls the new contract, all inside a test run. Nothing is signed or sent, no wallet needed;
the signer is only named (scope CalledByEntry) so the deploy hash and CheckWitness work as they would for that account.

Usage: dryrun_deploy.py <rpc> <nef> <manifest> <sender: N… address or 0x… script hash> <contract hash from `neo-go contract calc-hash`>
  The contract hash may be calc-hash's whole output (`Contract hash: <hex>`, no 0x). Don't pass `neo-go util convert`'s
  "BE ScriptHash" as the sender: it is the stored byte order, not the 0x form (G141); pass the address.
         [--case NAME:METHOD:ARGS_JSON[;METHOD:ARGS_JSON…] …]
ARGS_JSON items: int, bool, "text", {"hex": "0102"}, {"repeat": ["x", 100]} (100 × "x").
Without --case it runs the TemporaryStorage probe set (scripts/probes/go-tempstorage), as in recipes/n3-temporary-storage.md.
Prints each case's state, gas over a deploy-only baseline, last stack item and exception.
Checked 2026-12-04 on N3 TestNet (NSPCC NeoGo 0.124.0, seed1t5 Neo 3.11.3) and MainNet (seed1 Neo 3.10.2, COZ NeoGo 0.124.0).
"""
import base64, hashlib, itertools, json, struct, sys, urllib.request

CM = "0xfffdc93764dbaddd97c48f252a53ea4643faa3fd"  # ContractManagement
SYS_CALL = hashlib.sha256(b"System.Contract.Call").digest()[:4]
_id = itertools.count(1)  # fresh id per request (G70)

def rpc(u, m, p):
    r = urllib.request.Request(u, json.dumps({"jsonrpc": "2.0", "id": next(_id), "method": m, "params": p}).encode(),
                               {"content-type": "application/json", "user-agent": "neo-kb-check"})  # G15
    d = json.load(urllib.request.urlopen(r, timeout=60))
    if "error" in d: raise RuntimeError(d["error"])
    return d["result"]

def data(b):
    if len(b) < 256: return bytes([0x0C, len(b)]) + b
    if len(b) < 65536: return b"\x0d" + struct.pack("<H", len(b)) + b
    return b"\x0e" + struct.pack("<I", len(b)) + b

def num(n):
    if -1 <= n <= 16: return bytes([0x10 + n]) if n >= 0 else b"\x0f"
    for op, size in ((0, 1), (1, 2), (2, 4), (3, 8), (4, 16)):
        try: return bytes([op]) + n.to_bytes(size, "little", signed=True)
        except OverflowError: pass
    raise ValueError(n)

def arg(a):
    if isinstance(a, bool): return b"\x08" if a else b"\x09"
    if isinstance(a, int): return num(a)
    if isinstance(a, dict) and "hex" in a: return data(bytes.fromhex(a["hex"]))
    if isinstance(a, dict) and "repeat" in a: return data(a["repeat"][0].encode() * a["repeat"][1])
    if isinstance(a, str): return data(a.encode())
    if isinstance(a, bytes): return data(a)
    raise ValueError(a)

def le(hx): return bytes.fromhex(hx.removeprefix("0x"))[::-1]  # 0x display form → script bytes (G12)

def call(h, method, args):
    s = (b"".join(arg(a) for a in reversed(args)) + num(len(args)) + b"\xc0") if args else b"\xc2"  # PACK / NEWARRAY0
    return s + num(15) + data(method.encode()) + data(le(h)) + b"\x41" + SYS_CALL  # CallFlags.All

def run(u, nef, man, sender, ph, calls):
    sc = call(CM, "deploy", [nef, man]) + b"\x45"  # DROP the returned contract state
    for i, (m, a) in enumerate(calls):
        sc += call(ph, m, a) + (b"" if i == len(calls) - 1 else b"\x45")
    return rpc(u, "invokescript", [base64.b64encode(sc).decode(), [{"account": sender, "scopes": "CalledByEntry"}]])

DAY = 86_400_000
K = {"hex": "01020304"}
TEMP_CASES = [
    ("putPerm 100B", [("putPerm", [K, {"repeat": ["x", 100]}])]),
    ("putTemp 100B 1 min", [("putTemp", [K, {"repeat": ["x", 100]}, 60_000])]),
    ("putTemp 100B 1 day", [("putTemp", [K, {"repeat": ["x", 100]}, DAY])]),
    ("putTemp 100B 30 d", [("putTemp", [K, {"repeat": ["x", 100]}, 30 * DAY])]),
    ("putTemp 100B 73 d", [("putTemp", [K, {"repeat": ["x", 100]}, 73 * DAY])]),
    ("putTemp 100B 365 d", [("putTemp", [K, {"repeat": ["x", 100]}, 365 * DAY])]),
    ("putPerm 1B", [("putPerm", [K, "y"])]),
    ("putTemp 1B 1 day", [("putTemp", [K, "y", DAY])]),
    ("putTemp 1B + getTemp", [("putTemp", [K, "y", DAY]), ("getTemp", [K])]),
    ("putTemp 1B + getExp", [("putTemp", [K, "y", DAY]), ("getExp", [K])]),
    ("putTempAt in the past", [("putTempAt", [K, "y", 1])]),
    ("putTemp > 1 year", [("putTemp", [K, "y", 31_536_000_001])]),
]

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def norm_sender(x):
    """N… address → 0x script hash (display order); 0x… / bare hex kept."""
    if x.startswith("N") and len(x) == 34:
        n = 0
        for c in x: n = n * 58 + B58.index(c)
        return "0x" + n.to_bytes(25, "big")[1:21][::-1].hex()
    return norm_hash(x)
def norm_hash(x):
    """'Contract hash: abcd…' or 'abcd…' or '0xabcd…' → '0xabcd…' (calc-hash prints the label and no 0x)."""
    h = x.strip().split()[-1].lower().removeprefix("0x")
    if len(h) != 40 or any(c not in "0123456789abcdef" for c in h): sys.exit(f"not a script hash: {x!r}")
    return "0x" + h

def main():
    a = sys.argv[1:]
    if len(a) < 5: sys.exit(__doc__)
    u, nef, man, sender, ph = a[0], open(a[1], "rb").read(), open(a[2]).read(), norm_sender(a[3]), norm_hash(a[4])
    cases = TEMP_CASES
    if "--case" in a:
        cases = []
        for i, x in enumerate(a):
            if x == "--case":
                name, rest = a[i + 1].split(":", 1)
                cases.append((name, [(c.split(":", 1)[0], json.loads(c.split(":", 1)[1])) for c in rest.split(";")]))
    base = run(u, nef, man, sender, ph, [])  # deploy only... returns nothing on the stack
    b = int(base["gasconsumed"])
    print(f"{u} deploy only: {base['state']} {b / 1e8:.8f} GAS {base.get('exception') or ''}")
    for name, cs in cases:
        r = run(u, nef, man, sender, ph, cs)
        st = r["stack"][-1] if r.get("stack") else None
        print(f"  {name:24s} {r['state']:5s} +{(int(r['gasconsumed']) - b) / 1e8:.8f}  {st}  {r.get('exception') or ''}")

if __name__ == "__main__":
    main()
