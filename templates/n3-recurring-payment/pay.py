#!/usr/bin/env python3
"""Recurring NEP-17 payments on Neo N3 from an unattended script, never paying a period twice.

  pay.py payments.json --init       first run: creates the state file (and after losing it: the chain is checked)
  pay.py payments.json              run this from cron, as often as you like; it pays what is due and not yet paid
  pay.py payments.json --dry-run    checks everything and prices each payment that is due; signs and sends nothing
  pay.py payments.json --retry ID   after a payment FAULTed and you fixed the reason: allow one more try
  pay.py payments.json --skip ID DATE   a failed or missed period: you have dealt with it, stop reporting it

Exit codes: 0 everything due is paid, earlier periods included. 1 a person must look (nothing more is sent for that payment until then).
2 wrong usage or config. 3 outcome unknown or too few nodes: run it again later, that never pays twice.

How a period is paid at most once:
  1. The state file records the transaction BEFORE it is signed, and the signed one before it is sent. After a crash or a
     lost answer the same transaction is sent again: same hash, so it can't be mined twice.
  2. Its lifetime is short (validBlocks). A new one is built only when enough nodes that are past the old one's last valid
     block say they don't know it (G216).
  3. Every transaction starts with a reference, "rp1:<id>:<period>", which stays readable on chain. Before a payment's
     first attempt the account's history and the nodes' mempools are searched for it, so a lost state file is safe too
     (--init waits about a minute for that: a transaction sent just before the loss is then either in a block or expired).
  4. A lock file stops two runs on one machine. Run it on one machine only.

The wallet is only used by neo-go (--wallet-config); this script never reads it. Python 3.9+, standard library only.
"""
import argparse, base64, calendar, datetime as dt, fcntl, hashlib, json, os, pathlib, re, secrets, struct, subprocess
import sys, time, urllib.parse, urllib.request
from http.client import HTTPException
from decimal import Decimal, InvalidOperation

UTC = dt.timezone.utc
PUBLIC = {860833102: "MainNet", 894710606: "TestNet"}
GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf"
CALLED_BY_ENTRY, DROP, ASSERT, PUSHDATA1 = 0x01, 0x45, 0x39, 0x0C
# A standard account nobody can sign for (secp256r1's generator point): prices the network fee without the wallet (G182).
PROBE_VERIFY = bytes.fromhex("0c21036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964156e7b327")
PROBE_ACCOUNT = bytes.fromhex("66de052617e55519358c3885e049e3d3e07efe7e")      # its script hash
LOST_BLOCKS = 20                      # after --init: wait at least this long; raise it if the lost setup had more validBlocks
MAX_ROWS, MAX_POOL = 1000, 200        # more than this can't be read completely: then the answer is "unknown"


NEW_ID = ("Put the old start and every back. For another schedule use a new id whose start is the first date that isn't paid yet, and "
          "remove the old id once its last payment is settled")


class NeedsPerson(Exception): pass    # exit 1
class BadConfig(Exception): pass      # exit 2
class Unknown(Exception): pass        # exit 3
class RpcError(Exception):            # the node's own answer, not a connection problem
    def __init__(self, err): super().__init__(str(err.get("message"))); self.code = err.get("code")


# ---------- nodes ----------
def http_rpc(url, method, params, timeout=15):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 {"Content-Type": "application/json", "User-Agent": "n3-recurring-payment/1.0"})   # G15
    try: d = json.load(urllib.request.urlopen(req, timeout=timeout))
    except HTTPException as e: raise OSError(f"broken answer: {type(e).__name__}")
    if d.get("error"): raise RpcError(d["error"])
    return d["result"]


def host(url): return urllib.parse.urlsplit(url).netloc.split("@")[-1]     # a node address can hold an API key: never print it


