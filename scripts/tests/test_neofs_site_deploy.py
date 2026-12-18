#!/usr/bin/env python3
"""Tests for scripts/neofs_site_deploy.sh's upload retry (G205), with a stand-in neofs-cli on PATH.

A NeoFS storage node checks a session token's issued-at against the timestamp of its FS chain's last block;
when that is behind, `object put` fails with "V2 token is invalid at <node time>, token iat <later>". The
script retries only that refusal, twice, on the next TestNet storage node, and later uploads stay there.

  python3 scripts/tests/test_neofs_site_deploy.py
"""
import os, pathlib, subprocess, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
SCRIPT = HERE.parent / "neofs_site_deploy.sh"
REFUSAL = ("rpc error: finish object stream: status: code = 1028 message = invalid request meta header: "
           "malformed request: V2 token is invalid at 2026-12-17 11:38:13 +0000 UTC, token iat 2026-12-17 11:38:33 +0000 UTC")
OID = "7Ry6EZ6dbF9WdvSESHhKbmmmvmSxRcj6NzvoXYRXbvqa"

# Stand-in neofs-cli: logs each call; `object search` returns nothing (empty container); `object put` fails
# with $FAKE_PUT_ERROR for the first $FAKE_FAILS puts, then prints an OID.
FAKE = r'''#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *"object search"*) exit 0 ;;
  *"object put"*)
    n=$(cat "$FAKE_COUNT" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$FAKE_COUNT"
    if [ "$n" -le "$FAKE_FAILS" ]; then echo "$FAKE_PUT_ERROR" >&2; exit 1; fi
    echo "[file] Object successfully stored"; echo "  OID: %s"; exit 0 ;;
  *"object delete"*) exit 0 ;;
esac
exit 0
''' % OID


class Retry(unittest.TestCase):
    def run_deploy(self, fails, error=REFUSAL, extra=()):
        t = pathlib.Path(tempfile.mkdtemp())
        (t / "bin").mkdir(); fake = t / "bin" / "neofs-cli"; fake.write_text(FAKE); fake.chmod(0o755)
        site = t / "site"; site.mkdir()
        for name in ("index.html", "app.js", "style.css"):
            (site / name).write_text(name)
        cfg = t / "unlock.yml"; cfg.write_text("wallet: x\n")
        env = {**os.environ, "PATH": f"{t / 'bin'}:{os.environ['PATH']}", "NEOFS_RETRY_DELAY": "0",
               "FAKE_LOG": str(t / "log"), "FAKE_COUNT": str(t / "count"), "FAKE_FAILS": str(fails),
               "FAKE_PUT_ERROR": error}
        p = subprocess.run(["bash", str(SCRIPT), "--cid", "CID", "--site", "demo", "--dir", str(site),
                            "--config", str(cfg), "--address", "Nabc", *extra],
                           env=env, capture_output=True, text=True)
        log = (t / "log").read_text().splitlines() if (t / "log").exists() else []
        puts = [l for l in log if l.startswith("-c") and "object put" in l]
        nodes = [l.split(" -r ", 1)[1].split()[0] for l in puts]
        return p, nodes, log

    def test_one_refusal_moves_to_next_node_and_stays(self):
        p, nodes, log = self.run_deploy(fails=1)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(nodes, ["grpcs://st1.t5.fs.neo.org:8082"] + ["grpcs://st2.t5.fs.neo.org:8082"] * 3)
        self.assertIn("refused the session token", p.stderr)
        self.assertIn("retry 1 of 2", p.stderr)
        # The cleanup after the upload also uses the node that worked.
        later = [l for l in log if "object search" in l][-1]
        self.assertIn("st2.t5.fs.neo.org", later)

    def test_two_refusals_then_success(self):
        p, nodes, _ = self.run_deploy(fails=2)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(nodes[:3], ["grpcs://st1.t5.fs.neo.org:8082", "grpcs://st2.t5.fs.neo.org:8082",
                                     "grpcs://st3.t5.fs.neo.org:8082"])

    def test_three_refusals_fail_and_keep_old_deploy(self):
        p, nodes, log = self.run_deploy(fails=3)
        self.assertEqual(p.returncode, 1)
        self.assertEqual(len(nodes), 3)
        self.assertIn("old deploy left in place", p.stderr)
        self.assertFalse([l for l in log if "object delete" in l])

    def test_other_errors_are_not_retried(self):
        p, nodes, _ = self.run_deploy(fails=1, error="rpc error: status: code = 2048 message = access to object operation denied")
        self.assertEqual(p.returncode, 1)
        self.assertEqual(len(nodes), 1)
        self.assertNotIn("refused the session token", p.stderr)

    def test_custom_node_retries_the_same_node(self):
        p, nodes, _ = self.run_deploy(fails=1, extra=("--rpc", "grpcs://my-node.example:8082"))
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(set(nodes), {"grpcs://my-node.example:8082"})

    def test_st4_wraps_to_st1(self):
        p, nodes, _ = self.run_deploy(fails=1, extra=("--rpc", "grpcs://st4.t5.fs.neo.org:8082"))
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(nodes[:2], ["grpcs://st4.t5.fs.neo.org:8082", "grpcs://st1.t5.fs.neo.org:8082"])


if __name__ == "__main__":
    unittest.main()
