#!/usr/bin/env python3
"""Offline tests for scripts/check_huyao_live.py with stand-in nodes: past the fork, only a node whose state the state validators confirm passes (G207, G209).

  python3 scripts/tests/test_check_huyao_live.py
"""
import contextlib, io, pathlib, sys, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import check_huyao_live as c

NET, AT = 860833102, 15_990_000


def node(height, valid, huyao=True, net=NET):
    """valid = its validatedrootindex (None: no StateService); "tip" = one block behind its own root."""
    def answer(method, params):
        if method == "getversion": return {"useragent": "/x/", "protocol": {"network": net, "hardforks": [{"name": "HF_Huyao", "blockheight": AT}] if huyao else []}}
        if method == "getblockcount": return height + 1
        if method == "getstateheight":
            if valid is None: raise RuntimeError("Method not found")
            return {"localrootindex": height, "validatedrootindex": height - 1 if valid == "tip" else valid}
        return {"state": "HALT", "gasconsumed": "1", "stack": [{"value": "1"}]}
    return answer


class T(unittest.TestCase):
    def check(self, args, nodes):
        def rpc(u, m, p):
            if u not in nodes: raise OSError("refused")
            return nodes[u](m, p)
        c.rpc = rpc
        out = io.StringIO()
        with contextlib.redirect_stdout(out): rc = c.main(args)
        return rc, out.getvalue()

    def test_good_node_passes(self):
        rc, out = self.check(["a"], {"a": node(AT + 90, "tip")}); self.assertEqual(rc, 0, out); self.assertIn("state confirmed: a", out)

    def test_late_upgrade_or_other_build_is_caught_without_a_reference_node(self):
        # its validated index stopped at the fork (late upgrade) or at the first tx priced differently (G209)
        rc, out = self.check(["a", "late", "stuck"], {"a": node(AT + 90, "tip"), "late": node(AT + 90, AT - 1), "stuck": node(AT - 50, "tip")})
        self.assertEqual(rc, 2, out); self.assertIn("STATE NOT CONFIRMED: late", out); self.assertIn("NOT PROVEN: stuck", out)
        rc, out = self.check(["g209"], {"g209": node(AT + 900, AT + 500)}); self.assertEqual(rc, 2, out)

    def test_own_late_nodes_dont_vouch_for_each_other(self):
        late = {"a": node(AT + 90, AT - 1), "b": node(AT + 90, AT - 1)}
        self.assertEqual(self.check(["a"], late)[0], 2)
        rc, out = self.check(["a", "b"], late); self.assertEqual(rc, 2); self.assertIn("state validators may have stopped signing", out)

    def test_not_proven_is_not_a_pass(self):
        for name, args, nodes in (("no getstateheight", ["a"], {"a": node(AT + 90, None)}), ("unreachable", ["gone"], {}),
                                  ("just past", ["a"], {"a": node(AT + 2, "tip")}), ("other network", ["a"], {"a": node(5, "tip", net=1)})):
            rc, out = self.check(args, nodes); self.assertEqual(rc, 3, f"{name}: {out}")

    def test_not_upgraded_past_the_fork(self):
        self.assertEqual(self.check(["old"], {"old": node(AT + 90, AT - 1, huyao=False)})[0], 2)

    def test_before_the_fork(self):
        rc, out = self.check(["a", "old"], {"a": node(AT - 5, "tip"), "old": node(AT - 5, "tip", huyao=False)})
        self.assertEqual(rc, 3, out); self.assertIn("says nothing yet", out); self.assertIn("NOT UPGRADED", out)
        self.assertEqual(self.check(["a"], {"a": node(AT - 5, "tip")})[0], 0)


if __name__ == "__main__":
    unittest.main()