class Chain:
    """Reads from every configured node. Nodes that are down, on another network or behind don't count."""
    def __init__(self, cfg, rpc=http_rpc):
        self.cfg, self.rpc = cfg, rpc

    def up(self):
        """[(url, block count)] of usable nodes, and the time of the newest block. Raises Unknown if too few."""
        seen, notes = [], []
        for url in self.cfg["rpc"]:
            try:
                net = self.rpc(url, "getversion", [])["protocol"]["network"]
                if net != self.cfg["network"]: raise BadConfig(f"{host(url)} is on network {net}, not {self.cfg['network']}")
                seen.append((url, int(self.rpc(url, "getblockcount", []))))
            except (OSError, ValueError, KeyError, RpcError) as e: notes.append(f"{host(url)}: {e}")
        top = max((h for _, h in seen), default=0)
        good = [(u, h) for u, h in seen if h >= top - 5]
        if len(good) < self.cfg["minNodes"]:
            raise Unknown(f"only {len(good)} usable node(s), {self.cfg['minNodes']} needed. " + "; ".join(notes))
        for url, h in good:
            try: return good, self.rpc(url, "getblockheader", [h - 1, 1])["time"] / 1000
            except (OSError, ValueError, KeyError, RpcError): continue
        raise Unknown("no node gave its latest block")

    def each(self, nodes, fn):
        """fn(url) on each node; connection problems and errors are left out of the answers."""
        out = []
        for url, _ in nodes:
            try: out.append(fn(url))
            except (OSError, ValueError, KeyError, TypeError, RpcError): pass
        return out

    def first(self, nodes, fn):
        err = None
        for url, _ in nodes:
            try: return fn(url)
            except (OSError, ValueError) as e: err = e
        raise Unknown(f"no node answered: {err}")

    def tx_state(self, txid, vub):
        """("mined", execution) | ("gone", None) | ("open", None). Every answer needs minNodes nodes.
        Mined: they give the same result, each from a state the state validators have confirmed (public networks; G207,
        G209: a node with a wrong state can report FAULT for a payment that succeeded). FAULT only if none says HALT.
        Gone: they are past its last valid block and don't know it, and no node does."""
        need, dont_know, known, halts, faults = self.cfg["minNodes"], 0, False, [], []
        for url in self.cfg["rpc"]:
            try:
                count = int(self.rpc(url, "getblockcount", []))      # the height first, then the transaction
                try: log = self.rpc(url, "getapplicationlog", [txid])["executions"][0]
                except RpcError: log = None
                if log:
                    known = True
                    if self.cfg["network"] in PUBLIC:
                        block = int(self.rpc(url, "gettransactionheight", [txid]))
                        if int(self.rpc(url, "getstateheight", []).get("validatedrootindex") or 0) < block: continue
                    (halts if log["vmstate"] == "HALT" else faults).append(log)
                    continue
                try: self.rpc(url, "getrawtransaction", [txid, 1]); known = True   # in a mempool, or its log isn't there yet
                except RpcError as e:
                    if e.code == -103 and count > vub: dont_know += 1
            except (OSError, ValueError, KeyError, TypeError, RpcError): continue
        if len(halts) >= need: return "mined", halts[0]
        if len(faults) >= need and not halts: return "mined", faults[0]
        return ("gone", None) if dont_know >= need and not known else ("open", None)

    def find_references(self, nodes, pid, since):
        """{period: transaction} of ours with a reference of this payment id, in a block or waiting. Raises Unknown if that
        can't be told."""
        me, found = self.cfg["from"], {}
        prefix = ref_script(f"rp1:{pid}:2000-01-01")[:-11]          # without the date and DROP; its length is fixed

        def look(url, hashes):
            for h in hashes:
                if any(t["hash"] == h for t in found.values()): continue
                try: tx = self.rpc(url, "getrawtransaction", [h, 1])
                except RpcError as e:
                    if e.code == -103: continue                      # left the mempool meanwhile; the block is read by others
                    raise
                code = base64.b64decode(tx["script"])
                if tx.get("sender") == me and code.startswith(prefix): found[code[len(prefix):len(prefix) + 10].decode()] = {**tx, "hash": h}

        def search(url):
            pool = self.rpc(url, "getrawmempool", [])
            if len(pool) > MAX_POOL: return "incomplete"
            look(url, pool)                                          # mempool first: a transaction moves from there to a block
            rows = self.rpc(url, "getnep17transfers", [me, int(since * 1000), int((time.time() + 3600) * 1000)])
            full = len(rows["sent"]) + len(rows.get("received", [])) >= MAX_ROWS     # NeoGo counts both lists together
            rows = rows["sent"]
            look(url, dict.fromkeys(r["txhash"] for r in rows if r.get("transferaddress")))   # without it: a fee row (G111)
            return "incomplete" if full else "complete"

        got = self.each(nodes, search)
        if got.count("complete") < self.cfg["minNodes"]:
            raise Unknown(f"only {got.count('complete')} node(s) gave a complete history; can't rule out an earlier payment")
        return found


