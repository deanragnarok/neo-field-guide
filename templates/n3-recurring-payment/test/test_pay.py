#!/usr/bin/env python3
"""Offline tests: made-up nodes, no wallet, nothing sent.   python3 test/test_pay.py"""
import base64, datetime as dt, json, os, pathlib, sys, tempfile, time, unittest
from decimal import Decimal

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import pay   # noqa: E402

ME, TO = "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn", "NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP"
TX = "0x" + "ab" * 32
UNKNOWN_TX = pay.RpcError({"code": -103, "message": "Unknown transaction"})
D = dt.date


def script(ref): return base64.b64encode(pay.ref_script(ref) + b"\x11").decode()


class Node:
    """One node: count = block count, txs = {hash: tx}, logs = {hash: execution}, pool, sent rows, down."""
    def __init__(self, count=100, txs=None, logs=None, pool=(), sent=(), received=(), down=False, net=1, errors=None, age=0, valid=0):
        self.__dict__.update(count=count, txs=txs or {}, logs=logs or {}, pool=list(pool), sent=list(sent), received=list(received), down=down, net=net, errors=errors or {}, age=age, valid=valid)

    def __call__(self, m, a):
        if self.down: raise ConnectionRefusedError("refused")
        if m in self.errors: raise self.errors[m]
        if m == "getversion": return {"protocol": {"network": self.net}}
        if m == "getblockcount": return self.count
        if m == "getblockheader": return {"time": (time.time() - self.age) * 1000}
        if m == "gettransactionheight": return 90
        if m == "getstateheight": return {"localrootindex": self.count - 1, "validatedrootindex": self.valid}
        if m == "getrawmempool": return self.pool
        if m == "getnep17transfers": return {"sent": self.sent, "received": self.received}
        if m == "getapplicationlog":
            if a[0] in self.logs: return {"executions": [self.logs[a[0]]]}
            raise pay.RpcError({"code": -105, "message": "Unknown script container"})
        if m == "getrawtransaction":
            if a[0] in self.txs: return self.txs[a[0]]
            raise UNKNOWN_TX
        raise AssertionError(m)


def chain(*nodes, minNodes=2, net=1):
    return pay.Chain({"rpc": [str(i) for i in range(len(nodes))], "network": net, "minNodes": minNodes, "from": ME},
                     rpc=lambda u, m, a: nodes[int(u)](m, a))


class Periods(unittest.TestCase):
    def d(self, every, start, today): return pay.due({"every": every, "start": start}, today)
    def test_month_end(self):
        cur, before = self.d("month", D(2027, 1, 31), D(2027, 3, 30))
        self.assertEqual((cur, before), (D(2027, 2, 28), [D(2027, 1, 31)]))
        self.assertEqual(self.d("month", D(2027, 1, 31), D(2027, 3, 31))[0], D(2027, 3, 31))      # back to the 31st
        self.assertEqual(self.d("month", D(2027, 12, 31), D(2028, 2, 29))[0], D(2028, 2, 29))
    def test_same_period_until_the_next_date(self):
        self.assertEqual({self.d("month", D(2027, 1, 15), D(2027, 2, k))[0] for k in range(1, 15)}, {D(2027, 1, 15)})
        self.assertEqual(self.d("week", D(2027, 1, 1), D(2027, 1, 14))[0], D(2027, 1, 8))
    def test_before_the_start(self): self.assertEqual(self.d("day", D(2027, 1, 2), D(2027, 1, 1)), (None, []))


class TxState(unittest.TestCase):
    def state(self, *n, **k): return chain(*n, **k).tx_state(TX, 100)[0]
    def test_gone_needs_two_nodes_past_the_last_valid_block(self):
        self.assertEqual(self.state(Node(102), Node(101)), "gone")          # block 100 exists from block count 101 on
        self.assertEqual(self.state(Node(102), Node(100)), "open")
        self.assertEqual(self.state(Node(102), Node(down=True)), "open")
        self.assertEqual(self.state(Node(102), Node(102, errors={"getrawtransaction": pay.RpcError({"code": -500, "message": "x"})})), "open")
    def test_one_node_still_has_it(self): self.assertEqual(self.state(Node(102), Node(102), Node(102, txs={TX: {}})), "open")
    def test_a_result_needs_two_nodes(self):
        h, f = Node(102, logs={TX: {"vmstate": "HALT"}}), Node(102, logs={TX: {"vmstate": "FAULT"}})
        self.assertEqual(self.state(Node(102), Node(102), h), "open")        # not "gone" either: one node has it
        self.assertEqual(self.state(f, Node(102), Node(102)), "open")
        self.assertEqual(chain(f, h, h).tx_state(TX, 100)[1]["vmstate"], "HALT")      # one node with a wrong state (G207)
        self.assertEqual(self.state(f, f, h), "open")
        self.assertEqual(chain(f, f, Node(down=True)).tx_state(TX, 100)[1]["vmstate"], "FAULT")
    def test_public_network_needs_confirmed_state(self):
        def n(ok): return Node(102, logs={TX: {"vmstate": "FAULT"}}, net=894710606, valid=ok)
        self.assertEqual(self.state(n(90), n(90), net=894710606), "mined")
        for stuck in (89, None): self.assertEqual(self.state(n(90), n(stuck), net=894710606), "open")


