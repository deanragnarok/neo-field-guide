#!/usr/bin/env python3
"""Tests for scripts/n3_multicall.py. The tool was run for real on 2026-12-09: two GAS transfers in one tx from a
throwaway TestNet account, signed and sent by `neo-go wallet sign` v0.124.0 (tx 0x27b885895f7901dbe0d7572943f62140368a697720e073ae942b220dc9d4260c,
HALT, two Transfer events, sysfee 368861 = the test run, netfee 9351 = 20 × 351 bytes + 2331). The vectors below use
NeoGo's public test account instead, so nothing private is in this file.

  python3 scripts/tests/test_n3_multicall.py          offline (byte layout, hash, a fake RPC for the build path)
  python3 scripts/tests/test_n3_multicall.py --live   also builds the same two calls against N3 TestNet (read-only)
"""
import base64, http.server, json, pathlib, shutil, subprocess, sys, tempfile, threading, unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import n3_multicall as mc   # noqa: E402

LIVE = "--live" in sys.argv
# Vector: the same two-call shape as the real transaction, from NeoGo's PUBLIC test account (key published in the neo-go
# repo, .docker/wallets/wallet1_solo.json, password "one"): built by n3_multicall.py against TestNet on 2026-12-09
# (test run HALT, two Transfer events) with nonce 123456789. `neo-go wallet sign` v0.124.0 accepted the context
# (it recomputes the hash and refuses a mismatch) and added the account's item itself.
SENDER = "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn"
VEC = {"hash": "0x3ad25ad3aefdf35d095fd05f2ae5428258caadc2cad2f963290ccd69d9be4223", "nonce": 123456789,
       "sysfee": 368861, "netfee": 9371, "vub": 21713035, "size": 352,
       "script": "CxAMFNjMWpBNUm/Jpsq1W6Asmm/niclWDBTunqIsJ+NL0BSPxBCOCPdOj1BIshTAHwwIdHJhbnNmZXIMFM924ovQBixKR47jVWEBExnzz6TSQWJ9W1I5"
                 "DBNrYiBtdWx0aWNhbGwgdmVjdG9yEAwU7p6iLCfjS9AUj8QQjgj3To9QSLIMFO6eoiwn40vQFI/EEI4I906PUEiyFMAfDAh0cmFuc2ZlcgwUz3bi"
                 "i9AGLEpHjuNVYQETGfPPpNJBYn1bUjk="}
GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf"
A, B = "0xb248508f4ef7088e10c48f14d04be3272ca29eee", "0x56c989e76f9a2ca05bb5caa6c96f524d905accd8"   # Nhfg3…, NfgHwwTi… (public)
CALLS = [{"contract": GAS, "method": "transfer", "abortOnFail": True,
          "args": [{"type": "Hash160", "value": A}, {"type": "Hash160", "value": B}, {"type": "Integer", "value": "0"}, {"type": "Any"}]},
         {"contract": GAS, "method": "transfer", "abortOnFail": True,
          "args": [{"type": "Hash160", "value": A}, {"type": "Hash160", "value": A}, {"type": "Integer", "value": "0"},
                   {"type": "String", "value": "kb multicall vector"}]}]
NEOGO_WALLET = pathlib.Path.home() / "go/pkg/mod/github.com/nspcc-dev/neo-go@v0.124.0/.docker/wallets/wallet1_solo.json"


class Layout(unittest.TestCase):
    def test_unsigned_bytes_hash_to_the_vector(self):
        signer = bytes.fromhex(A[2:])[::-1]
        un = mc.unsigned_tx(base64.b64decode(VEC["script"]), signer, VEC["sysfee"], VEC["netfee"], VEC["vub"], VEC["nonce"])
        self.assertEqual(mc.tx_hash(un), VEC["hash"])
        self.assertEqual(len(un) + 1 + 1 + 66 + 1 + 40, VEC["size"])   # + one witness: signature push, CheckSig script

    def test_the_script_is_the_two_calls_each_with_assert(self):
        s = base64.b64decode(VEC["script"])
        self.assertEqual(s.count(bytes([mc.ASSERT, 0x0C])) + s.endswith(bytes([mc.ASSERT])), 2)
        self.assertEqual(s.count(b"transfer"), 2)

    def test_probe_signer_is_a_standard_account(self):
        v = mc.FEE_PROBE_VERIFICATION
        self.assertEqual((len(v), v[:2], v[-5:]), (40, b"\x0c\x21", bytes.fromhex("4156e7b327")))
        self.assertEqual("0x" + mc.FEE_PROBE_ACCOUNT_LE[::-1].hex(), "0x7efe7ee0d3e349e085388c351955e5172605de66")


