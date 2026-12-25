#!/usr/bin/env python3
"""Tests for scripts/n3_contract.py, built on a real mistake (2026-12-07): a NeoFS deposit sent to
`neo-go util convert`'s "BE ScriptHash to Address" line NRQXZ5XGj6WSHcVoeV7XDhVV2MWeGGRmC2 instead of the contract's
address NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV; the transfer HALTed (tx 0xb11e8cf3…) and 0.9 GAS was lost.

  python3 scripts/tests/test_n3_contract.py          offline: a local fake RPC replays the recorded TestNet replies
  python3 scripts/tests/test_n3_contract.py --live   the same checks against N3 TestNet (read-only)
"""
import http.server, json, pathlib, subprocess, sys, threading, unittest

HERE = pathlib.Path(__file__).resolve().parent
TOOL = HERE.parent / "n3_contract.py"
FIX = json.loads((HERE / "fixtures" / "n3_testnet_neofs_deposit.json").read_text())
LIVE = "--live" in sys.argv
URL = "https://rpc.t5.n3.nspcc.ru:20331"

NEOFS = "0x3c3f4b84773ef0141576e48c3ff60e5078235891"
GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf"
NEOFS_ADDR = "NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV"
BE_LINE_ADDR = "NRQXZ5XGj6WSHcVoeV7XDhVV2MWeGGRmC2"       # what util convert's first line gave
LOST_TX = "0xb11e8cf3a039354ea7c403df09c133a1b05332b1f2546090af7ccb3ec2acbd68"   # 0.9 GAS to BE_LINE_ADDR
GOOD_TX = "0xd15b61d164d4745623a42ee74598fb710208d0d71b1fb11d967c2fecc1886dbf"   # 0.05 GAS to NEOFS_ADDR


class Fake(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["content-length"])))
        key = " ".join([req["method"], *map(str, req["params"][:1])]).strip()
        if req["method"] == "getblockcount": FIX.setdefault(key, {"jsonrpc": "2.0", "result": 21_000_000})   # before Huyao, as when recorded
        if req["method"] == "getstateheight": FIX.setdefault(key, {"jsonrpc": "2.0", "result": {"localrootindex": 20_999_999, "validatedrootindex": 20_999_998}})
        if req["method"] == "gettransactionheight" and key.endswith((GOOD_TX, LOST_TX)): FIX.setdefault(key, {"jsonrpc": "2.0", "result": 20_999_000})
        if key == "getcontractstate " + GAS: FIX.setdefault(key, {"jsonrpc": "2.0", "result": {"id": -6, "hash": GAS, "manifest": {"name": "GasToken"}}})
        body = FIX.get(key) or {"jsonrpc": "2.0", "error": {"code": -102 if req["method"] == "getcontractstate" else -100,
                                                           "message": "Unknown contract" if req["method"] == "getcontractstate" else "Unknown transaction"}}
        out = json.dumps({**body, "id": req["id"]}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(out)))
        self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass


