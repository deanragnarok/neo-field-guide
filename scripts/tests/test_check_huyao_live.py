#!/usr/bin/env python3
"""Offline tests for scripts/check_huyao_live.py with stand-in nodes: past the fork, only a compared node passes (G207).

  python3 scripts/tests/test_check_huyao_live.py
"""
import contextlib, io, pathlib, sys, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import check_huyao_live as c

NET, AT = 860833102, 15_990_000


def node(height, root, huyao=True, net=NET):
    def answer(method, params):
        if method == "getversion": return {"useragent": "/x/", "protocol": {"network": net, "hardforks": [{"name": "HF_Huyao", "blockheight": AT}] if huyao else []}}
        if method == "getblockcount": return height + 1
        if method == "getstateroot":
            if root is None: raise RuntimeError("Method not found")
            if params[0] > height: raise RuntimeError("Unknown state root")
            return {"roothash": root if params[0] >= AT else "0xbefore"}
        return {"state": "HALT", "gasconsumed": "1", "stack": [{"value": "1"}]}
    return answer


class T(unittest.TestCase):
    def check(self, args, nodes, refs=("ref",)):
        nodes = {"ref": node(AT + 100, "0xgood"), **nodes}
        def rpc(u, m, p):
            if u not in nodes: raise OSError("refused")
            return nodes[u](m, p)
        c.rpc, c.REFS = rpc, {NET: list(refs)}
        out = io.StringIO()
        with contextlib.redirect_stdout(out): rc = c.main(args)
        return rc, out.getvalue()

    def test_good_node_passes(self):
        rc, out = self.check(["a"], {"a": node(AT + 90, "0xgood")}); self.assertEqual(rc, 0, out); self.assertIn("agrees with ref", out)

    def test_late_upgrade_is_caught_even_with_a_node_stuck_before_the_fork(self):
        rc, out = self.check(["a", "late", "stuck"], {"a": node(AT + 90, "0xgood"), "late": node(AT + 90, "0xbad"), "stuck": node(AT - 50, "0xgood")})
        self.assertEqual(rc, 2, out); self.assertIn("STATE DIFFERS: late", out); self.assertIn("NOT PROVEN: stuck", out)

    def test_own_late_nodes_dont_vouch_for_each_other(self):
        late = {"a": node(AT + 90, "0xbad"), "b": node(AT + 90, "0xbad")}
        self.assertEqual(self.check(["a"], late)[0], 2); self.assertEqual(self.check(["a", "b"], late)[0], 2)

    def test_not_proven_is_not_a_pass(self):
        for name, args, nodes, refs in (("no getstateroot", ["a"], {"a": node(AT + 90, None)}, ("ref",)), ("unreachable", ["gone"], {}, ("ref",)),
                                        ("no reference", ["a"], {"a": node(AT + 90, "0xgood")}, ("gone",)), ("just past", ["a"], {"a": node(AT + 2, "0xgood")}, ("ref",)),
                                        ("other network", ["a"], {"a": node(5, "0x1", net=1)}, ("ref",))):
            rc, out = self.check(args, nodes, refs); self.assertEqual(rc, 3, f"{name}: {out}")

    def test_not_upgraded_past_the_fork(self):
        self.assertEqual(self.check(["old"], {"old": node(AT + 90, "0xbad", huyao=False)})[0], 2)

    def test_before_the_fork(self):
        rc, out = self.check(["a", "old"], {"ref": node(AT - 5, "0xgood"), "a": node(AT - 5, "0xgood"), "old": node(AT - 5, "0xgood", huyao=False)})
        self.assertEqual(rc, 3, out); self.assertIn("says nothing yet", out); self.assertIn("NOT UPGRADED", out)
        self.assertEqual(self.check(["a"], {"ref": node(AT - 5, "0xgood"), "a": node(AT - 5, "0xgood")})[0], 0)


if __name__ == "__main__":
    unittest.main()
