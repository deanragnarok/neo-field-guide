#!/usr/bin/env python3
"""G187 receiver probe: can one receiver stop a contract's batch payout to everyone?

Needs Batcher and HostileReceiver (this folder) deployed by <owner> on a local chain, and Batcher
holding at least 3 GAS. Every scenario is one test run (invokescript) that chains several calls,
with the owner and two users as signers (no signatures: a test run accepts listed signers).
Nothing is signed or sent; no wallet is read.

  python3 batch_probe.py <rpc> <batcher 0x…> <receiver 0x…> <owner N…> <user1 N…> <user2 N…>

For each receiver mode (0 accept, 1 THROW, 2 ASSERT, 3 ABORT, 4 runs out of GAS):
  push    payAll([user1, receiver, user2], 1 GAS)          (no try/catch)
  wrapped payAllWrapped([user1, receiver, user2], 1 GAS)   (each transfer in try/catch)
  pull    credit(...) then withdraw(user1), withdraw(user2) (each user takes their own share)
then reads the GAS balances inside the same run. Prints one line per run and a JSON summary.
Exit 0 = the run finished (the results are the finding, not a pass/fail), 3 = node error.
"""
import base64, json, os, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from n3_contract import rpc, address_to_hash, Fail  # noqa: E402

GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf"
ONE = 100_000_000
MODES = {0: "accept", 1: "THROW", 2: "ASSERT", 3: "ABORT", 4: "out of GAS"}


def h160(x): return {"type": "Hash160", "value": x}
def arr(xs): return {"type": "Array", "value": [h160(x) for x in xs]}
def num(n): return {"type": "Integer", "value": str(n)}


def script(url, contract, method, args):
    return base64.b64decode(rpc(url, "invokefunction", [contract, method, args])["script"])


def val(item):
    t, v = item["type"], item.get("value")
    if t == "Integer": return int(v)
    if t == "Boolean": return v
    if t == "Any": return None
    return v


def main(argv):
    if len(argv) != 7:
        print(__doc__); return 2
    url, batcher, recv = argv[1], argv[2].lower(), argv[3].lower()
    owner, u1, u2 = (address_to_hash(a) for a in argv[4:7])
    signers = [{"account": a, "scopes": "CalledByEntry"} for a in (owner, u1, u2)]
    payees = [u1, recv, u2]
    names = {u1: "user1", recv: "receiver", u2: "user2", batcher: "batcher"}
    balances = b"".join(script(url, GAS, "balanceOf", [h160(a)]) for a in (u1, recv, u2, batcher))
    summary = []
    for mode, mname in MODES.items():
        setmode = script(url, recv, "setMode", [num(mode)])
        runs = {
            "push": setmode + script(url, batcher, "payAll", [arr(payees), num(ONE)]),
            "wrapped": setmode + script(url, batcher, "payAllWrapped", [arr(payees), num(ONE)]),
            "pull": setmode + script(url, batcher, "credit", [arr(payees), num(ONE)])
                    + script(url, batcher, "withdraw", [h160(u1)]) + script(url, batcher, "withdraw", [h160(u2)]),
        }
        before = [val(i) for i in rpc(url, "invokescript", [base64.b64encode(balances).decode(), signers])["stack"]]
        for kind, s in runs.items():
            r = rpc(url, "invokescript", [base64.b64encode(s + balances).decode(), signers])
            st = [val(i) for i in r.get("stack", [])]
            row = {"mode": mname, "kind": kind, "vmstate": r["state"], "exception": r.get("exception"),
                   "gas": int(r["gasconsumed"]) / 1e8}
            if r["state"] == "HALT":
                after = st[-4:]
                row["delta"] = {names[a]: (after[i] - before[i]) / ONE for i, a in enumerate((u1, recv, u2, batcher))}
                row["events"] = [(n["contract"][:8] if n["contract"] != batcher else "batcher") + ":" + n["eventname"]
                                 + ("" if n["contract"] != batcher else "(" + names.get(
                                     "0x" + base64.b64decode(n["state"]["value"][0]["value"])[::-1].hex(), "?") + ")")
                                 for n in r.get("notifications", []) if n["eventname"] in ("Paid", "Skipped")
                                 or (n["contract"] == GAS and n["eventname"] == "Transfer")]
                row["events"] = [e for e in row["events"] if not e.startswith(GAS[:8])] + \
                    [f"GAS Transfer x{sum(1 for n in r.get('notifications', []) if n['contract'] == GAS and n['eventname'] == 'Transfer')}"]
            summary.append(row)
            detail = row.get("delta", row["exception"])
            print(f"{mname:10} {kind:8} {r['state']:5} gas {row['gas']:<11} {detail} {row.get('events', '')}")
    print(json.dumps(summary))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Fail as e:
        print(f"node error: {e}", file=sys.stderr); sys.exit(3)
