#!/usr/bin/env python3
"""Export an N3 account's NEP-17 transfers, network fees and GAS rewards for a date range to CSV.

Read-only: no wallet, no key, nothing is sent. Python standard library only.

  python3 export.py N... --from 2026-07-01 --to 2026-12-31 -o history.csv
  python3 export.py N... --from 2026-07-01 --to 2026-12-31 --tz Australia/Sydney --network testnet

How it works (each step answers a trap in knowledge/gotchas/n3-nodes-rpc.md, G111):
  1. getnep17transfers on several nodes is used only to FIND transactions and blocks. Its answers
     differ by node and are cut at 1,000 rows without a word, so full answers are split in time.
  2. The rows come from getapplicationlog: exact amounts, both sides, one row per event.
  3. Fees come from the block's own log (GAS burned per transaction), matched to the transaction.

Exit codes: 0 complete, 1 failed (no file written), 3 written but not proven complete (see stderr).
"""
import argparse
import base64
import csv
import datetime as dt
import hashlib
import http.client
import itertools
import json
import os
import re
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal, localcontext
from zoneinfo import ZoneInfo

GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf"
NEO = "0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5"
NATIVE = {GAS: ("GAS", 8), NEO: ("NEO", 0)}
MAGIC = {"mainnet": 860833102, "testnet": 894710606}
# Two operators and both node programs per network: each one's history has different gaps (G111, G199).
# The first ones serve the bulk reads (blocks, logs); NSPCC refuses bursts of connections (G181).
NODES = {
    "mainnet": ["https://n3seed1.ngd.network:10332", "http://seed1.neo.org:10332",
                "https://mainnet1.neo.coz.io:443", "https://rpc10.n3.nspcc.ru:10331"],
    "testnet": ["https://n3seed1.ngd.network:20332", "http://seed1t5.neo.org:20332",
                "https://rpc.t5.n3.nspcc.ru:20331"],
}
CAP = 1000        # rows after which both node programs stop, without saying so
MAX_LAG = 20      # blocks a node's confirmed state may be behind the best node's (G207)
COLUMNS = ["time_utc", "time_local", "type", "direction", "token", "amount", "from", "to",
           "tx", "block", "event", "token_contract", "amount_raw", "signed"]
_ids = itertools.count(1)
_local = threading.local()


class RpcError(Exception):
    """The node answered with a JSON-RPC error."""


class NodeDown(Exception):
    """No usable answer from the node."""


def _connection(url, timeout):
    """One open connection per thread and node. A new one per call is slow, and nodes may refuse a burst."""
    pool = _local.__dict__.setdefault("pool", {})
    if url not in pool:
        u = urllib.parse.urlsplit(url)
        kind = http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection
        pool[url] = kind(u.hostname, u.port, timeout=timeout)
    return pool[url]


def rpc(url, method, params=(), timeout=30, tries=3):
    body = json.dumps({"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": list(params)})
    last = None
    for attempt in range(tries):
        con = _connection(url, timeout)
        try:
            con.request("POST", urllib.parse.urlsplit(url).path or "/", body,
                        {"Content-Type": "application/json", "User-Agent": "n3-history-export/1"})
            answer = json.loads(con.getresponse().read())
        except (OSError, http.client.HTTPException, ValueError) as e:
            con.close()                # reconnects on the next request
            last = e
            time.sleep(attempt)        # 0, 1, 2 s
            continue
        if not isinstance(answer, dict) or (answer.get("error") is None and answer.get("result") is None):
            last = ValueError("neither a result nor an error")
            continue
        if answer.get("error"):
            raise RpcError(f"{method}: {answer['error']}")
        return answer["result"]
    raise NodeDown(f"{url} {method}: {last!r}")


def any_node(urls, method, params=()):
    """First node that answers. An error answer moves on too: one node may lack a log another has."""
    errors = []
    for url in urls:
        try:
            return rpc(url, method, params)
        except (RpcError, NodeDown) as e:
            errors.append(str(e))
    raise NodeDown("; ".join(errors))


def is_contract(urls, account):
    for url in urls:
        try:
            return bool(rpc(url, "getcontractstate", [account]))
        except RpcError:
            return False               # the node answered: no such contract
        except NodeDown:
            continue
    raise NodeDown("no node could say whether the address is a contract")


# --- addresses -------------------------------------------------------------------------------
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def _check(payload):
    return hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4]