# ---------- addresses, scripts, transactions ----------
def address_hash(addr):
    """Script hash, stored order (little-endian). Checks the checksum."""
    n = 0
    for c in str(addr):
        i = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".find(c)
        if i < 0: raise BadConfig(f"not an address: {addr}")
        n = n * 58 + i
    b = n.to_bytes(25, "big") if n < 1 << 200 else b""
    if len(b) != 25 or b[0] != 0x35 or hashlib.sha256(hashlib.sha256(b[:21]).digest()).digest()[:4] != b[21:]:
        raise BadConfig(f"not an N3 address (checksum): {addr}")
    return b[1:21]


def shown(le): return "0x" + le[::-1].hex()
def varint(n): return bytes([n]) if n < 0xFD else b"\xfd" + struct.pack("<H", n)
def ref_script(ref): return bytes([PUSHDATA1, len(ref)]) + ref.encode() + bytes([DROP])


def unsigned(script, account, sysfee, netfee, vub, nonce):
    return (bytes([0]) + struct.pack("<IqqI", nonce, sysfee, netfee, vub) + varint(1) + account
            + bytes([CALLED_BY_ENTRY]) + varint(0) + varint(len(script)) + script)


def build(chain, nodes, p, ref):
    """Builds and prices one payment. Returns (neo-go context, attempt record)."""
    cfg = chain.cfg
    me, to = shown(address_hash(cfg["from"])), shown(address_hash(p["to"]))

    def on(url):
        call = lambda m, a=(): chain.rpc(url, "invokefunction", [p["token"], m, list(a)])
        dec = call("decimals")
        if dec["state"] != "HALT": raise NeedsPerson(f"{p['token']} has no decimals(): is it a NEP-17 token on this network?")
        raw = p["amount"].scaleb(int(dec["stack"][0]["value"]))
        if raw != raw.to_integral_value() or raw <= 0: raise BadConfig(f"amount {p['amount']} has more decimals than the token")
        t = call("transfer", [{"type": "Hash160", "value": me}, {"type": "Hash160", "value": to},
                              {"type": "Integer", "value": str(int(raw))}, {"type": "Any"}])
        script = ref_script(ref) + base64.b64decode(t["script"]) + bytes([ASSERT])     # false → FAULT (G30)
        run = chain.rpc(url, "invokescript", [base64.b64encode(script).decode(), [{"account": me, "scopes": "CalledByEntry"}]])
        if run["state"] != "HALT":
            raise NeedsPerson(f"the test run fails ({run.get('exception')}): not enough of the token, or the recipient refuses it. Nothing was sent")
        probe = unsigned(script, PROBE_ACCOUNT, 0, 0, 0, 1) + varint(1) + varint(0) + varint(len(PROBE_VERIFY)) + PROBE_VERIFY
        net = int(chain.rpc(url, "calculatenetworkfee", [base64.b64encode(probe).decode()])["networkfee"])
        return int(raw), script, int(run["gasconsumed"]), net + int(cfg["extraNetworkFee"].scaleb(8))

    try: raw, script, sysfee, netfee = chain.first(nodes, on)
    except RpcError as e: raise Unknown(f"node error while building: {e}")
    if sysfee + netfee > cfg["maxFee"].scaleb(8):
        raise NeedsPerson(f"fee {(sysfee + netfee) / 1e8:.8f} GAS is above maxFee {cfg['maxFee']}. Nothing was sent")
    vub = max(h for _, h in nodes) + cfg["validBlocks"]
    data = unsigned(script, address_hash(cfg["from"]), sysfee, netfee, vub, secrets.randbits(32))
    txid = "0x" + hashlib.sha256(data).digest()[::-1].hex()
    ctx = {"type": "Neo.Network.P2P.Payloads.Transaction", "network": cfg["network"], "hash": txid,
           "data": base64.b64encode(data).decode(), "items": {}}
    return ctx, {"txid": txid, "validUntilBlock": vub, "raw": str(raw), "token": p["token"], "to": p["to"],
                 "fee": f"{(sysfee + netfee) / 1e8:.8f}", "state": "open"}


