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
NEOFS_ADDR = "NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV"
BE_LINE_ADDR = "NRQXZ5XGj6WSHcVoeV7XDhVV2MWeGGRmC2"       # what util convert's first line gave
LOST_TX = "0xb11e8cf3a039354ea7c403df09c133a1b05332b1f2546090af7ccb3ec2acbd68"   # 0.9 GAS to BE_LINE_ADDR
GOOD_TX = "0xd15b61d164d4745623a42ee74598fb710208d0d71b1fb11d967c2fecc1886dbf"   # 0.05 GAS to NEOFS_ADDR


class Fake(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["content-length"])))
        key = " ".join([req["method"], *map(str, req["params"][:1])]).strip()
        if req["method"] == "getblockcount": FIX.setdefault(key, {"jsonrpc": "2.0", "result": 21_000_000})   # before Huyao, as when recorded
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

    def test_a_node_not_upgraded_for_a_past_fork_is_ignored(self):
        # Such a node answers with FAULT for a tx that succeeded (G207, scripts/verify_fork_laggard.sh).
        import importlib.util
        spec = importlib.util.spec_from_file_location("nc2", TOOL); nc = importlib.util.module_from_spec(spec); spec.loader.exec_module(nc)
        def node(forks, count, state, root=None):
            def answer(method, params):
                if method == "getversion": return {"useragent": "/Neo:x/", "protocol": {"network": 860833102, "hardforks": [{"name": n, "blockheight": 1} for n in forks]}}
                if method == "getblockcount": return count
                if method == "getcontractstate": return {"hash": NEOFS}
                if method == "getrawmempool": return []
                if method == "getstateroot": return {"roothash": root}
                return {"executions": [{"vmstate": state, "notifications": [{"eventname": "Deposit", "contract": NEOFS}]}]}
            return answer
        nets = {"old": node(["Gorgon"], 15_990_010, "FAULT"), "new": node(["Gorgon", "Huyao"], 15_990_010, "HALT"), "early": node(["Gorgon"], 15_990_000, "HALT"),
                "late": node(["Gorgon", "Huyao"], 15_990_010, "FAULT", "0xbad"), "ref": node(["Gorgon", "Huyao"], 15_990_010, "HALT", "0xgood")}
        nc.BACKUPS = {860833102: ["ref"]}
        nc.rpc = lambda url, method, params: nets[url](method, params)
        self.assertEqual(nc.check_event("old,new", GOOD_TX, NEOFS, "Deposit", wait=0, backups=False, trust=True), ["Deposit"])
        with self.assertRaises(nc.Fail) as e: nc.check_event("old", GOOD_TX, NEOFS, "Deposit", wait=0, backups=False)
        self.assertEqual(e.exception.code, 3); self.assertIn("doesn't know Huyao", str(e.exception))
        self.assertEqual(nc.check_event("early", GOOD_TX, NEOFS, "Deposit", wait=0, backups=False), ["Deposit"])   # last block before the fork
        # upgraded after the fork without a resync: lists Huyao, wrong state. Compared with a known node, then that one answers.
        self.assertEqual(nc.check_event("late", GOOD_TX, NEOFS, "Deposit", wait=0), ["Deposit"])
        self.assertIn("state root", nc.behind_fork("late")); self.assertEqual(nc.behind_fork("ref"), "")
        # "Couldn't compare" is unknown, never a result: no backups, no reference node up, no getstateroot, too early.
        def unknown(url, text, **kw):
            with self.assertRaises(nc.Fail) as e: nc.check_event(url, GOOD_TX, NEOFS, "Deposit", wait=0, **kw)
            self.assertEqual(e.exception.code, 3); self.assertIn(text, str(e.exception))
        unknown("late", "--trust-node", backups=False)
        unknown("new", "--trust-node", backups=False)
        nets["noroot"] = node(["Gorgon", "Huyao"], 15_990_010, "HALT"); nets["just"] = node(["Gorgon", "Huyao"], 15_990_003, "HALT", "0xgood")
        self.assertIn("no state root", nc.behind_fork("noroot")); self.assertIn("too early", nc.behind_fork("just"))
        nc.BACKUPS = {860833102: ["down"]}
        def down(method, params): raise OSError("refused")
        nets["down"] = down
        unknown("late", "no known good node answered")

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