def to_bytes(address):
    """N3 address -> 20 bytes as they appear in event data."""
    n = 0
    for c in address:
        if c not in B58:
            raise ValueError(f"not an N3 address: {address}")
        n = n * 58 + B58.index(c)
    raw = n.to_bytes(25, "big") if n < 1 << 200 else b""
    if len(raw) != 25 or raw[0] != 0x35 or _check(raw[:21]) != raw[21:]:
        raise ValueError(f"not an N3 address (checksum or version): {address}")
    return raw[1:21]


def to_address(script_hash):
    raw = b"\x35" + script_hash
    n, out = int.from_bytes(raw + _check(raw), "big"), ""
    while n:
        n, r = divmod(n, 58)
        out = B58[r] + out
    return out


# --- dates -----------------------------------------------------------------------------------
def day_range(first, last, tz):
    """[start, end) in ms for whole days, both included, in the given zone (DST-safe)."""
    a, b = dt.date.fromisoformat(first), dt.date.fromisoformat(last)
    if b < a:
        raise ValueError("--to is before --from")
    ms = lambda d: int(dt.datetime(d.year, d.month, d.day, tzinfo=tz).timestamp() * 1000)
    return max(ms(a), 1), ms(b + dt.timedelta(days=1))     # never 0: C# nodes read 0 as "7 days ago"


def iso(ms, tz):
    return dt.datetime.fromtimestamp(ms / 1000, tz).isoformat(timespec="seconds")


# --- step 1: find transactions and blocks ----------------------------------------------------
def history(url, address, start, end, call=None):
    """(rows stamped in [start, end) that this node has, blocks to read in full). Splits answers that hit the
    cap. One block can hold more rows than the cap (anyone can send an account a flood of tiny transfers):
    that can't be split, so its number is returned and every transaction in it is read instead."""
    todo, rows, crowded = [(start, end)], [], set()
    while todo:
        a, b = todo.pop()
        # Ask up to b and drop rows stamped b: neo-node 3.11.3 and older leave out rows at endTime.
        res = (call or rpc)(url, "getnep17transfers", [address, a, b])
        got = res["sent"] + res["received"]
        if len(got) >= CAP:            # C# caps each list, NeoGo both together
            if b - a > 1:
                mid = (a + b) // 2
                todo += [(a, mid), (mid, b)]
                continue
            crowded |= {r["blockindex"] for r in got if r["timestamp"] == a}
        rows += [r for r in got if a <= r["timestamp"] < b]
    return rows, crowded


def pick_nodes(urls, magic):
    """Nodes on the right network whose state the state validators confirm (G207)."""
    seen = {}
    for url in urls:
        try:
            net = rpc(url, "getversion")["protocol"]["network"]
            if net != magic:
                print(f"skipped {url}: network {net}, expected {magic}", file=sys.stderr)
                continue
            seen[url] = rpc(url, "getstateheight")["validatedrootindex"]
        except (RpcError, NodeDown, KeyError, TypeError) as e:
            print(f"skipped {url}: {e}", file=sys.stderr)
    best = max(seen.values(), default=0)
    good = {u: h for u, h in seen.items() if best - h <= MAX_LAG}
    for u in seen.keys() - good.keys():
        print(f"skipped {u}: confirmed state {best - seen[u]} blocks behind the others", file=sys.stderr)
    return good


# --- step 2 and 3: rows from application logs ------------------------------------------------
def _hash(item):
    if item["type"] == "Any":
        return None
    raw = base64.b64decode(item["value"])
    if len(raw) != 20:
        raise ValueError("not a hash")
    return raw


def _amount(item):
    if item["type"] == "Integer":
        return int(item["value"])
    return int.from_bytes(base64.b64decode(item["value"]), "little", signed=True)


def transfers(log, triggers):
    """(trigger, event number, contract, from, to, amount) of each NEP-17 shaped Transfer that HALTed."""
    out = []
    for ex in log["executions"]:
        if ex["trigger"] not in triggers or ex["vmstate"] != "HALT":
            continue
        for i, n in enumerate(ex["notifications"]):
            state = n["state"].get("value")
            if n["eventname"] != "Transfer" or not isinstance(state, list) or len(state) != 3:
                continue               # four values is an NFT (NEP-11)
            try:
                out.append((ex["trigger"], i, n["contract"], _hash(state[0]), _hash(state[1]), _amount(state[2])))
            except (KeyError, ValueError, TypeError):
                continue               # an event some contract just happened to call Transfer
    return out