class Fake(http.server.BaseHTTPRequestHandler):
    """invokefunction → the real tx's per-call scripts; invokescript → HALT or FAULT; fixed fees and height."""
    fault = False
    seen = []
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["content-length"])))
        m, p = req["method"], req["params"]
        Fake.seen.append((m, p))
        s = base64.b64decode(VEC["script"]); cut = s.index(bytes([mc.ASSERT])) + 1
        if m == "getversion": r = {"protocol": {"network": 894710606}}
        elif m == "invokefunction":
            part = s[:cut - 1] if p[2][1]["value"] == B else s[cut:-1]
            r = {"script": base64.b64encode(part).decode(), "state": "FAULT"}
        elif m == "invokescript":
            r = {"state": "FAULT", "exception": "ASSERT is executed with false result.", "gasconsumed": "1"} if Fake.fault \
                else {"state": "HALT", "gasconsumed": str(VEC["sysfee"]), "stack": [], "notifications": [{"eventname": "Transfer"}] * 2}
        elif m == "calculatenetworkfee": r = {"networkfee": str(VEC["netfee"])}
        elif m == "getblockcount": r = VEC["vub"] - 1000
        else: r = None
        out = json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": r}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(out)))
        self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass


class Build(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = http.server.HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}"

    def run_tool(self, *extra):
        d = tempfile.mkdtemp()
        calls = pathlib.Path(d, "calls.json"); calls.write_text(json.dumps(CALLS)); ctx = pathlib.Path(d, "ctx.json")
        p = subprocess.run([sys.executable, str(HERE.parent / "n3_multicall.py"), self.url, SENDER, str(calls), "--out", str(ctx),
                            "--no-backups", *extra], capture_output=True, text=True, timeout=60)
        return p, ctx

    def test_builds_the_vector_given_its_nonce(self):
        Fake.fault, Fake.seen = False, []
        ctx, s = mc.build(self.url, SENDER, CALLS, nonce=VEC["nonce"])
        self.assertEqual(ctx["hash"], VEC["hash"])            # the bytes neo-go accepted
        self.assertEqual((ctx["type"], ctx["network"], ctx["items"]), ("Neo.Network.P2P.Payloads.Transaction", 894710606, {}))
        self.assertEqual((s["sysfee"], s["netfee"], s["validUntilBlock"], s["size_signed"]), (VEC["sysfee"], VEC["netfee"], VEC["vub"], VEC["size"]))
        sent = dict(Fake.seen)
        self.assertEqual(sent["invokescript"][1], [{"account": A, "scopes": "CalledByEntry"}])
        probe = base64.b64decode(sent["calculatenetworkfee"][0])   # priced with the stand-in signer, never the wallet
        self.assertIn(mc.FEE_PROBE_VERIFICATION, probe)
        self.assertEqual(len(probe) + 66, VEC["size"])

    def test_cli_writes_context_and_prints_the_hash(self):
        Fake.fault = False
        p, ctx = self.run_tool()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertRegex(p.stdout.strip(), r"^0x[0-9a-f]{64}$")
        self.assertEqual(json.loads(ctx.read_text())["hash"], p.stdout.strip())
        self.assertIn("neo-go wallet sign", p.stderr)

    def test_a_faulting_test_run_writes_nothing(self):
        Fake.fault = True
        p, ctx = self.run_tool()
        self.assertEqual(p.returncode, 1); self.assertIn("Nothing written", p.stderr); self.assertFalse(ctx.exists())


@unittest.skipUnless(NEOGO_WALLET.exists() and shutil.which("neo-go"), "needs neo-go and its module's public wallet")
class NeoGoAccepts(unittest.TestCase):
    """neo-go recomputes the hash from "data" and refuses a context whose "hash" differs; offline, nothing is sent."""
    def test_neo_go_signs_the_context_and_refuses_a_wrong_hash(self):
        d = pathlib.Path(tempfile.mkdtemp())
        cfg = d / "pub.yml"; cfg.write_text(f'Path: "{NEOGO_WALLET}"\nPassword: "one"\n')   # the public test wallet
        un = mc.unsigned_tx(base64.b64decode(VEC["script"]), bytes.fromhex(A[2:])[::-1], VEC["sysfee"], VEC["netfee"], VEC["vub"], VEC["nonce"])
        ctx = {"type": "Neo.Network.P2P.Payloads.Transaction", "network": 894710606, "hash": mc.tx_hash(un),
               "data": base64.b64encode(un).decode(), "items": {}}
        for name, c, ok in (("good", ctx, True), ("bad", {**ctx, "hash": "0x" + "11" * 32}, False)):
            (d / f"{name}.json").write_text(json.dumps(c))
            p = subprocess.run(["neo-go", "wallet", "sign", "--wallet-config", str(cfg), "-a", SENDER, "--in", str(d / f"{name}.json"),
                                "--out", str(d / f"{name}-signed.json")], capture_output=True, text=True, timeout=60)
            self.assertEqual(p.returncode == 0, ok, p.stdout + p.stderr)
        signed = json.loads((d / "good-signed.json").read_text())
        self.assertEqual(signed["hash"], VEC["hash"]); self.assertEqual(list(signed["items"]), [A])


@unittest.skipUnless(LIVE, "--live only")
class Live(unittest.TestCase):
    def test_same_calls_build_on_testnet(self):   # 0-amount transfers HALT with any balance
        ctx, s = mc.build("https://n3seed1.ngd.network:20332", SENDER, CALLS)
        self.assertEqual(s["netfee"], 20 * s["size_signed"] + 2331)   # TestNet after Huyao (G182); MainNet before it: + 32784
        self.assertEqual(s["notifications"], ["Transfer", "Transfer"])


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0], "-v"])
