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
        body = FIX.get(key) or {"jsonrpc": "2.0", "error": {"code": -102 if req["method"] == "getcontractstate" else -100,
                                                           "message": "Unknown contract" if req["method"] == "getcontractstate" else "Unknown transaction"}}
        out = json.dumps({**body, "id": req["id"]}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(out)))
        self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass


def run(*args):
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

    def test_missing_tx_is_an_error_not_a_pass(self):
        rc, _, err = run("check-event", URL, "0x" + "00" * 32, NEOFS, "Deposit", "--wait", "1")
        self.assertEqual(rc, 2, err)

    def test_bad_checksum_is_rejected_locally(self):
        rc, _, err = run("is-contract", URL, NEOFS_ADDR[:-1] + ("L" if NEOFS_ADDR[-1] != "L" else "M"))
        self.assertEqual(rc, 1); self.assertIn("checksum", err)


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0], "-v"])
