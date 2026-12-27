#!/usr/bin/env python3
"""Offline tests: python3 test_export.py"""
import base64
import csv
import datetime as dt
import os
import sys
import tempfile
import unittest
from unittest import mock
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import export as x

ME = bytes(range(1, 21))
OTHER = bytes(range(21, 41))
TOKEN = "0x" + "ab" * 20


def b64(raw):
    return {"type": "ByteString", "value": base64.b64encode(raw).decode()}


def event(src, dst, amount, contract=TOKEN, name="Transfer", extra=()):
    item = lambda h: b64(h) if h else {"type": "Any"}
    return {"contract": contract, "eventname": name, "state": {"type": "Array", "value": [
        item(src), item(dst), {"type": "Integer", "value": str(amount)}, *extra]}}


def log(events, trigger="Application", state="HALT", **more):
    return {"executions": [{"trigger": trigger, "vmstate": state, "notifications": events}], **more}


class Node:
    """getnep17transfers of a node holding one received row per timestamp."""
    def __init__(self, stamps, cap=1000, drops_end=False, newest=True):
        self.stamps, self.cap, self.drops_end, self.newest, self.calls = sorted(stamps), cap, drops_end, newest, 0

    def __call__(self, url, method, params):
        self.calls += 1
        _, a, b = params
        got = [t for t in self.stamps if a <= t <= b and not (self.drops_end and t == b)]
        got = got[-self.cap:] if self.newest else got[:self.cap]
        return {"sent": [], "received": [{"timestamp": t, "blockindex": t} for t in got]}


