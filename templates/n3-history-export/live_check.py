#!/usr/bin/env python3
"""Read-only live check: an account's whole history, added up, must equal its balances on chain.

  python3 live_check.py [address] [mainnet|testnet] [first day]

Default: NeoGo's published test account on TestNet. Also checks that a node which cuts its answer at
1,000 rows still gives every row when the range is split (a committee member's GAS rewards, 3 days, MainNet).
"""
import collections
import datetime as dt
import sys
import time

import export as x

address = sys.argv[1] if len(sys.argv) > 1 else "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn"
network = sys.argv[2] if len(sys.argv) > 2 else "testnet"
first = sys.argv[3] if len(sys.argv) > 3 else "2021-07-01"
ok = True


def check(good, text):
    global ok
    ok &= bool(good)
    print("ok  " if good else "FAIL", text)


nodes, me = x.NODES[network], x.to_bytes(address)
arg = [{"type": "Hash160", "value": "0x" + me[::-1].hex()}]
start, end = x.day_range(first, dt.date.today().isoformat(), dt.timezone.utc)
rows, notes, _ = x.collect(address, start, end, nodes, x.MAGIC[network])
notes = [n for n in notes if "isn't over" not in n]          # today never is
check(not notes, f"{len(rows)} rows, complete {notes or ''}")
fake = [r["tx"] for r in rows if r["signed"] == "no"]
check(not fake, f"every outgoing row was signed by the account {fake or ''}")
total = collections.Counter()
for r in rows:
    total[r["token"], r["symbol"]] += r["amount"] * ((r["dst"] == me) - (r["src"] == me))
for (token, symbol), n in total.items():
    held = int(x.any_node(nodes, "invokefunction", [token, "balanceOf", arg])["stack"][0]["value"])
    check(held == n, f"{symbol}: rows add up to {n}, balanceOf says {held}")

main = x.NODES["mainnet"]
tip = x.any_node(main, "getblockcount") - 5
block = x.any_node(main, "getblock", [tip, True])
log = x.any_node(main, "getapplicationlog", [block["hash"]])
member = x.to_address(x.transfers(log, {"PostPersist"})[0][4])
end, counts, cut = block["time"] + 1, {}, 0
for url in main:
    try:
        one = x.rpc(url, "getnep17transfers", [member, end - 3 * 86400_000, end])
        cut += len(one["sent"] + one["received"]) == x.CAP
        counts[url] = len(x.history(url, member, end - 3 * 86400_000, end)[0])
    except (x.NodeDown, x.RpcError) as e:
        print("note", e)
    time.sleep(1)
check(len(counts) > 1 and len(set(counts.values())) == 1 and min(counts.values()) > x.CAP,
      f"split reads agree on every node: {sorted(set(counts.values()))} rows ({cut} nodes cut a single call at {x.CAP})")
sys.exit(0 if ok else 1)
