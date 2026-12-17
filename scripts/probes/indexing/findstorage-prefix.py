#!/usr/bin/env python3
"""Read every storage entry of an N3 contract under one key prefix with RPC `findstorage`, page by page, on
several nodes, and check what a client may rely on (concepts/indexing.md §2, G91). Read-only, no wallet.

  python3 -I scripts/probes/indexing/findstorage-prefix.py <contract hash or id> <prefix hex> <rpc> [<rpc> ...]

For each node: pages through the prefix with `next` (first page: no start param), checks every key starts
with the prefix, keys come back in ascending byte order, no key repeats across pages, and `truncated` is
false on the last page. Also checks that an integer start (`0`) is refused (Neo ≥ 3.11 / NeoGo ≥ 0.124),
and finally that every node returned the same entries. Exit 0 when all checks pass.
Then (G203) it asks once more with the last page's `next` and prints what comes back: no entries on every node,
but `next` is "" on NeoGo and the start key again on C#, so a loop that stops on an empty `next` never ends on C#.
"""
import base64
import json
import sys
import urllib.request


def rpc(url, method, params):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 {"content-type": "application/json", "user-agent": "neo-findstorage-probe/1"})  # COZ refuses urllib's default agent (403)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def scan(url, contract, prefix):
    p64 = base64.b64encode(prefix).decode()
    entries, pages, start = [], 0, None
    while True:
        params = [contract, p64] + ([start] if start is not None else [])
        res = rpc(url, "findstorage", params)
        if "error" in res:
            raise RuntimeError(f"{url}: {res['error']}")
        r = res["result"]
        pages += 1
        entries += [(base64.b64decode(e["key"]), base64.b64decode(e["value"])) for e in r["results"]]
        if not r.get("truncated"):
            return entries, pages, r
        start = r["next"]


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 2
    contract = sys.argv[1] if sys.argv[1].startswith("0x") else int(sys.argv[1])
    prefix = bytes.fromhex(sys.argv[2])
    ok, seen = True, {}

    def check(cond, msg):
        nonlocal ok
        print(f"  {'ok ' if cond else 'BAD'} {msg}")
        ok &= bool(cond)

    for url in sys.argv[3:]:
        agent = rpc(url, "getversion", [])["result"]["useragent"]
        print(f"{url} {agent}")
        entries, pages, last = scan(url, contract, prefix)
        keys = [k for k, _ in entries]
        check(all(k.startswith(prefix) for k in keys), f"{len(keys)} entries in {pages} page(s), all keys start with {prefix.hex()}")
        check(keys == sorted(keys), "keys in ascending byte order")
        check(len(set(keys)) == len(keys), "no key repeated across pages")
        check(last.get("truncated") is False, "last page has truncated: false")
        check(last.get("next") != "" or not last.get("results"), f"last page's next is not empty ({last.get('next')!r}): stop on truncated, not on next")
        again = rpc(url, "findstorage", [contract, base64.b64encode(prefix).decode(), last.get("next") or base64.b64encode(prefix).decode()])["result"]
        check(not again["results"], f"asking again with that next: no entries, truncated {again['truncated']}, next {again['next']!r}"
              + (" (the same start key: a `while (next)` loop never ends here)" if again["next"] and again["next"] == (last.get("next") or base64.b64encode(prefix).decode()) else ""))
        bad = rpc(url, "findstorage", [contract, base64.b64encode(prefix).decode(), 0])
        check("error" in bad, f"integer start 0 refused ({(bad.get('error') or {}).get('message', 'accepted')[:60]})")
        seen[url] = entries
    first = next(iter(seen.values()))
    check(all(v == first for v in seen.values()), f"all {len(seen)} nodes returned the same entries")
    print("PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
