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

Guards a real client needs (G203): the scan stops with an error if a truncated page's `next` doesn't move past the
start it was given, and it records `getblockcount` before and after: each page is read at whatever height the node
is at, so if the height moved the scan is repeated (up to 3 times) and the result is marked "not at one block".
Finally it reads the same prefix with `findstates` at the node's validated state root (one fixed height; start key
exclusive, at most 100 entries a page) and, when `findstorage` saw no block change, checks both agree.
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
        if not r.get("next") or r["next"] == start:   # a node that never advances would loop forever (G203)
            raise RuntimeError(f"{url}: truncated page whose next doesn't advance ({r.get('next')!r})")
        start = r["next"]


def scan_one_height(url, contract, prefix, tries=3):
    """findstorage pages come from different heights; repeat until the block count didn't move during a scan."""
    for _ in range(tries):
        before = rpc(url, "getblockcount", [])["result"]
        entries, pages, last = scan(url, contract, prefix)
        after = rpc(url, "getblockcount", [])["result"]
        if before == after:
            return entries, pages, last, before - 1
    return entries, pages, last, None


def scan_states(url, contract, prefix):
    """findstates at the validated state root: every page from one height. Start key is exclusive."""
    height = rpc(url, "getstateheight", [])["result"]["validatedrootindex"]
    root = rpc(url, "getstateroot", [height])["result"]["roothash"]
    p64, start, entries, pages = base64.b64encode(prefix).decode(), "", [], 0
    while True:
        res = rpc(url, "findstates", [root, contract, p64, start, 100])
        if "error" in res:
            raise RuntimeError(f"{url} findstates: {res['error']}")
        r = res["result"]
        pages += 1
        entries += [(base64.b64decode(e["key"]), base64.b64decode(e["value"])) for e in r["results"]]
        if not r.get("truncated"):
            return entries, pages, height, root
        nxt = r["results"][-1]["key"]
        if nxt == start:
            raise RuntimeError(f"{url} findstates: start doesn't advance")
        start = nxt


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 2
    contract = sys.argv[1] if sys.argv[1].startswith("0x") else int(sys.argv[1])
    prefix = bytes.fromhex(sys.argv[2])
    ok, seen, roots = True, {}, {}

    def check(cond, msg):
        nonlocal ok
        print(f"  {'ok ' if cond else 'BAD'} {msg}")
        ok &= bool(cond)

    for url in sys.argv[3:]:
        agent = rpc(url, "getversion", [])["result"]["useragent"]
        print(f"{url} {agent}")
        entries, pages, last, height = scan_one_height(url, contract, prefix)
        print(f"  {'ok ' if height is not None else 'note'} findstorage scan " + (f"at one block ({height})" if height is not None
              else "NOT at one block: the height moved during each of 3 scans, entries may mix heights"))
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
        try:
            st, st_pages, st_height, roots[url] = (*(r := scan_states(url, contract, prefix))[:3], (r[2], r[3]))
            print(f"  note validated root is {rpc(url, 'getblockcount', [])['result'] - 1 - st_height} block(s) behind this node's head after the read")
            check(True, f"findstates at validated root {st_height}: {len(st)} entries in {st_pages} page(s)")
            if height is not None and st_height == height:
                check(st == entries, "findstates and findstorage agree at the same height")
            else:
                print(f"  note findstates height {st_height} vs findstorage {height}: not compared")
        except RuntimeError as e:
            print(f"  note {e} (needs StateService on C#; NeoGo with state roots)")
        seen[url] = entries
    for src, (h, root) in roots.items():   # one node's root is only its word: ask the others for the same index
        for url in seen:
            if url != src:
                got = rpc(url, "getstateroot", [h]).get("result") or {}
                check(got.get("roothash") == root, f"{url} has the same state root at {h} as {src}")
    first = next(iter(seen.values()))
    check(all(v == first for v in seen.values()), f"all {len(seen)} nodes returned the same entries")
    print("PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