def paid_event(execution, token, me, to, raw):
    for n in execution.get("notifications", []):
        v = n["state"].get("value") or []
        if n["contract"] == token and n["eventname"] == "Transfer" and len(v) == 3:
            acct = lambda x: base64.b64decode(x.get("value") or "")
            if acct(v[0]) == me and acct(v[1]) == to and str(v[2].get("value")) == raw: return True
    return False


# ---------- periods ----------
def due(p, today):
    """(current period's date, dates before it) for a payment; (None, []) before its start."""
    start, dates, k = p["start"], [], 0
    while True:
        if p["every"] == "month":
            y, m = divmod(start.year * 12 + start.month - 1 + k, 12)
            d = dt.date(y, m + 1, min(start.day, calendar.monthrange(y, m + 1)[1]))      # the 31st → the month's last day
        else: d = start + dt.timedelta(days=k * {"week": 7, "day": 1}[p["every"]])
        if d > today: break
        dates.append(d); k += 1
    return (dates[-1], dates[:-1]) if dates else (None, [])


# ---------- config and state ----------
def load_config(path):
    path = pathlib.Path(path).resolve()
    try: c = json.loads(path.read_text())
    except (OSError, ValueError) as e: raise BadConfig(f"{path}: {e}")
    known = {"network", "rpc", "from", "walletConfig", "payments", "validBlocks", "minNodes", "maxFee", "extraNetworkFee",
             "waitSeconds", "state", "neoGo"}
    if set(c) - known: raise BadConfig(f"unknown setting: {', '.join(sorted(set(c) - known))}")
    try:
        cfg = {"network": int(c["network"]), "rpc": list(dict.fromkeys(c["rpc"])), "from": c["from"],
               "walletConfig": str(pathlib.Path(c["walletConfig"]).expanduser()), "validBlocks": int(c.get("validBlocks", 20)),
               "minNodes": int(c.get("minNodes", 2)), "maxFee": Decimal(c.get("maxFee", "0.05")),
               "extraNetworkFee": Decimal(c.get("extraNetworkFee", "0")), "waitSeconds": int(c.get("waitSeconds", 120)),
               "neoGo": c.get("neoGo", "neo-go"), "state": path.parent / c.get("state", path.stem + ".state.json"), "payments": []}
        for p in c["payments"]:
            if set(p) - {"id", "to", "token", "amount", "every", "start"}: raise BadConfig(f"unknown setting in payment {p.get('id')}")
            if not isinstance(p["amount"], str): raise BadConfig('write amounts as text, e.g. "amount": "2.5"')
            cfg["payments"].append({"id": p["id"], "to": p["to"], "token": p.get("token", GAS).lower(), "amount": Decimal(p["amount"]),
                                    "every": p["every"], "start": dt.date.fromisoformat(p["start"])})
    except (KeyError, TypeError, ValueError, InvalidOperation) as e: raise BadConfig(f"{path}: {type(e).__name__} {e}")
    address_hash(cfg["from"])
    if not os.path.isfile(cfg["walletConfig"]): raise BadConfig(f"walletConfig {cfg['walletConfig']} not found")
    if cfg["network"] in PUBLIC and cfg["minNodes"] < 2: raise BadConfig("minNodes below 2 is for private chains only")
    if not 10 <= cfg["validBlocks"] <= 200: raise BadConfig("validBlocks: 10 to 200")
    ids = [p["id"] for p in cfg["payments"]]
    if len(set(ids)) != len(ids): raise BadConfig("two payments have the same id")
    for p in cfg["payments"]:
        address_hash(p["to"])
        if not re.fullmatch(r"[a-z0-9-]{1,32}", p["id"]): raise BadConfig(f"id {p['id']!r}: 1-32 of a-z 0-9 -")
        if not re.fullmatch(r"0x[0-9a-f]{40}", p["token"]): raise BadConfig(f"{p['id']}: token must be a contract hash, 0x…")
        if p["every"] not in ("month", "week", "day"): raise BadConfig(f"{p['id']}: every must be month, week or day")
        if not p["amount"].is_finite() or p["amount"] <= 0: raise BadConfig(f"{p['id']}: amount must be above 0")
    return cfg


