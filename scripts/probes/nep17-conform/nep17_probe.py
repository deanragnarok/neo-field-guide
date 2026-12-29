#!/usr/bin/env python3
"""Read-only NEP-17 behaviour probe: does a deployed token keep the standard's MUSTs?

Every call is a test run (invokefunction / invokescript) with a signer that has no signature:
CheckWitness passes for a listed signer during a test run, so the probe can "transfer" from a real
holder. Nothing is signed and nothing is sent; no wallet is read. A contract can detect a test run (G214), so a pass
shows no mistakes, not good intent.

  python3 nep17_probe.py <rpc> <contract 0x… display order> <holder N… address> [--receiver-contract 0x…]

Checks (NEP-17 text: github.com/neo-project/proposals/blob/master/nep-17.mediawiki):
  1. transfer without the sender's witness  -> HALT, false (MUST return false, not throw)
  2. transfer of balance+1 with the witness  -> HALT, false
  3. transfer of 0 with the witness          -> HALT, true, exactly one Transfer(from, to, 0)
  4. self-transfer of 1                      -> HALT, true, Transfer(from, from, 1)
  5. transfer of 1                           -> true, one Transfer(from, to, 1), balances -1/+1, supply unchanged
  6. negative amount                         -> FAULT (MUST throw)
  7. to a contract without onNEP17Payment    -> FAULT (the token MUST call it)
  8. balanceOf(19-byte value)                -> FAULT (SHOULD throw)
Exit 0 = all MUSTs pass (SHOULDs only warn), 1 = a MUST failed, 3 = node error.
"""
import base64, json, sys, os

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from n3_contract import rpc, address_to_hash, Fail  # noqa: E402

STDLIB = "0xacce6fd80d44e1796aa0c2c625e9e4e0ce39efc0"   # native, has no onNEP17Payment
OTHER = "0x" + "11" * 20                                    # an unused account


def h160(display):  # display order 0x… -> ContractParameter Hash160 (neo RPC takes display order)
    return {"type": "Hash160", "value": display}


def invoke(url, contract, method, args, signer=None):
    signers = [{"account": signer, "scopes": "CalledByEntry"}] if signer else []
    return rpc(url, "invokefunction", [contract, method, args, signers])


def script_of(url, contract, method, args):
    return base64.b64decode(rpc(url, "invokefunction", [contract, method, args])["script"])


def transfers(res, contract):
    return [n for n in res.get("notifications", []) if n["contract"] == contract and n["eventname"] == "Transfer"]


def val(item):
    t, v = item["type"], item.get("value")
    if t == "Integer": return int(v)
    if t == "Boolean": return v
    if t == "ByteString": return "0x" + base64.b64decode(v)[::-1].hex() if v else None
    if t == "Any": return None
    return v


def main(argv):
    if len(argv) < 4:
        print(__doc__); return 2
    url, c, holder = argv[1], argv[2].lower(), argv[3]
    recv = argv[argv.index("--receiver-contract") + 1] if "--receiver-contract" in argv else STDLIB
    h = address_to_hash(holder)
    results = []

    def rec(level, name, ok, detail):
        results.append((level, name, ok)); print(f"{'PASS' if ok else level:5} {name}: {detail}")

    bal = int(invoke(url, c, "balanceOf", [h160(h)])["stack"][0]["value"])
    print(f"holder {holder} balance {bal}")
    if bal < 1:
        print("holder has no balance; pick another"); return 2
    t = lambda amt, to=OTHER, signer=h: invoke(url, c, "transfer", [h160(h), h160(to), {"type": "Integer", "value": str(amt)}, {"type": "Any"}], signer)

    r = t(1, signer=None)
    rec("FAIL", "transfer.nowitness", r["state"] == "HALT" and r["stack"][0].get("value") is False and not transfers(r, c),
        f"{r['state']} {r['stack'][:1] if r['state']=='HALT' else r.get('exception')}")
    r = t(bal + 1)
    rec("FAIL", "transfer.insufficient", r["state"] == "HALT" and r["stack"][0].get("value") is False and not transfers(r, c),
        f"{r['state']} {r['stack'][:1] if r['state']=='HALT' else r.get('exception')}")
    r = t(0)
    ev = transfers(r, c)
    rec("FAIL", "transfer.zero", r["state"] == "HALT" and r["stack"][0].get("value") is True and len(ev) == 1
        and [val(x) for x in ev[0]["state"]["value"]] == [h, OTHER, 0], f"{r['state']} events={len(ev)}")
    r = t(1, to=h)
    ev = transfers(r, c)
    rec("FAIL", "transfer.self", r["state"] == "HALT" and r["stack"][0].get("value") is True and len(ev) == 1
        and [val(x) for x in ev[0]["state"]["value"]] == [h, h, 1], f"{r['state']} events={len(ev)}")

    # 5: one script: balances + supply before, transfer, balances + supply after
    parts = [script_of(url, c, "balanceOf", [h160(h)]), script_of(url, c, "balanceOf", [h160(OTHER)]),
             script_of(url, c, "totalSupply", []),
             script_of(url, c, "transfer", [h160(h), h160(OTHER), {"type": "Integer", "value": "1"}, {"type": "Any"}]),
             script_of(url, c, "balanceOf", [h160(h)]), script_of(url, c, "balanceOf", [h160(OTHER)]),
             script_of(url, c, "totalSupply", [])]
    r = rpc(url, "invokescript", [base64.b64encode(b"".join(parts)).decode(), [{"account": h, "scopes": "CalledByEntry"}]])
    s = [val(x) for x in r.get("stack", [])]
    ev = transfers(r, c)
    ok = (r["state"] == "HALT" and len(s) == 7 and s[3] is True and s[4] == s[0] - 1 and s[5] == s[1] + 1 and s[6] == s[2]
          and len(ev) == 1 and [val(x) for x in ev[0]["state"]["value"]] == [h, OTHER, 1])
    rec("FAIL", "transfer.ok+balances+supply", ok, f"{r['state']} stack={s} events={len(ev)}")

    r = t(-1)
    rec("FAIL", "transfer.negative", r["state"] == "FAULT", f"{r['state']} {r.get('exception')}")
    r = t(1, to=recv)
    rec("FAIL", "transfer.callback", r["state"] == "FAULT", f"to {recv}: {r['state']} {r.get('exception')}")
    r = invoke(url, c, "balanceOf", [{"type": "ByteArray", "value": base64.b64encode(b"\x01" * 19).decode()}])
    rec("WARN", "balanceof.short", r["state"] == "FAULT", f"{r['state']} {r.get('exception') or r['stack'][:1]}")

    fails = [n for lvl, n, ok in results if not ok and lvl == "FAIL"]
    print(f"{len(results)} checks, {len(fails)} MUST failure(s), "
          f"{sum(1 for lvl, n, ok in results if not ok and lvl == 'WARN')} warning(s)")
    return 1 if fails else 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Fail as e:
        print("node error:", e); sys.exit(3)
