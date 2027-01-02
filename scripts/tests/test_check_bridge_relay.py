#!/usr/bin/env python3
"""Tests for scripts/check_bridge_relay.sh (GATEWAY=1) with a stand-in `cast` and N3 node; offline.
  python3 scripts/tests/test_check_bridge_relay.py"""
import http.server, json, os, pathlib, subprocess, tempfile, threading, unittest

TOOL = pathlib.Path(__file__).resolve().parent.parent / "check_bridge_relay.sh"
CAST = """#!/bin/bash
case "$*" in
  *nativeBridge*) printf 'true\\n(1, 0x0)\\n(%s, 0x0)\\n(1,1,1,1,1)\\n' "$(cat "$STATE/x")";;
  *evmToNeoState*) echo 5;;
esac"""


class T(unittest.TestCase):
    def run_with(self, x, n3, wait, magic=860833102, dead_first=False):
        """x: Neo X native nonce (moves on by one per round); n3: N3's nonce per round, None = the node fails."""
        d = tempfile.mkdtemp(); p = pathlib.Path(d); (p / "x").write_text(str(x)); (p / "cast").write_text(CAST); (p / "cast").chmod(0o755)
        calls = {"n": 0}
        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                q = json.loads(self.rfile.read(int(self.headers["content-length"])))
                if self.headers.get("User-Agent", "").startswith("Python-urllib"): self.send_response(403); self.end_headers(); return   # as COZ does (G15)
                if q["method"] == "getversion":
                    self.send_response(200); self.end_headers()
                    self.wfile.write(json.dumps({"result": {"protocol": {"network": magic}}}).encode()); return
                m = q["params"][1]
                if m == "nativeWithdrawalNonce":
                    v = n3[min(calls["n"], len(n3) - 1)]; calls["n"] += 1; (p / "x").write_text(str(x + calls["n"]))
                else: v = 5
                if v is None: self.send_response(503); self.end_headers(); return
                self.send_response(200); self.end_headers()
                self.wfile.write(json.dumps({"result": {"state": "HALT", "stack": [{"type": "Integer", "value": str(v)}]}}).encode())
            def log_message(self, *a): pass
        srv = http.server.HTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
        env = {**os.environ, "PATH": f"{d}:{os.environ['PATH']}", "STATE": d, "GATEWAY": "1", "WAIT": str(wait), "POLL": "1", "N3_RPC": ("http://127.0.0.1:1," if dead_first else "") + f"http://127.0.0.1:{srv.server_address[1]}"}
        r = subprocess.run(["bash", str(TOOL), "mainnet"], capture_output=True, text=True, env=env, timeout=60); srv.shutdown(); srv.server_close()
        return r.returncode, r.stdout + r.stderr

    def test_equal(self): self.assertEqual(self.run_with(10, [10], 0)[0], 0)
    def test_in_flight_without_wait_is_a_gap(self): self.assertEqual(self.run_with(10, [9], 0)[0], 2)
    def test_busy_bridge_is_not_a_stall(self):      # every round a newer item is in flight; the first one arrived
        rc, out = self.run_with(10, [9, 10], 8); self.assertEqual(rc, 0, out); self.assertIn("arrived", out)
    def test_stall(self): self.assertEqual(self.run_with(10, [9], 3)[0], 2)
    def test_one_rpc_error_is_retried(self): self.assertEqual(self.run_with(10, [None, 99], 8)[0], 0)
    def test_next_node_when_the_first_refuses(self):
        rc, out = self.run_with(10, [10], 0, dead_first=True); self.assertEqual(rc, 0, out); self.assertNotIn("Traceback", out)
    def test_wrong_network(self):
        rc, out = self.run_with(10, [10], 0, magic=894710606); self.assertEqual(rc, 1, out); self.assertIn("not N3 mainnet", out)
    def test_rpc_down(self): self.assertEqual(self.run_with(10, [None], 3)[0], 1)


if __name__ == "__main__": unittest.main()