def save(path, obj):
    """Replaces the file in one step and waits until it is on disk: a crash leaves the old or the new one, never half."""
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w") as f: json.dump(obj, f, indent=1); f.flush(); os.fsync(f.fileno())
    os.replace(tmp, path)
    d = os.open(path.parent, os.O_RDONLY)
    try: os.fsync(d)
    finally: os.close(d)


# ---------- the run ----------
class Runner:
    def __init__(self, cfg, chain, state, out=print):
        self.cfg, self.chain, self.state, self.out = cfg, chain, state, out
        self.files = cfg["state"].with_suffix(".tx")                  # signed transactions, one file each

    def keep(self): save(self.cfg["state"], self.state)

    def neo_go(self, *args):
        r = subprocess.run([self.cfg["neoGo"], *args], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
        return r.returncode, (r.stderr.strip() or r.stdout.strip()).splitlines()[-1:] or [""]

    def send(self, att):
        """Signs (if there is no signed file yet) and sends. Every problem after that means "unknown", never "failed"."""
        ctx, signed = self.files / f"{att['txid']}.json", self.files / f"{att['txid']}.signed.json"
        if not signed.exists():
            tmp = signed.with_suffix(".tmp")
            rc, msg = self.neo_go("wallet", "sign", "--wallet-config", self.cfg["walletConfig"], "-a", self.cfg["from"], "--in", str(ctx), "--out", str(tmp))
            if rc or not tmp.exists(): raise NeedsPerson(f"neo-go didn't sign: {msg[0]}. Nothing was sent")
            save(signed, json.loads(tmp.read_text())); tmp.unlink()
        for url in self.cfg["rpc"]:
            try: rc, msg = self.neo_go("util", "sendtx", "-r", url, str(signed))
            except subprocess.TimeoutExpired: rc, msg = 1, ["timed out"]
            if rc == 0: return
            self.out(f"    {host(url)}: {msg[0].replace(url, host(url))[:160]}")                  # also "already exists" when it was sent before

    def wait_for_block(self, block):
        """The usable nodes, once every one of them has this block."""
        end = time.time() + self.cfg["waitSeconds"]
        self.out(f"    first run with a new state file: waiting for block {block}, so that nothing sent earlier can still be mined")
        while True:
            nodes, _ = self.chain.up()
            if min(h for _, h in nodes) > block: return nodes
            if time.time() >= end: raise Unknown(f"block {block} isn't there yet")
            time.sleep(min(3, self.cfg["waitSeconds"] / 10))

    def settle(self, rec, att):
        """Follows one attempt until it is mined, gone, or the waiting time is over."""
        end = time.time() + self.cfg["waitSeconds"]
        while True:
            st, log = self.chain.tx_state(att["txid"], att["validUntilBlock"])
            if st == "mined":
                ok = log["vmstate"] == "HALT" and (att["raw"] is None or paid_event(log, att["token"], address_hash(self.cfg["from"]), address_hash(att["to"]), att["raw"]))
                att["state"] = "paid" if ok else "failed"
                att["vmstate"] = log["vmstate"]; rec["state"] = att["state"]; rec["txid"] = att["txid"]; self.keep()
                return
            if st == "gone": att["state"] = "gone"; self.keep(); return
            if time.time() >= end: raise Unknown(f"tx {att['txid']} has no confirmed result yet (valid until block {att['validUntilBlock']})")
            time.sleep(min(3, self.cfg["waitSeconds"] / 10))

    def search(self, nodes, p, period, before):
        """An earlier run's transaction for this period. A payment for a date that isn't in the schedule means that
        "start" or "every" was changed: paying would then be a second payment for the same time."""
        since = dt.datetime.combine(period, dt.time(), UTC).timestamp() - 86400 * {"month": 32, "week": 8, "day": 2}[p["every"]]
        found = self.chain.find_references(nodes, p["id"], since)
        other = sorted(set(found) - {str(d) for d in before} - {str(period)})
        if other: raise NeedsPerson(f"the chain has a payment for {other[-1]}, which isn't a date in this schedule (tx {found[other[-1]]['hash']}). {NEW_ID}")
        return found.get(str(period))

    def pay(self, p, period, before, dry):
        ref = f"rp1:{p['id']}:{period}"
        recs = self.state["payments"].setdefault(p["id"], {})
        rec = recs.get(str(period))
        name = f"{p['id']} {period}"
        if rec and rec["state"] == "paid": self.out(f"  {name}: paid, tx {rec['txid']}"); return
        if rec and rec["state"] == "skipped": self.out(f"  {name}: skipped by you"); return
        if rec and rec["state"] == "failed":
            raise NeedsPerson(f"tx {rec['txid']} FAULTed or has no matching Transfer event; only its fee was spent if it FAULTed. Look at it, then --retry {p['id']}, or --skip {p['id']} {period}")
        if rec and dry: self.out(f"  {name}: started, not settled yet; a normal run finishes it"); return
        if not rec: rec = {"state": "open", "attempts": []}
        for _ in range(4):
            att = next((a for a in rec["attempts"] if a["state"] == "open"), None)
            if not att:
                nodes, _ = self.chain.up()
                if not rec["attempts"]:                               # nothing recorded: was the state file lost?
                    hit = self.search(nodes, p, period, before)
                    if not hit and not dry and min(h for _, h in nodes) <= self.state["quietUntil"]:
                        # Just after --init. A transaction sent before the file was lost may be on a node we don't ask; once
                        # this block has passed it has either expired or is in a block, where the search finds it.
                        nodes = self.wait_for_block(self.state["quietUntil"])
                        hit = self.search(nodes, p, period, before)
                    if hit and dry: self.out(f"  {name}: started by an earlier run, tx {hit['hash']}"); return
                    if hit:                                           # its script ends with ASSERT: HALT means paid
                        self.out(f"  {name}: found on chain from an earlier run")
                        rec["attempts"].append({"txid": hit["hash"], "validUntilBlock": hit["validuntilblock"], "raw": None,
                                                "token": p["token"], "to": p["to"], "fee": "?", "state": "open"})
                        recs[str(period)] = rec; self.keep(); continue
                ctx, att = build(self.chain, nodes, p, ref)
                if dry: self.out(f"  {name}: would pay {p['amount']} of {p['token']} to {p['to']}, fee {att['fee']} GAS"); return
                self.files.mkdir(mode=0o700, exist_ok=True)
                save(self.files / f"{att['txid']}.json", ctx)
                rec["attempts"].append(att); recs[str(period)] = rec
                self.keep()                                           # on disk before anything is signed or sent
            self.out(f"  {name}: tx {att['txid']} to {att['to']}, valid until block {att['validUntilBlock']}")
            st, _ = self.chain.tx_state(att["txid"], att["validUntilBlock"])
            if st == "open" and att["raw"] is not None: self.send(att)
            self.settle(rec, att)
            if att["state"] == "paid": self.out(f"  {name}: PAID, tx {att['txid']}, fee {att['fee']} GAS"); return
            if att["state"] == "failed": return self.pay(p, period, before, dry)
            self.out(f"  {name}: tx {att['txid']} can't be mined any more; building a new one")
        raise Unknown("several transactions expired without being mined: blocks may be full (extraNetworkFee)")

    def run(self, dry=False):
        nodes, now = self.chain.up()
        if abs(now - time.time()) > 900:
            raise Unknown(f"the newest block is {abs(now - time.time()) / 60:.0f} min away from this computer's clock; which period is due isn't certain")
        today, worst = dt.datetime.fromtimestamp(now, UTC).date(), 0
        for p in self.cfg["payments"]:
            period, before = due(p, today)
            if not period: self.out(f"  {p['id']}: starts {p['start']}"); continue
            plan = {"start": str(p["start"]), "every": p["every"]}
            if self.state["schedules"].get(p["id"], plan) != plan:
                self.out(f"  {p['id']}: NEEDS YOU: start or every was changed. {NEW_ID}"); worst = max(worst, 1); continue
            if not dry and p["id"] not in self.state["schedules"]: self.state["schedules"][p["id"]] = plan; self.keep()
            seen = self.state["payments"].get(p["id"], {})
            # Earlier periods: an open attempt is followed to its end, a failed one stays a problem until somebody decides,
            # one without any run is reported and never paid by itself.
            for d in before:
                if seen.get(str(d), {}).get("state") in ("open", "failed"): worst = max(worst, self.one(p, d, [x for x in before if x < d], dry))
            missed = [str(d) for d in before if str(d) not in seen and str(d) >= self.state["since"]]
            if missed:
                worst = max(worst, 1)
                self.out(f"  {p['id']}: NEEDS YOU: NOT PAID for {', '.join(missed)} (no run in that period). Pay by hand if it's owed, then --skip {p['id']} {missed[0]}")
            worst = max(worst, self.one(p, period, before, dry))
        ids = {p["id"] for p in self.cfg["payments"]}
        for pid, recs in self.state["payments"].items():
            left = [d for d, x in recs.items() if x["state"] in ("open", "failed")]
            if pid not in ids and left: self.out(f"  {pid}: NEEDS YOU: removed from the config, but {', '.join(left)} isn't settled. Put it back until it is"); worst = max(worst, 1)
        return worst

    def one(self, p, period, before, dry):
        try: self.pay(p, period, before, dry); return 0
        except NeedsPerson as e: self.out(f"  {p['id']} {period}: NEEDS YOU: {e}"); return 1
        except BadConfig as e: self.out(f"  {p['id']} {period}: config: {e}. Nothing was sent"); return 2
        except Unknown as e: self.out(f"  {p['id']} {period}: UNKNOWN: {e}. Run again later; don't pay by hand"); return 3


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config"); ap.add_argument("--init", action="store_true"); ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--retry", metavar="ID"); ap.add_argument("--skip", nargs=2, metavar=("ID", "DATE"))
    a = ap.parse_args(argv)
    if a.dry_run + a.init + bool(a.retry) + bool(a.skip) > 1 and not (a.init and a.dry_run): ap.error("one option at a time")
    os.umask(0o077)
    try:
        cfg = load_config(a.config)
        lock = open(cfg["state"].with_suffix(".lock"), "w")
        try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError: print("another run is in progress"); return 3
        path = cfg["state"]
        if path.exists():
            if a.init: raise BadConfig(f"{path} exists already; run without --init")
            try: state = json.loads(path.read_text())
            except ValueError as e: raise BadConfig(f"{path} is damaged ({e}). Move it away and use --init: the chain is checked before anything is paid")
            if (state["network"], state["from"]) != (cfg["network"], cfg["from"]): raise BadConfig(f"{path} belongs to another account or network")
        elif a.init or a.dry_run:
            state = {"network": cfg["network"], "from": cfg["from"], "since": str(dt.datetime.now(UTC).date()), "schedules": {}, "payments": {}}
            if not a.dry_run:
                state["quietUntil"] = max(h for _, h in Chain(cfg).up()[0]) + max(cfg["validBlocks"], LOST_BLOCKS)
                save(path, state)
        else: raise BadConfig(f"no state file {path}. First run, or was it lost? Use --init: the chain is checked before anything is paid")
        if a.retry:
            bad = [r for r in state["payments"].get(a.retry, {}).values() if r["state"] == "failed"]
            if not bad: raise BadConfig(f"{a.retry} has no failed payment")
            att = bad[-1]["attempts"][-1]
            st, log = Chain(cfg).tx_state(att["txid"], att["validUntilBlock"])       # asked again: what the file says may be old
            if st != "mined" or log["vmstate"] != "FAULT": raise BadConfig(f"the nodes don't agree that tx {att['txid']} FAULTed, so the tokens may have moved: no retry")
            bad[-1]["state"] = "open"; save(path, state)
        if a.skip:
            pid, day = a.skip; recs = state["payments"].setdefault(pid, {}); rec = recs.get(day)
            p = next((p for p in cfg["payments"] if p["id"] == pid), None)
            if rec and rec["state"] != "failed": raise BadConfig(f"{pid} {day} is {rec['state']}: only a failed or missed period can be skipped")
            if not rec and (not p or day not in map(str, due(p, dt.datetime.now(UTC).date())[1])): raise BadConfig(f"{pid} has no earlier period {day}")
            recs[day] = {**(rec or {"attempts": []}), "state": "skipped"}; save(path, state)
        print(f"{dt.datetime.now(UTC):%Y-%m-%d %H:%M:%S} UTC, {PUBLIC.get(cfg['network'], 'private chain')}, from {cfg['from']}")
        return Runner(cfg, Chain(cfg), state, lambda s: print(s, flush=True)).run(a.dry_run)
    except BadConfig as e: print(f"config: {e}", file=sys.stderr); return 2
    except Unknown as e: print(f"UNKNOWN: {e}. Nothing was sent", file=sys.stderr); return 3


if __name__ == "__main__":
    sys.exit(main())