def tx_rows(log, me):
    rows = []
    for _, i, token, src, dst, amount in transfers(log, {"Application"}):
        if me not in (src, dst):
            continue
        if src is None:
            kind = "gas-claim" if token == GAS else "mint"
        else:
            kind = "burn" if dst is None else "transfer"
        rows.append(dict(type=kind, token=token, src=src, dst=dst, amount=amount, event=i, tx=log["txid"]))
    return rows


def block_rows(log, block, me):
    """Fees this account paid (one burn per transaction, in block order) and GAS it was rewarded."""
    mine = [t["hash"] for t in block["tx"] if t["sender"] == to_address(me)]
    rows, fees = [], 0
    for trigger, i, token, src, dst, amount in transfers(log, {"OnPersist", "PostPersist"}):
        if token != GAS or me not in (src, dst):
            continue
        if src == me and dst is None and trigger == "OnPersist":
            tx = mine[fees] if fees < len(mine) else ""
            fees += 1
            rows.append(dict(type="fee", token=token, src=src, dst=dst, amount=amount, event=i, tx=tx))
        else:
            rows.append(dict(type="reward", token=token, src=src, dst=dst, amount=amount, event=i, tx=""))
    if fees != len(mine):
        raise ValueError(f"block {block['index']}: {fees} fee burns for {len(mine)} transactions")
    return rows


# --- tokens ----------------------------------------------------------------------------------
def safe_text(text):
    """A token's symbol is written by whoever deployed it. Keep a spreadsheet from running it."""
    text = re.sub(r"[^\x20-\x7e]", "?", text)[:24]
    return "'" + text if text[:1] in ("=", "+", "-", "@") else text


def token_info(urls, token):
    if token in NATIVE:
        return NATIVE[token]
    try:
        res = [any_node(urls, "invokefunction", [token, m]) for m in ("symbol", "decimals")]
        if any(r["state"] != "HALT" for r in res):
            raise ValueError("FAULT")
        symbol = base64.b64decode(res[0]["stack"][0]["value"]).decode("utf-8", "replace")
        decimals = int(res[1]["stack"][0]["value"])
        if not 0 <= decimals <= 77:
            raise ValueError("decimals")
    except (NodeDown, KeyError, ValueError, IndexError, TypeError):
        return "unknown token", None
    if symbol.strip().upper() in ("GAS", "NEO"):
        symbol += " (not the native token)"
        return re.sub(r"[^\x20-\x7e]", "?", symbol)[:40].lstrip("=+-@"), decimals
    return safe_text(symbol), decimals


def scaled(amount, decimals):
    if decimals is None:
        return ""
    with localcontext() as ctx:
        ctx.prec = 100
        return f"{Decimal(amount).scaleb(-decimals):f}"