class Reference(unittest.TestCase):
    REF = "rp1:rent:2027-01-15"
    def find(self, *n):
        c = chain(*n); t = c.find_references([(u, 1) for u in c.cfg["rpc"]], "rent", 0).get("2027-01-15"); return t and t["hash"]
    def tx(self, ref=REF, sender=ME): return {TX: {"sender": sender, "script": script(ref)}}
    ROW = [{"txhash": TX, "transferaddress": TO}]
    def test_in_one_nodes_history(self): self.assertEqual(self.find(Node(), Node(txs=self.tx(), sent=self.ROW)), TX)
    def test_waiting_in_a_mempool(self): self.assertEqual(self.find(Node(), Node(txs=self.tx(), pool=[TX])), TX)
    def test_other_period_id_or_sender(self):
        for t in (self.tx("rp1:rent:2026-12-15"), self.tx("rp1:rent2:2027-01-15"), self.tx(sender=TO)):
            self.assertIsNone(self.find(Node(), Node(txs=t, sent=self.ROW)))
    def test_cannot_tell(self):
        for bad in (Node(down=True), Node(sent=[{"txhash": TX}] * 1000), Node(received=[{"txhash": TX}] * 1000), Node(pool=[TX] * 201), Node(errors={"getnep17transfers": pay.RpcError({"code": -601, "message": "no tracker"})})):
            with self.assertRaises(pay.Unknown): self.find(Node(), bad)


class Schedule(unittest.TestCase):
    """A changed start or every must not open a second payment for the same time."""
    def runner(self, start, state, *nodes):
        p = {"id": "rent", "start": start, "every": "month", "to": TO, "token": pay.GAS, "amount": Decimal(1)}
        self.out = []; r = pay.Runner({"payments": [p], "state": pathlib.Path(tempfile.mkdtemp()) / "s.json", "waitSeconds": 0}, chain(*nodes), state, self.out.append)
        r.chain.up = lambda: ([("0", 1), ("1", 1)], dt.datetime(2027, 1, 20, tzinfo=pay.UTC).timestamp()); return r
    def test_changed_start(self):
        st = {"since": "2027-01-01", "quietUntil": 0, "schedules": {"rent": {"start": "2027-01-15", "every": "month"}}, "payments": {"rent": {"2027-01-15": {"state": "paid", "txid": TX}}}}
        t = pay.time.time; pay.time.time = lambda: dt.datetime(2027, 1, 20, tzinfo=pay.UTC).timestamp()
        try:
            self.assertEqual(self.runner(D(2027, 1, 15), st, Node(), Node()).run(), 0)
            self.assertEqual(self.runner(D(2027, 1, 1), st, Node(), Node()).run(), 1); self.assertIn("start or every was changed", self.out[0])
            lost = {"since": "2027-01-20", "quietUntil": 0, "schedules": {}, "payments": {}}       # and the state file lost
            n = Node(txs={TX: {"sender": ME, "script": script("rp1:rent:2027-01-15")}}, sent=Reference.ROW)
            self.assertEqual(self.runner(D(2027, 1, 1), lost, n, Node()).run(), 1); self.assertIn("isn't a date in this schedule", self.out[0])
        finally: pay.time.time = t


class Up(unittest.TestCase):
    def test_a_node_that_is_behind_does_not_count(self):
        with self.assertRaises(pay.Unknown): chain(Node(100), Node(90)).up()
        self.assertEqual(len(chain(Node(100), Node(97), Node(90)).up()[0]), 2)
    def test_wrong_network(self):
        with self.assertRaises(pay.BadConfig): chain(Node(), Node(net=2)).up()
    def test_clock(self):
        r = pay.Runner({"payments": [], "state": pathlib.Path("x")}, chain(Node(age=3600), Node(age=3600)), {"payments": {}}, lambda s: None)
        with self.assertRaises(pay.Unknown): r.run()


class Config(unittest.TestCase):
    def load(self, top=None, **p):
        d = pathlib.Path(tempfile.mkdtemp()); (d / "w.yml").write_text("")
        c = {"network": 894710606, "rpc": ["https://a", "https://b"], "from": ME, "walletConfig": str(d / "w.yml"),
             "payments": [{"id": "rent", "to": TO, "amount": "1.5", "every": "month", "start": "2027-01-15", **p}], **(top or {})}
        (d / "c.json").write_text(json.dumps(c)); return pay.load_config(d / "c.json")
    def test_good(self): self.assertEqual(self.load()["payments"][0]["amount"], Decimal("1.5"))
    def test_refused(self):
        for p in ({"to": TO[:-1] + "Q"}, {"to": "0x" + "1" * 40}, {"amount": 1.5}, {"amount": "-1"}, {"amount": "NaN"}, {"amount": "1,5"}, {"every": "year"},
                  {"id": "Rent 1"}, {"token": "GAS"}, {"start": "15.1.2027"}, {"amout": "1"}):
            with self.assertRaises(pay.BadConfig, msg=str(p)): self.load(**p)
        for t in ({"minNodes": 1}, {"validBlocks": 5760}, {"walletConfig": "/nope"}):
            with self.assertRaises(pay.BadConfig, msg=str(t)): self.load(t)
    def test_address(self): self.assertEqual(pay.shown(pay.address_hash("NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP"))[:2], "0x")


if __name__ == "__main__": unittest.main()