def run(*args):
    if not LIVE: args = (*args, "--no-backups")   # offline: never fall back to the real public nodes
    p = subprocess.run([sys.executable, str(TOOL), *args], capture_output=True, text=True, timeout=120)
    return p.returncode, p.stdout.strip(), p.stderr.strip()


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        global URL
        if not LIVE:
            cls.srv = http.server.HTTPServer(("127.0.0.1", 0), Fake)
            threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
            URL = f"http://127.0.0.1:{cls.srv.server_address[1]}"

    def test_address_comes_from_the_chain(self):
        rc, out, err = run("address", URL, NEOFS)
        self.assertEqual((rc, out), (0, NEOFS_ADDR), err)
        self.assertIn("NeoFS", err)

    def test_this_mornings_address_is_refused_with_the_reason(self):
        # The address the session sent 0.9 GAS to. Before sending, is-contract would have stopped it.
        rc, out, err = run("is-contract", URL, BE_LINE_ADDR)
        self.assertEqual(rc, 1, out)
        self.assertIn("no contract deployed there", err)
        self.assertIn(f"IS the contract NeoFS (address {NEOFS_ADDR})", err)
        rc, out, err = run("address", URL, "0x91582378500ef63f8ce4761514f03e77844b3f3c")   # same thing as a reversed hash. review-ok: N3-REVERSED-HASH the wrong order is the test input
        self.assertEqual((rc, out), (1, ""), err)
        self.assertIn("stored byte order", err)

    def test_the_lost_deposit_fails_the_event_check(self):
        # After sending, check-event would have said at once that NeoFS never saw the GAS.
        rc, out, err = run("check-event", URL, LOST_TX, NEOFS, "Deposit")
        self.assertEqual(rc, 1, out)
        self.assertIn("emitted no Deposit", err)
        self.assertIn("plain account", err)

    def test_the_real_deposit_passes(self):
        self.assertEqual(run("check-event", URL, GOOD_TX, NEOFS, "Deposit")[:2], (0, "ok: Deposit"))
        self.assertEqual(run("check-event", URL, GOOD_TX, NEOFS_ADDR)[:2], (0, "ok: Deposit"))   # any event, address input

    def test_missing_tx_is_unknown_not_failed(self):
        # Not found is neither a pass nor "the payment failed": it must never lead to paying again (G181).
        rc, _, err = run("check-event", URL, "0x" + "00" * 32, NEOFS, "Deposit", "--wait", "1")
        self.assertEqual(rc, 3, err)
        self.assertIn("UNKNOWN, not failed", err); self.assertIn("Don't send it again", err)

    def test_a_dead_node_falls_over_to_the_next(self):
        # 2026-12-09: NSPCC refused connections right after a NeoFS deposit and check-event exited 3; the deposit was fine.
        dead = "http://127.0.0.1:9"
        self.assertEqual(run("check-event", f"{dead},{URL}", GOOD_TX, NEOFS, "Deposit", "--wait", "5")[:2], (0, "ok: Deposit"))
        self.assertEqual(run("address", f"{dead},{URL}", NEOFS)[:2], (0, NEOFS_ADDR))

    def test_no_node_reachable_is_unknown_not_failed(self):
        # (with backups on, the known public nodes would answer: shown live by test_a_dead_node_falls_over_to_the_next)
        rc, _, err = run("check-event", "http://127.0.0.1:9", GOOD_TX, NEOFS, "Deposit", "--wait", "1", "--no-backups")
        self.assertEqual(rc, 3, err)
        self.assertIn("Don't send it again", err)

    def test_only_nodes_the_state_validators_confirm_are_used(self):
        # A node not upgraded for a fork, upgraded late, or on a build that prices differently (G207, G209) answers
        # FAULT for a tx that succeeded. Its validatedrootindex stops where its state left the state validators'.
        import importlib.util
        spec = importlib.util.spec_from_file_location("nc2", TOOL); nc = importlib.util.module_from_spec(spec); spec.loader.exec_module(nc)
        TX_AT = 15_990_005
        def node(forks, count, state, local=None, valid=None):
            def answer(method, params):
                if method == "getversion": return {"useragent": "/Neo:x/", "protocol": {"network": 860833102, "hardforks": [{"name": n, "blockheight": 1} for n in forks]}}
                if method == "getblockcount": return count
                if method == "getcontractstate": return {"hash": NEOFS}
                if method == "getrawmempool": return []
                if method == "gettransactionheight": return TX_AT
                if method == "getstateheight":
                    if local is None: raise nc.Fail("Method not found (-32601)")
                    return {"localrootindex": local, "validatedrootindex": valid}
                return {"executions": [{"vmstate": state, "notifications": [{"eventname": "Deposit", "contract": NEOFS}]}]}
            return answer
        H = ["Gorgon", "Huyao"]
        nets = {"old": node(["Gorgon"], 15_990_010, "FAULT", 15_990_009, 15_989_999),
                "good": node(H, 15_990_010, "HALT", 15_990_009, 15_990_008),
                "diverged": node(H, 15_990_010, "FAULT", 15_990_009, 15_990_004),      # left the validators' state before the tx
                "later": node(H, 15_990_100, "HALT", 15_990_099, 15_990_050),         # left it after the tx: wrong now
                "fresh": node(H, 15_990_006, "HALT", 15_990_005, 15_990_004),         # the validators' root for TX_AT not in yet
                "nostate": node(H, 15_990_010, "HALT"),
                "early": node(["Gorgon"], 15_990_000, "HALT", 15_989_999, 15_989_998)}
        nc.BACKUPS = {860833102: []}
        nc.rpc = lambda url, method, params: nets[url](method, params)
        ok = lambda url, **kw: self.assertEqual(nc.check_event(url, GOOD_TX, NEOFS, "Deposit", wait=0, backups=False, **kw), ["Deposit"])
        def unknown(url, text, **kw):
            with self.assertRaises(nc.Fail) as e: nc.check_event(url, GOOD_TX, NEOFS, "Deposit", wait=0, backups=False, **kw)
            self.assertEqual(e.exception.code, 3); self.assertIn(text, str(e.exception))
        ok("good"); ok("diverged,good"); ok("old,good")              # no reference node needed, --no-backups works
        unknown("old", "doesn't know Huyao")
        unknown("diverged", "haven't confirmed block 15990005")
        unknown("later", "stopped matching the state validators'")
        unknown("fresh", "found, but on no node whose state the state validators confirmed")
        unknown("nostate", "no getstateheight")
        ok("nostate", trust=True)                                     # your own node on a chain without state validators
        unknown("old", "doesn't know Huyao", trust=True)              # --trust-node never covers a missing fork
        self.assertEqual(nc.behind_fork("early", TX_AT - 100), "")   # last block before the fork, validated
        self.assertIn("haven't confirmed", nc.behind_fork("diverged", TX_AT))

    def test_a_deposit_is_checked_by_recipient_and_amount(self):
        # `check-event <tx> <token> Transfer` says ok for any transfer of the token: to someone else, or of 1 datoshi.
        chk = lambda *a: run("check-event", URL, GOOD_TX, GAS, "Transfer", *a)
        self.assertEqual(chk()[0], 0)                                   # the name alone: anybody's transfer passes
        self.assertEqual(chk("--to", NEOFS_ADDR, "--amount", "5000000")[:2], (0, "ok: Transfer"))
        self.assertEqual(chk("--to", NEOFS)[0], 0)                      # a script hash works too
        rc, out, err = chk("--to", BE_LINE_ADDR, "--amount", "5000000")
        self.assertEqual((rc, out), (1, "")); self.assertIn("made no Transfer of 5000000 to " + BE_LINE_ADDR, err); self.assertIn("Don't credit it", err)
        self.assertEqual(chk("--to", NEOFS_ADDR, "--amount", "5000001")[0], 1)
        self.assertEqual(chk("--to", NEOFS_ADDR, "--from", NEOFS_ADDR)[0], 1)
        for bad in (("--amount", "0.05"), ("--amount",), ("--to", "GasToken"), ("--confirm", "0"), ("--ammount", "5")):
            self.assertEqual(chk(*bad)[0], 64, bad)                      # a typo never becomes a pass, or "unknown"
        self.assertEqual(run("check-event", URL, GOOD_TX, NEOFS, "Deposit", "--to", NEOFS_ADDR)[0], 64)

    def test_confirm_needs_agreeing_nodes(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("nc3", TOOL); nc = importlib.util.module_from_spec(spec); spec.loader.exec_module(nc)
        import base64
        a = lambda c: {"type": "ByteString", "value": base64.b64encode(bytes([c]) * 20).decode()}
        shop, payer = "0x" + "02" * 20, "0x" + "01" * 20
        def node(moves, vm="HALT"):
            def answer(method, params):
                if method == "getversion": return {"useragent": "x", "protocol": {"network": 5, "hardforks": []}}
                if method == "getcontractstate": return {"hash": NEOFS}
                if method == "gettransactionheight": return 7
                if method == "getrawmempool": return []
                if moves is None: raise nc.Fail("Unknown transaction", 3)
                return {"executions": [{"vmstate": vm, "notifications": [{"eventname": "Transfer", "contract": NEOFS, "state": {"type": "Array",
                        "value": [f, t, {"type": "Integer", "value": str(n)}]}} for f, t, n in moves]}]}
            return answer
        paid = [(a(1), a(2), 500)]
        nets = {"a": node(paid), "b": node(paid), "fault": node(paid, "FAULT"), "less": node([(a(1), a(2), 5)]), "none": node(None),
                "split": node([(a(1), a(2), 5), (a(1), a(3), 500)]), "mint": node([({"type": "Any"}, a(2), 500)])}
        nc.rpc = lambda url, method, params: nets[url](method, params)
        go = lambda urls, n=2, **k: nc.check_event(urls, GOOD_TX, NEOFS, "Transfer", wait=0, backups=False, to=shop, amount=500, confirm=n, **k)
        def code(c, *x, **k):
            with self.assertRaises(nc.Fail) as e: go(*x, **k)
            self.assertEqual(e.exception.code, c, e.exception); return str(e.exception)
        self.assertEqual(go("a,b"), ["Transfer"]); self.assertEqual(go("a,none,b"), ["Transfer"])
        self.assertIn("disagree", code(3, "a,fault")); self.assertIn("disagree", code(3, "a,less"))
        self.assertIn("1 of the 2", code(3, "a,none")); code(64, "a"); code(64, "a,a")   # one node twice isn't two
        code(64, "http://n1:1,http://n1:1/")                             # nor is it with a trailing slash
        nets.update({"https://m1.coz.io:443": node(paid), "https://m2.coz.io:443": node(paid), "https://rpc.nspcc.ru:1": node(paid), "empty": node(paid)})
        full = nets["empty"]; nets["empty"] = lambda m, p: {"executions": []} if m == "getapplicationlog" else full(m, p)
        code(64, "https://m1.coz.io:443,https://m2.coz.io:443")          # nor are two nodes of one operator
        self.assertEqual(go("https://m1.coz.io:443,https://m2.coz.io:443,https://rpc.nspcc.ru:1"), ["Transfer"])
        self.assertEqual([nc.operator(u) for u in ("http://127.0.0.1:1/", "http://127.0.0.1:2", "http://seed1.neo.org:10332")], ["127.0.0.1:1", "127.0.0.1:2", "neo.org"])
        self.assertIn("no executions", code(3, "empty", 1))              # no verdict is "unknown", not "no event"
        code(1, "split", 1)                    # right amount to someone else + a small one to the shop is not the deposit
        self.assertEqual(go("mint", 1), ["Transfer"]); code(1, "mint", 1, sender=payer)

    def test_bad_checksum_is_rejected_locally(self):
        rc, _, err = run("is-contract", URL, NEOFS_ADDR[:-1] + ("L" if NEOFS_ADDR[-1] != "L" else "M"))
        self.assertEqual(rc, 1); self.assertIn("checksum", err)


class Backups(unittest.TestCase):
    """The backup list is used only for the network the given node reports (getversion magic)."""
    def test_backups_join_only_on_the_same_network(self):
        if LIVE: self.skipTest("offline only")
        sys.path.insert(0, str(TOOL.parent)); import n3_contract as nc
        srv = http.server.HTTPServer(("127.0.0.1", 0), Fake); threading.Thread(target=srv.serve_forever, daemon=True).start()
        fake = f"http://127.0.0.1:{srv.server_address[1]}"
        magic = FIX["getversion"]["result"]["protocol"]["network"]
        saved = dict(nc.BACKUPS)
        try:
            nc.BACKUPS.clear(); nc.BACKUPS[magic] = [fake]; nc.BACKUPS[1] = ["http://127.0.0.1:8"]
            n = nc.Nodes("http://127.0.0.1:9")            # given node dead: backups of TestNet, checked by magic
            self.assertTrue(n.extend()); self.assertEqual(n.urls, ["http://127.0.0.1:9", fake])
            self.assertEqual(nc.check_event("http://127.0.0.1:9", GOOD_TX, NEOFS, "Deposit", wait=5), ["Deposit"])
            n = nc.Nodes("http://127.0.0.1:9", backups=False)
            self.assertFalse(n.extend())
        finally:
            nc.BACKUPS.clear(); nc.BACKUPS.update(saved); srv.shutdown()


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0], "-v"])