# --- main ------------------------------------------------------------------------------------
def collect(address, start, end, urls, magic):
    """Returns (rows, notes, end actually covered). Notes are reasons the file isn't proven complete."""
    me, notes = to_bytes(address), []
    good = pick_nodes(urls, magic)
    if not good:
        raise NodeDown("no usable node")
    tip = min(good.values())
    tip_time = any_node(list(good), "getblockheader", [tip, True])["time"]
    if end > tip_time + 1:
        end = tip_time + 1
        notes.append(f"the range isn't over: covers up to {iso(tip_time, dt.timezone.utc)}, the last confirmed block")
    if end <= start:
        raise ValueError("the range starts after the last confirmed block")

    txs, blocks, by_node, crowded = set(), {}, {}, set()
    for url in good:
        try:
            rows, many = history(url, address, start, end)
        except (RpcError, NodeDown) as e:
            print(f"no history from {url}: {e}", file=sys.stderr)
            continue
        by_node[url] = "NEO-GO" in rpc(url, "getversion")["useragent"].upper()
        crowded |= many
        for r in rows:
            blocks[r["blockindex"]] = r["timestamp"]
            txs.add((r["txhash"], r["blockindex"]))
    if not by_node:
        raise NodeDown("no node gave a history")
    operators = {re.sub(r"^https?://|:\d+.*$", "", u).split(".", 1)[-1] for u in by_node}
    if len(operators) < 2:
        notes.append("only one operator's history was available; nodes are known to leave transfers out")
    if all(by_node.values()):
        notes.append("no C# node answered: transfers made in a contract's deploy block may be missing")
    if not any(by_node.values()):
        notes.append("no NeoGo node answered: fees of older transactions that moved no token may be missing")

    urls = list(good)
    with ThreadPoolExecutor(8) as pool:
        full = dict(pool.map(lambda i: (i, any_node(urls, "getblock", [i, True])), sorted(blocks)))
        hashes = {b["hash"] for b in full.values()}
        out = []
        for index, rows in pool.map(lambda i: (i, block_rows(
                any_node(urls, "getapplicationlog", [full[i]["hash"]]), full[i], me)), sorted(blocks)):
            out += [dict(r, block=index, order=(0 if r["type"] == "fee" else 2)) for r in rows]
        # Look at every transaction the account sent in these blocks too, not only the listed ones.
        for index, block in full.items():
            txs |= {(t["hash"], index) for t in block["tx"] if t["sender"] == address or index in crowded}
        wanted = sorted((i, h) for h, i in txs if h not in hashes)
        for (index, _), rows in zip(wanted, pool.map(
                lambda w: tx_rows(any_node(urls, "getapplicationlog", [w[1]]), me), wanted)):
            out += [dict(r, block=index, order=1) for r in rows]
        tokens = sorted({r["token"] for r in out})
        info = dict(zip(tokens, pool.map(lambda t: token_info(urls, t), tokens)))
    account = "0x" + me[::-1].hex()
    signed = {t["hash"] for b in full.values() for t in b["tx"]
              if t["sender"] == address or any(s["account"] == account for s in t["signers"])}
    place = {t["hash"]: n for b in full.values() for n, t in enumerate(b["tx"])}
    out.sort(key=lambda r: (r["block"], r["order"], place.get(r["tx"], 0), r["event"]))
    contract = is_contract(urls, account)
    for r in out:
        r["time"], (r["symbol"], r["decimals"]) = full[r["block"]]["time"], info[r["token"]]
        r["direction"] = "self" if r["src"] == r["dst"] else "out" if r["src"] == me else "in"
        r["signed"] = ("yes" if r["tx"] in signed else "no") if r["src"] == me and not contract else ""
    if contract:                       # a contract pays from its own code, without being a signer
        print("NOTE: this address is a contract, so 'signed' is empty: its real payments need no signature. Judge each "
              "token other than NEO and GAS by its token_contract.", file=sys.stderr)
    odd = sum(r["signed"] == "no" and r["token"] not in NATIVE for r in out)
    if odd:
        print(f"WARNING: {odd} outgoing rows are in transactions this account did not sign (signed = no). A token "
              "contract can write such an event about anyone: don't book them, don't copy their addresses.", file=sys.stderr)
    return out, notes, end


def write_csv(path, rows, tz):
    show = lambda h: to_address(h) if h else ""
    tmp = path + ".part"
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(COLUMNS)
        for r in rows:
            w.writerow([iso(r["time"], dt.timezone.utc), iso(r["time"], tz), r["type"], r["direction"], r["symbol"],
                        scaled(r["amount"], r["decimals"]), show(r["src"]), show(r["dst"]), r["tx"], r["block"],
                        r["event"], r["token"], r["amount"], r["signed"]])
    os.replace(tmp, path)


def main():
    p = argparse.ArgumentParser(description="Export an N3 account's NEP-17 history to CSV (read-only).")
    p.add_argument("address")
    p.add_argument("--from", dest="first", required=True, metavar="YYYY-MM-DD")
    p.add_argument("--to", dest="last", required=True, metavar="YYYY-MM-DD", help="last day, included")
    p.add_argument("--tz", default="UTC", help="zone the days are in, e.g. Australia/Sydney (default UTC)")
    p.add_argument("--network", choices=MAGIC, default="mainnet")
    p.add_argument("--rpc", help="comma-separated nodes instead of the built-in list")
    p.add_argument("-o", "--out", default="history.csv")
    a = p.parse_args()
    try:
        tz = ZoneInfo(a.tz)
        start, end = day_range(a.first, a.last, tz)
        nodes = a.rpc.split(",") if a.rpc else NODES[a.network]
        rows, notes, _ = collect(a.address, start, end, nodes, MAGIC[a.network])
        write_csv(a.out, rows, tz)
    except (NodeDown, RpcError, ValueError, KeyError, OSError) as e:
        sys.exit(f"failed, nothing written: {e!r}")
    print(f"{len(rows)} rows -> {a.out}")
    for n in notes:
        print(f"NOT PROVEN COMPLETE: {n}", file=sys.stderr)
    sys.exit(3 if notes else 0)


if __name__ == "__main__":
    main()