class Tests(unittest.TestCase):
    def test_address(self):
        gas_owner = "NUqaB3PxoYYpJ6nnMyph6dmMVCJQBYiKoJ"
        self.assertEqual(x.to_address(x.to_bytes(gas_owner)), gas_owner)
        for bad in (gas_owner[:-1] + "8", "", "0x" + "00" * 20, "NUkx2"):
            with self.assertRaises(ValueError):
                x.to_bytes(bad)

    def test_days_in_a_zone(self):
        tz = ZoneInfo("Australia/Sydney")
        a, b = x.day_range("2026-10-04", "2026-10-04", tz)      # clocks go forward: 23 hours
        self.assertEqual(b - a, 23 * 3600 * 1000)
        self.assertEqual(x.iso(a, dt.timezone.utc), "2026-10-03T14:00:00+00:00")
        self.assertEqual(x.day_range("1970-01-01", "1970-01-01", ZoneInfo("UTC"))[0], 1)   # never 0
        with self.assertRaises(ValueError):
            x.day_range("2026-02-02", "2026-02-01", tz)

    def test_every_row_once_whatever_the_node_does(self):
        stamps = [10 + 3 * i for i in range(5000)]
        for kw in ({}, {"drops_end": True}, {"newest": False}, {"drops_end": True, "newest": False}):
            node = Node(stamps, **kw)
            got = sorted(r["timestamp"] for r in x.history("u", "A", 1, 10 + 3 * 4999, call=node)[0])
            self.assertEqual(got, stamps[:-1], kw)               # the end is excluded
            self.assertGreater(node.calls, 5)

    def test_a_flooded_block_is_read_in_full(self):
        rows, crowded = x.history("u", "A", 1, 100, call=Node([20] + [50] * 3000))
        self.assertEqual(crowded, {50})
        self.assertEqual({r["timestamp"] for r in rows}, {20, 50})

    def world(self, programs, end=100, flood=0, signers=(), contract=False):
        """collect() against made-up nodes. Block 5 has one listed transaction, 0xa, sent by somebody else."""
        me = x.to_address(ME)
        txs = [{"hash": "0xa", "sender": x.to_address(OTHER), "signers": [{"account": s} for s in signers]}]
        txs += [{"hash": f"0xf{i}", "sender": x.to_address(OTHER), "signers": []} for i in range(3 if flood else 0)]

        def rpc(url, method, params=()):
            if method == "getversion":
                return {"protocol": {"network": 1}, "useragent": programs[url]}
            if method == "getstateheight":
                return {"validatedrootindex": 9}
            if method == "getblockheader":
                return {"time": 99}
            if method == "getnep17transfers":
                hit = params[1] <= 50 <= params[2]
                return {"sent": [], "received": [{"timestamp": 50, "blockindex": 5, "txhash": "0xa"}] * hit * (flood or 1)}
            if method == "getblock":
                return {"index": 5, "hash": "0xb", "time": 50, "tx": txs}
            if method == "getapplicationlog":
                if params[0] == "0xb":
                    return log([], "OnPersist")
                return log([event(ME, OTHER, 1) if params[0] == "0xa" else event(OTHER, ME, 1)], txid=params[0])
            if method == "getcontractstate" and contract:
                return {"hash": params[0]}
            raise x.RpcError(method)
        with mock.patch.object(x, "rpc", rpc), mock.patch("sys.stderr"):
            return x.collect(me, 1, end, list(programs), 1)

    BOTH = {"https://a.one.org:1": "/Neo:3.11.6/", "https://b.two.org:1": "/NEO-GO:0.125.0/"}

    def test_complete_needs_both_programs_and_a_finished_range(self):
        self.assertEqual(self.world(self.BOTH)[1], [])
        for name in ("/Neo:3.11.6/", "/NEO-GO:0.125.0/"):
            self.assertEqual(len(self.world({u: name for u in self.BOTH})[1]), 1, name)
        self.assertIn("isn't over", self.world(self.BOTH, end=900)[1][0])

    def test_a_flood_hides_nothing(self):
        rows = self.world(self.BOTH, flood=1000)[0]
        self.assertEqual(sorted(r["tx"] for r in rows), ["0xa", "0xf0", "0xf1", "0xf2"])

    def test_a_payment_the_account_did_not_sign_is_marked(self):
        self.assertEqual([r["signed"] for r in self.world(self.BOTH)[0]], ["no"])
        self.assertEqual([r["signed"] for r in self.world(self.BOTH, signers=["0x" + ME[::-1].hex()])[0]], ["yes"])

    def test_a_contracts_own_payment_is_not_called_unsigned(self):
        self.assertEqual([r["signed"] for r in self.world(self.BOTH, contract=True)[0]], [""])

    def test_transaction_rows(self):
        rows = x.tx_rows(log([
            event(ME, OTHER, 5), event(ME, OTHER, 5),            # the same transfer twice stays two rows
            event(ME, ME, 7), event(OTHER, ME, 0), event(None, ME, 9, x.GAS), event(ME, None, 3),
            event(OTHER, OTHER, 1), event(ME, OTHER, 1, extra=[b64(b"nft")]), event(ME, OTHER, 1, name="Other"),
            {"contract": TOKEN, "eventname": "Transfer", "state": {"type": "Array", "value": [
                b64(b"x"), b64(ME), {"type": "Integer", "value": "1"}]}}], txid="0x1"), ME)
        self.assertEqual([(r["type"], r["amount"], r["event"]) for r in rows],
                         [("transfer", 5, 0), ("transfer", 5, 1), ("transfer", 7, 2), ("transfer", 0, 3),
                          ("gas-claim", 9, 4), ("burn", 3, 5)])

    def test_a_faulted_transaction_moved_nothing(self):
        self.assertEqual(x.tx_rows(log([event(ME, OTHER, 5)], state="FAULT", txid="0x1"), ME), [])

    def test_fees_are_matched_to_their_transactions(self):
        block = {"index": 1, "tx": [{"hash": "0xa", "sender": x.to_address(ME)},
                                    {"hash": "0xb", "sender": x.to_address(OTHER)},
                                    {"hash": "0xc", "sender": x.to_address(ME)}]}
        events = [event(ME, None, 11, x.GAS), event(OTHER, None, 12, x.GAS), event(ME, None, 13, x.GAS),
                  event(None, ME, 4, x.GAS)]
        rows = x.block_rows(log(events, "OnPersist"), block, ME)
        self.assertEqual([(r["type"], r["tx"], r["amount"]) for r in rows],
                         [("fee", "0xa", 11), ("fee", "0xc", 13), ("reward", "", 4)])
        with self.assertRaises(ValueError):
            x.block_rows(log(events[:1], "OnPersist"), block, ME)

    def test_an_absent_answer_is_not_a_result(self):
        answers = {"a": b'{"jsonrpc":"2.0","id":1,"result":null}', "b": b"[]", "c": b"<html>", "d": b'{"result":7}'}
        for url in answers:
            con = mock.Mock()
            con.getresponse.return_value.read.return_value = answers[url]
            with mock.patch.object(x, "_connection", lambda *_: con), mock.patch.object(x.time, "sleep"):
                if url == "d":
                    self.assertEqual(x.rpc(url, "getblockcount"), 7)
                else:
                    self.assertRaises(x.NodeDown, x.rpc, url, "getblockcount")

    def test_amounts(self):
        self.assertEqual(x.scaled(1, 8), "0.00000001")
        self.assertEqual(x.scaled(10 ** 40 + 1, 18), "10000000000000000000000.000000000000000001")
        self.assertEqual(x.scaled(5, None), "")
        self.assertEqual(x._amount(b64(b"\xff")), -1)

    def symbol(self, text):
        answers = {"symbol": {"state": "HALT", "stack": [b64(text.encode())]},
                   "decimals": {"state": "HALT", "stack": [{"type": "Integer", "value": "8"}]}}
        with mock.patch.object(x, "any_node", lambda urls, m, p: answers[p[1]]):
            return x.token_info(["u"], TOKEN)[0]

    def test_a_symbol_cannot_be_a_formula_or_pose_as_gas(self):
        for text in ("=1+1", "+1", "-1", "@SUM(A1)", "\t=1+1", "\r=1+1", '=HYPERLINK("http://x","y")'):
            self.assertNotIn(self.symbol(text)[0], "=+-@\t\r", text)
        for text in ("GAS", " gas", "Neo"):
            self.assertIn("not the native token", self.symbol(text))
        self.assertEqual(self.symbol("FLM"), "FLM")
        self.assertEqual(x.token_info([], x.GAS), ("GAS", 8))

    def test_csv(self):
        row = dict(time=1798212045589, type="fee", direction="out", symbol="GAS", decimals=8, amount=122775,
                   src=ME, dst=None, tx="0xa", block=7, event=0, token=x.GAS, signed="yes")
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "h.csv")
            x.write_csv(path, [row], ZoneInfo("Australia/Sydney"))
            with open(path, newline="") as f:
                got = next(csv.DictReader(f))
            self.assertEqual(os.listdir(d), ["h.csv"])
        self.assertEqual((got["amount"], got["to"], got["amount_raw"]), ("0.00122775", "", "122775"))
        self.assertTrue(got["time_utc"].endswith("+00:00") and got["time_local"].endswith("+11:00"))


if __name__ == "__main__":
    unittest.main()
