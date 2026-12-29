#!/usr/bin/env python3
"""Tests for the scripts/review_*.py security checks.

  python3 scripts/tests/test_review.py

Each rule has a flawed snippet it must catch and a fixed one it must pass, mostly taken from the incidents in
knowledge/security-review.md. The last test is the gate: every template under templates/ has no unsilenced
high or medium finding.
"""
import json
import pathlib, sys, tempfile, textwrap, unittest

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(HERE.parent))
import review  # noqa: E402
import review_n3, review_neox, review_sends, review_web  # noqa: E402
from review_lib import apply_suppressions  # noqa: E402


def run(checker, files):
    """files: {relative path: content} → list of (rule, severity, relpath, line), silenced ones removed."""
    with tempfile.TemporaryDirectory() as d:
        root = pathlib.Path(d)
        for rel, txt in files.items():
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(textwrap.dedent(txt))
        out = apply_suppressions(list(checker.check([str(root)])))
        return [(f.rule, f.severity, str(pathlib.Path(f.path).relative_to(root)), f.line) for f in out if not f.suppressed]


def rules(found):
    return sorted({r for r, *_ in found})


CS_HEAD = "using Neo.SmartContract.Framework;\nusing Neo.SmartContract.Framework.Native;\nusing Neo.SmartContract.Framework.Services;\n"


class N3Contracts(unittest.TestCase):
    def test_verify_owner_witness_cs(self):
        # The n3-dapp-nep17 flaw (2026-12-07) and the one this review found in n3-csharp-nep11.
        bad = CS_HEAD + """
            public class T : SmartContract {
                [Safe]
                public static bool Verify() => Runtime.CheckWitness(GetOwner());
                public static UInt160 GetOwner() => (UInt160)Storage.Get(new byte[]{0xff});
            }"""
        self.assertIn("N3-VERIFY-WITNESS", rules(run(review_n3, {"T.cs": bad})))
        good = bad.replace("[Safe]\n                public static bool Verify() => Runtime.CheckWitness(GetOwner());", "")
        self.assertNotIn("N3-VERIFY-WITNESS", rules(run(review_n3, {"T.cs": good})))

    def test_verify_comment_is_not_code(self):
        txt = CS_HEAD + "public class T : SmartContract {\n  // No `Verify()`: public static bool Verify() => Runtime.CheckWitness(o);\n}"
        self.assertEqual(run(review_n3, {"T.cs": txt}), [])

    def test_verify_go_and_java(self):
        go = """
            package c
            import "github.com/nspcc-dev/neo-go/pkg/interop/runtime"
            func Verify() bool { return runtime.CheckWitness(owner) }
            """
        self.assertIn("N3-VERIFY-WITNESS", rules(run(review_n3, {"c.go": go})))
        java = """import io.neow3j.devpack.Runtime;
            public class C {
                @OnVerification
                public static boolean check() { return Runtime.checkWitness(owner()); }
            }"""
        self.assertIn("N3-VERIFY-WITNESS", rules(run(review_n3, {"C.java": java})))

    def test_payment_caller(self):
        bad = """
            package c
            import "github.com/nspcc-dev/neo-go/pkg/interop/storage"
            func OnNEP17Payment(from interop.Hash160, amount int, data any) {
                storage.Put(storage.GetContext(), from, amount)
            }
            func Out() { if !gas.Transfer(a, b, 1, nil) { panic("x") } }
            """
        self.assertIn("N3-PAYMENT-CALLER", rules(run(review_n3, {"c.go": bad})))
        good = bad.replace("{\n                storage.Put", "{\n                if !runtime.GetCallingScriptHash().Equals(gas.Hash) { panic(\"only GAS\") }\n                storage.Put")
        self.assertNotIn("N3-PAYMENT-CALLER", rules(run(review_n3, {"c.go": good})))

    def test_payment_that_always_aborts_is_fine(self):
        py = """from boa3.sc.utils import abort
            @public(name="onNEP17Payment")
            def on_nep17_payment(from_address, amount, data):
                abort()
            """
        self.assertEqual(rules(run(review_n3, {"t.py": py})), [])

    def test_locked_funds(self):
        # templates/n3-java-starter before the security review: accepted GAS, had no way to send it anywhere.
        java = """import io.neow3j.devpack.Runtime;
            public class C {
                @OnNEP17Payment
                public static void onPayment(Hash160 from, int amount, Object data) {
                    if (!Runtime.getCallingScriptHash().equals(new GasToken().getHash())) Helper.abort("only GAS");
                }
            }"""
        self.assertIn("N3-LOCKED-FUNDS", rules(run(review_n3, {"C.java": java})))
        fixed = java.replace("    }\n            }", "    }\n                public static void withdraw(Hash160 to, int a) {\n"
                             "                    if (!Runtime.checkWitness(owner())) Helper.abort(\"x\");\n"
                             "                    if (!new GasToken().transfer(Runtime.getExecutingScriptHash(), to, a, null)) Helper.abort(\"y\");\n"
                             "                }\n            }")
        self.assertNotIn("N3-LOCKED-FUNDS", rules(run(review_n3, {"C.java": fixed})))

    def test_oracle_callback(self):
        bad = CS_HEAD + """
            public class T : SmartContract {
                public static void Ask() { Oracle.Request("https://x", "$.p", "onOracleResponse", null, 1_0000_0000); }
                public static void OnOracleResponse(string url, object d, OracleResponseCode code, string result) {
                    ExecutionEngine.Assert(Runtime.CheckWitness(Owner()));
                    Storage.Put(Storage.CurrentContext, "p", result);
                }
            }"""
        r = rules(run(review_n3, {"T.cs": bad}))
        self.assertIn("N3-ORACLE-CALLER", r)
        self.assertIn("N3-ORACLE-WITNESS", r)   # G74
        good = bad.replace("ExecutionEngine.Assert(Runtime.CheckWitness(Owner()));",
                           "ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, \"only oracle\");")
        r = rules(run(review_n3, {"T.cs": good}))
        self.assertNotIn("N3-ORACLE-CALLER", r)
        self.assertNotIn("N3-ORACLE-WITNESS", r)

    def test_transfer_result(self):
        bad = CS_HEAD + "public class T : SmartContract {\n public static void Pay(UInt160 to) {\n  ExecutionEngine.Assert(Runtime.CheckWitness(to));\n  GAS.Transfer(Runtime.ExecutingScriptHash, to, 1, null);\n }\n}"
        self.assertIn("N3-TRANSFER-RESULT", rules(run(review_n3, {"T.cs": bad})))
        good = bad.replace("  GAS.Transfer(", "  ExecutionEngine.Assert(GAS.Transfer(").replace("1, null);", "1, null));")
        self.assertNotIn("N3-TRANSFER-RESULT", rules(run(review_n3, {"T.cs": good})))

    def test_pull_from_self_red4sec_nbn01(self):
        # Red4Sec NeoVM bridge audit NBN-01 (2024): deposit() took `from` and called GAS.transfer(from, …) without
        # checking it; from = the bridge's own hash passed GAS's witness check.
        bad = """
            package b
            import "github.com/nspcc-dev/neo-go/pkg/interop/native/gas"
            func Deposit(from interop.Hash160, to []byte, amount int) {
                if !gas.Transfer(from, runtime.GetExecutingScriptHash(), amount, nil) { panic("fee") }
            }
            """
        self.assertIn("N3-PULL-FROM-SELF", rules(run(review_n3, {"b.go": bad})))
        good = bad.replace("{\n                if !gas", "{\n                if !runtime.CheckWitness(from) { panic(\"no witness\") }\n                if !gas")
        self.assertNotIn("N3-PULL-FROM-SELF", rules(run(review_n3, {"b.go": good})))

    def test_update_without_auth_and_helper_guard(self):
        bad = CS_HEAD + "public class T : SmartContract {\n public static void Update(ByteString n, string m) { ContractManagement.Update(n, m); }\n}"
        self.assertIn("N3-UPDATE-AUTH", rules(run(review_n3, {"T.cs": bad})))
        helper = bad.replace("{ ContractManagement", "{ CheckCommittee(); ContractManagement")
        r = rules(run(review_n3, {"T.cs": helper}))
        self.assertNotIn("N3-UPDATE-AUTH", r)
        self.assertIn("N3-UPDATE-TRUST", r)

    def test_owner_burn(self):
        bad = CS_HEAD + """public class T : SmartContract {
              public static void Burn(UInt160 account, BigInteger amount) {
                if (!IsOwner()) throw new System.Exception("No Authorization!");
                Nep17Token.Burn(account, amount);
              }
            }"""
        self.assertIn("N3-OWNER-BURN", rules(run(review_n3, {"T.cs": bad})))
        good = bad.replace("if (!IsOwner())", "if (!Runtime.CheckWitness(account))")
        self.assertNotIn("N3-OWNER-BURN", rules(run(review_n3, {"T.cs": good})))

    def test_sender_auth(self):
        bad = CS_HEAD + "public class T : SmartContract {\n public static void Set(int v) {\n  ExecutionEngine.Assert(Runtime.Transaction.Sender == GetOwner());\n }\n}"
        self.assertIn("N3-SENDER-AUTH", rules(run(review_n3, {"T.cs": bad})))
        deploy = CS_HEAD + "public class T : SmartContract {\n public static void _deploy(object d, bool u) {\n  if (Runtime.Transaction.Sender == null) return;\n }\n}"
        self.assertNotIn("N3-SENDER-AUTH", rules(run(review_n3, {"T.cs": deploy})))

    def test_strlen(self):
        # G98: what strLen counts changed at Huyao
        for name, src in {
            "T.cs": CS_HEAD + "public class T : SmartContract {\n public static void SetName(string n) { ExecutionEngine.Assert(StdLib.StrLen(n) <= 20); }\n}",
            "E.cs": CS_HEAD + "public class T : SmartContract {\n public static void SetName(ByteString n) { ExecutionEngine.Assert(n.TextElementCount() <= 20); }\n}",
            "t.go": 'package t\nimport "github.com/nspcc-dev/neo-go/pkg/interop/native/std"\nfunc SetName(n string) {\n\tif std.StrLen(n) > 20 { panic("long") }\n}\n',
            "t.py": "from boa3.sc.compiletime import public\n@public\ndef set_name(n: str):\n    assert StdLib.str_len(n) <= 20\n",
            "l.py": "from boa3.sc.compiletime import public\n@public\ndef set_name(n: str):\n    assert len(n) <= 20\n",
            "T.java": "import io.neow3j.devpack.contracts.StdLib;\npublic class T {\n  public static void setName(String n) { if (new StdLib().strLen(n) > 20) Helper.abort(); }\n}",
        }.items():
            self.assertIn("N3-STRLEN", rules(run(review_n3, {name: src})), name)
        ok = CS_HEAD + "public class T : SmartContract {\n // StdLib.StrLen(n) isn't used\n public static void SetName(string n) { ExecutionEngine.Assert(n.Length <= 20); }\n}"
        self.assertNotIn("N3-STRLEN", rules(run(review_n3, {"T.cs": ok})))
        ok = "from boa3.sc.compiletime import public\n@public\ndef f(n: str, h: UInt160):\n    assert len(h) == 20\n    assert len(to_bytes(n)) <= 80\n"
        self.assertNotIn("N3-STRLEN", rules(run(review_n3, {"t.py": ok})))

    def test_oracle_host(self):
        # G212: a host that refuses the oracle nodes
        t = CS_HEAD + 'public class T : SmartContract {\n const string Url = "https://%s/api/v3/ticker/price?symbol=NEOUSDT";\n public static void Ask() { ExecutionEngine.Assert(Runtime.CheckWitness(Owner)); Oracle.Request(Url, "$.price", "cb", null, 100000000); }\n}'
        self.assertIn("N3-ORACLE-HOST", rules(run(review_n3, {"T.cs": t % "api.binance.com"})))
        self.assertNotIn("N3-ORACLE-HOST", rules(run(review_n3, {"T.cs": t % "data-api.binance.vision"})))
        self.assertNotIn("N3-ORACLE-HOST", rules(run(review_n3, {"T.cs": CS_HEAD + "// oracle: not https://api.binance.com\npublic class T : SmartContract { }"})))

    def test_sig_check(self):
        # G211: signatures checked in the contract are malleable (high s accepted)
        for name, src in {
            "T.cs": CS_HEAD + "public class T : SmartContract {\n public static void Redeem(ByteString h, ByteString sig) { var k = CryptoLib.RecoverSecp256K1(h, sig); ExecutionEngine.Assert(k != null); }\n}",
            "V.cs": CS_HEAD + "public class T : SmartContract {\n public static void Redeem(ByteString m, ECPoint k, ByteString sig) { ExecutionEngine.Assert(CryptoLib.VerifyWithECDsa(m, k, sig, NamedCurveHash.secp256r1SHA256)); }\n}",
            "t.go": 'package t\nimport "github.com/nspcc-dev/neo-go/pkg/interop/native/crypto"\nfunc Redeem(h, sig []byte) {\n\tif crypto.RecoverSecp256K1(h, sig) == nil { panic("bad") }\n}\n',
            "T.java": "import io.neow3j.devpack.contracts.CryptoLib;\npublic class T {\n  public static void redeem(ByteString h, ByteString s) { if (new CryptoLib().recoverSecp256K1(h, s) == null) Helper.abort(); }\n}",
        }.items():
            self.assertIn("N3-SIG-CHECK", rules(run(review_n3, {name: src})), name)
        ok = CS_HEAD + "public class T : SmartContract {\n public static void Redeem(UInt160 a) { ExecutionEngine.Assert(Runtime.CheckWitness(a)); }\n}"
        self.assertNotIn("N3-SIG-CHECK", rules(run(review_n3, {"T.cs": ok})))
        decl = CS_HEAD + "public static class CryptoLib {\n public static extern ByteString? RecoverSecp256K1(ByteString messageHash, ByteString signature);\n}"
        self.assertNotIn("N3-SIG-CHECK", rules(run(review_n3, {"C.cs": decl})))

    def test_testrun_detect(self):
        # G214: both fees are 0 in a test run, so a contract that reads them can tell
        for name, src in {
            "T.cs": CS_HEAD + "public class T : SmartContract {\n public static bool A() => Runtime.Transaction.SystemFee == 0;\n}",
            "t.go": 'package t\nimport "github.com/nspcc-dev/neo-go/pkg/interop/runtime"\nfunc A() bool {\n\treturn runtime.GetScriptContainer().SysFee == 0\n}\n',
            "T.java": "import io.neow3j.devpack.Runtime;\npublic class T {\n  public static boolean a() { return ((Transaction) Runtime.getScriptContainer()).systemFee == 0; }\n}",
            "t.py": "from boa3.sc.compiletime import public\nfrom boa3.sc import runtime\n@public\ndef a() -> bool:\n    tx = runtime.script_container\n    return tx.system_fee == 0\n",
        }.items():
            self.assertIn("N3-TESTRUN-DETECT", rules(run(review_n3, {name: src})), name)
        for body in ("var t = Runtime.Transaction; return t.SystemFee == 0;", "return ((Transaction)Runtime.ScriptContainer).SystemFee == 0;"):
            src = CS_HEAD + "public class T : SmartContract {\n public static bool A() { " + body + " }\n}"
            self.assertIn("N3-TESTRUN-DETECT", rules(run(review_n3, {"T.cs": src})), body)
        gas = CS_HEAD + "public class T : SmartContract {\n public static bool A() => Runtime.GasLeft > 1500000000;\n}"
        self.assertEqual([("N3-TESTRUN-DETECT", "info")], [f[:2] for f in run(review_n3, {"T.cs": gas})])
        ok = CS_HEAD + "public class T : SmartContract {\n public static UInt160 A() => Runtime.Transaction.Sender;\n}"
        self.assertNotIn("N3-TESTRUN-DETECT", rules(run(review_n3, {"T.cs": ok})))

    def test_devpack_old(self):
        # G213: nccs before 3.11.6 compiles some C# to wrong results without an error
        tool = '{"version": 1, "isRoot": true, "tools": {"neo.compiler.csharp": {"version": "%s", "commands": ["nccs"]}}}'
        ref = '<Project Sdk="Microsoft.NET.Sdk">\n<ItemGroup>\n<PackageReference Include="Neo.SmartContract.Framework" Version="%s" />\n</ItemGroup>\n</Project>'
        nested = '<Project>\n<PackageReference Include="Neo.SmartContract.Framework">\n<Version>%s</Version>\n</PackageReference>\n</Project>'
        central = '<Project>\n<PackageVersion Include="Neo.SmartContract.Framework" Version="%s" />\n</Project>'
        for name, src in {".config/dotnet-tools.json": tool, "T.csproj": ref, "N.csproj": nested, "Directory.Packages.props": central}.items():
            for old in ("3.11.3", "3.9.1"):
                self.assertEqual([("N3-DEVPACK-OLD", "medium")], [f[:2] for f in run(review_n3, {name: src % old})], (name, old))
            for ok in ("3.11.6", "3.12.0", "4.0.0"):
                self.assertEqual([], run(review_n3, {name: src % ok}), (name, ok))
        other = '<Project>\n<PackageReference Include="Neo.Network.RPC.RpcClient" Version="3.11.3" />\n</Project>'
        self.assertEqual([], run(review_n3, {"Client.csproj": other}))   # an off-chain client compiles no contract
        self.assertEqual([], run(review_n3, {"C.csproj": "<Project>\n<!-- " + (ref % "3.11.3") + " -->\n</Project>"}))

    def test_devpack_version_forms(self):
        def got(files):
            return [f[:2] for f in run(review_n3, files)]
        ref = '<Project>\n<PropertyGroup><X>1</X>%s</PropertyGroup>\n<PackageReference %s />\n</Project>'
        inc = 'Include="Neo.SmartContract.Framework" '
        old, hand = [("N3-DEVPACK-OLD", "medium")], [("N3-DEVPACK-OLD", "info")]
        self.assertEqual(old, got({"T.csproj": ref % ("", 'Version="3.11.3" ' + inc)}))              # Version first
        var = inc + 'Version="$(NeoVersion)"'
        self.assertEqual(old, got({"T.csproj": ref % ("<NeoVersion>3.11.3</NeoVersion>", var)}))      # property, same file
        self.assertEqual([], got({"T.csproj": ref % ("<NeoVersion>3.11.6</NeoVersion>", var)}))
        shared = "<Project><PropertyGroup><NeoVersion>%s</NeoVersion></PropertyGroup></Project>"
        self.assertEqual(old, got({"Directory.Build.props": shared % "3.10.2", "src/T.csproj": ref % ("", var)}))
        self.assertEqual([], got({"Directory.Build.props": shared % "3.11.6", "src/T.csproj": ref % ("", var)}))
        self.assertEqual(hand, got({"T.csproj": ref % ("", var)}))                                   # set nowhere we can see
        self.assertEqual(hand, got({"T.csproj": ref % ("", inc + 'Version="3.11.*"')}))
        self.assertEqual(old, got({"T.csproj": ref % ("", inc + 'Version="3.10.*"')}))
        self.assertEqual([], got({"T.csproj": ref % ("", inc + 'Version="3.12.*"')}))
        self.assertEqual([], got({"T.csproj": ref % ("", inc)}))                                     # central versions

    def test_devpack_nef(self):
        for compiler, want in {"Neo.Compiler.CSharp 3.11.3+9cc6a85": ["N3-DEVPACK-OLD"], "Neo.Compiler.CSharp 3.11.6+716ae20": [],
                               "neo-go-0.124.0": []}.items():
            nef = "NEF3" + compiler.ljust(64, "\0") + "\0" * 8
            self.assertEqual(want, rules(run(review_n3, {"c.nef": nef})), compiler)

    def test_temporary_storage(self):
        for name, src in {
            "T.cs": CS_HEAD + "public class T : SmartContract {\n public static void Put(ByteString k, ByteString v) { TemporaryStorage.Put(k, v, Runtime.Time + 60000); }\n}",
            "t.go": 'package t\nimport "github.com/nspcc-dev/neo-go/pkg/interop/native/tempstorage"\nfunc Put(k, v []byte) {\n\ttempstorage.Put(k, v, 1)\n}\n',
            "T.java": "import io.neow3j.devpack.contracts.TemporaryStorage;\npublic class T {\n  public static void put(ByteString k, ByteString v) { new TemporaryStorage().put(k, v, 1); }\n}",
        }.items():
            self.assertIn("N3-TEMP-STORAGE", rules(run(review_n3, {name: src})), name)
        ok = CS_HEAD + "public class T : SmartContract {\n public static void Put(ByteString k, ByteString v) { ExecutionEngine.Assert(Runtime.CheckWitness(Owner)); Storage.Put(k, v); }\n}"
        self.assertNotIn("N3-TEMP-STORAGE", rules(run(review_n3, {"T.cs": ok})))

    def test_deploy_mint(self):
        # G199: NeoGo's transfer log leaves out what a contract emits in its deploy block
        cases = {
            "T.cs": CS_HEAD + "public class T : Nep17Token {\n public static void _deploy(object data, bool update) {\n"
                    "  if (update) return;\n  Mint(Owner, 100);\n }\n}",
            "t.go": 'package t\nimport "github.com/nspcc-dev/neo-go/pkg/interop/runtime"\n'
                    'func _deploy(data any, isUpdate bool) {\n\truntime.Notify("Transfer", nil, runtime.GetScriptContainer().Sender, 100)\n}\n',
            "t.py": "from boa3.sc.compiletime import public\n@public\ndef _deploy(data: Any, update: bool):\n    if not update:\n        on_transfer(None, owner, 100)\n",
            "T.java": "import io.neow3j.devpack.annotations.OnDeployment;\npublic class T {\n  @OnDeployment\n  public static void deploy(Object data, boolean update) {\n"
                      "    onTransfer.fire(null, owner, 100);\n  }\n}",
        }
        for name, src in cases.items():
            self.assertIn("N3-DEPLOY-MINT", rules(run(review_n3, {name: src})), name)
        ok = CS_HEAD + "public class T : Nep17Token {\n public static void _deploy(object data, bool update) {\n"\
             "  Storage.Put(Storage.CurrentContext, \"o\", (UInt160)data);\n }\n public static void Mint(UInt160 to) { }\n}"
        self.assertNotIn("N3-DEPLOY-MINT", rules(run(review_n3, {"T.cs": ok})))

    def test_random_permissions_manifest(self):
        cs = CS_HEAD + '[ContractPermission(Permission.Any, Method.Any)]\npublic class T : SmartContract {\n public static BigInteger Roll() => Runtime.GetRandom() % 6;\n}'
        r = rules(run(review_n3, {"T.cs": cs}))
        self.assertIn("N3-RANDOM", r)
        self.assertIn("N3-PERMISSION-ANY", r)
        # a block or tx hash as entropy (G164)
        for expr in ("(BigInteger)Ledger.CurrentHash % 6", "(BigInteger)CryptoLib.Sha256(Runtime.Transaction.Hash) % 6",
                     "new BigInteger(Ledger.GetBlock(Ledger.CurrentIndex).Hash) % 6"):
            src = CS_HEAD + f"public class T : SmartContract {{\n public static BigInteger Roll() => {expr};\n}}"
            self.assertIn("N3-HASH-RANDOM", rules(run(review_n3, {"T.cs": src})), expr)
        ok = CS_HEAD + "public class T : SmartContract {\n public static UInt256 Last() => Ledger.CurrentHash;\n}"
        self.assertNotIn("N3-HASH-RANDOM", rules(run(review_n3, {"T.cs": ok})))
        man = '{"name":"X","abi":{"methods":[{"name":"verify"}]},"permissions":[{"contract":"*","methods":"*"}]}'
        r = rules(run(review_n3, {"X.manifest.json": man}))
        self.assertEqual(r, ["N3-PERMISSION-ANY", "N3-VERIFY"])
        yml = "name: X\npermissions:\n  - methods: '*'\n"
        self.assertIn("N3-PERMISSION-ANY", rules(run(review_n3, {"x.yml": yml})))
        self.assertEqual(run(review_n3, {"x.yml": "name: X\npermissions:\n  - hash: d2a4cff31913016155e38e474a2c06d08be276cf\n    methods: ['transfer']\n"}), [])

    def test_static_state_g21(self):
        # A pause flag in a static field resets on every call.
        bad = CS_HEAD + """
            public class T : SmartContract {
                private static bool paused;
                public static void Pause() { ExecutionEngine.Assert(Runtime.CheckWitness(Owner())); paused = true; }
                public static UInt160 Owner() => (UInt160)Storage.Get(new byte[]{0xff});
            }"""
        self.assertIn("N3-STATIC-STATE", rules(run(review_n3, {"T.cs": bad})))
        good = bad.replace("private static bool paused;", "private const byte Prefix_Paused = 0x10;").replace(
            "paused = true;", "Storage.Put(new byte[]{Prefix_Paused}, 1);")
        self.assertNotIn("N3-STATIC-STATE", rules(run(review_n3, {"T.cs": good})))
        readonly_ok = CS_HEAD + "public class T : SmartContract {\n  private static readonly BigInteger Max = 10;\n  public static BigInteger M() => Max;\n}"
        self.assertNotIn("N3-STATIC-STATE", rules(run(review_n3, {"T.cs": readonly_ok})))

    def test_write_after_transfer_r15_f5(self):
        bad = CS_HEAD + """
            public class T : SmartContract {
                public static void Withdraw(UInt160 m, BigInteger a) {
                    ExecutionEngine.Assert(Runtime.CheckWitness(m));
                    BigInteger b = (BigInteger)Storage.Get(m);
                    ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, m, a, null));
                    Storage.Put(m, b - a);
                }
            }"""
        self.assertIn("N3-WRITE-AFTER-TRANSFER", rules(run(review_n3, {"T.cs": bad})))
        good = bad.replace("""ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, m, a, null));
                    Storage.Put(m, b - a);""", """Storage.Put(m, b - a);
                    ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, m, a, null));""")
        self.assertNotIn("N3-WRITE-AFTER-TRANSFER", rules(run(review_n3, {"T.cs": good})))

    def test_reversed_hash_and_suppression(self):
        # The 0.9 GAS loss (2026-12-07): NeoFS 0x3c3f…5891 written as its reverse.
        f = {"config.json": '{"neofs": "0x91582378500ef63f8ce4761514f03e77844b3f3c"}'}
        self.assertEqual(rules(run(review_n3, f)), ["N3-REVERSED-HASH"])
        self.assertEqual(run(review_n3, {"config.json": '{"neofs": "0x3c3f4b84773ef0141576e48c3ff60e5078235891"}'}), [])
        ok = {"t.mjs": 'x = "0x91582378500ef63f8ce4761514f03e77844b3f3c"; // review-ok: N3-REVERSED-HASH test input\n'}
        self.assertEqual(run(review_sends, ok), [])
        no_reason = {"t.mjs": 'x = "0x91582378500ef63f8ce4761514f03e77844b3f3c"; // review-ok: N3-REVERSED-HASH\n'}
        self.assertEqual(rules(run(review_sends, no_reason)), ["N3-REVERSED-HASH"])   # a reason is required

    def test_transfer_throws_g187(self):
        # The pattern MainNet contract id 5 has (and scripts/probes/nep17-conform/UnsafeNep17): nccs 3.11.3 accepts it.
        cs = CS_HEAD + """
            public class T : SmartContract {
                public static bool Transfer(UInt160 from, UInt160 to, BigInteger amount, object data) {
                    if (amount < 0) throw new Exception("negative");
                    if (!Runtime.CheckWitness(from)) throw new Exception("No authorization.");
                    return true;
                }
            }"""
        self.assertIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"T.cs": cs})))
        cs_ok = cs.replace('throw new Exception("No authorization.")', "return false")
        self.assertNotIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"T.cs": cs_ok})))   # negative amount may throw
        cs_assert = cs.replace('if (!Runtime.CheckWitness(from)) throw new Exception("No authorization.");',
                               "ExecutionEngine.Assert(Runtime.CheckWitness(from));")
        self.assertIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"T.cs": cs_assert})))
        cs_bal = cs_ok.replace("return true;", 'if (BalanceOf(from) < amount) throw new Exception("low");\n return true;')
        self.assertIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"T.cs": cs_bal})))
        py = ("from boa3.sc.compiletime import public\nfrom boa3.sc import runtime\n"
              "@public\ndef transfer(from_address: UInt160, to_address: UInt160, amount: int, data: Any) -> bool:\n"
              "    assert amount >= 0\n    assert runtime.check_witness(from_address)\n    return True\n")
        self.assertIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"t.py": py})))
        go = ('package t\nimport "github.com/nspcc-dev/neo-go/pkg/interop/runtime"\n'
              "func Transfer(from, to interop.Hash160, amount int, data any) bool {\n"
              '\tif !runtime.CheckWitness(from) {\n\t\tpanic("no witness")\n\t}\n\treturn true\n}\n')
        self.assertIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"t.go": go})))
        go_ok = go.replace('panic("no witness")', "return false")
        self.assertNotIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"t.go": go_ok})))
        # A contract calling a token's transfer is not the token's own transfer (2 params, not flagged)
        caller = CS_HEAD + """
            public class T : SmartContract {
                public static void Pay(UInt160 to, BigInteger a) {
                    if (!Runtime.CheckWitness(to)) throw new Exception("auth");
                }
            }"""
        self.assertNotIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"T.cs": caller})))
        # The templates' Python token returns false (templates/n3-python-nep17/mytoken.py)
        tpl = (REPO / "templates/n3-python-nep17/mytoken.py").read_text()
        self.assertNotIn("N3-TRANSFER-THROWS", rules(run(review_n3, {"mytoken.py": tpl})))

    def test_batch_payout_g189(self):
        # scripts/probes/batch-payout: one receiver whose onNEP17Payment throws/asserts FAULTs a batch, even in try/catch.
        cs = CS_HEAD + """
            public class B : SmartContract {
                public static void PayAll(UInt160[] to, BigInteger amount) {
                    foreach (UInt160 t in to)
                    {
                        try { GAS.Transfer(Runtime.ExecutingScriptHash, t, amount, null); } catch { }
                    }
                }
                public static bool Withdraw(UInt160 user) {
                    if (!Runtime.CheckWitness(user)) return false;
                    return GAS.Transfer(Runtime.ExecutingScriptHash, user, 1, null);
                }
            }"""
        found = run(review_n3, {"B.cs": cs})
        self.assertEqual(1, rules(found).count("N3-BATCH-PAYOUT"))   # the loop, not the pull withdraw
        one_line = cs.replace("foreach (UInt160 t in to)\n                    {\n                        try { GAS.Transfer(Runtime.ExecutingScriptHash, t, amount, null); } catch { }\n                    }",
                              "for (int i = 0; i < to.Length; i++) GAS.Transfer(Runtime.ExecutingScriptHash, to[i], amount, null);")
        self.assertNotEqual(one_line, cs)
        self.assertIn("N3-BATCH-PAYOUT", rules(run(review_n3, {"B.cs": one_line})))
        no_transfer = cs.replace("try { GAS.Transfer(Runtime.ExecutingScriptHash, t, amount, null); } catch { }", "Credit(t, amount);")
        self.assertNotIn("N3-BATCH-PAYOUT", rules(run(review_n3, {"B.cs": no_transfer})))
        go = ('package b\nimport "github.com/nspcc-dev/neo-go/pkg/interop/native/gas"\n'
              "func PayAll(to []interop.Hash160, amount int) {\n\tfor _, t := range to {\n"
              "\t\tgas.Transfer(runtime.GetExecutingScriptHash(), t, amount, nil)\n\t}\n}\n")
        self.assertIn("N3-BATCH-PAYOUT", rules(run(review_n3, {"b.go": go})))
        py = ("from boa3.sc.compiletime import public\nfrom boa3.sc.contracts import GasToken\n"
              "@public\ndef pay_all(to: list, amount: int):\n    for t in to:\n"
              "        GasToken.transfer(runtime.executing_script_hash, t, amount, None)\n    return\n")
        self.assertIn("N3-BATCH-PAYOUT", rules(run(review_n3, {"b.py": py})))

    def test_nep_manifest_g187(self):
        import json
        def man(safe=True, std=("NEP-17",), ev=("Hash160", "Hash160", "Integer")):
            ms = [{"name": n, "parameters": [{"name": "a", "type": "Hash160"}] * k, "returntype": "Integer", "safe": safe, "offset": 0}
                  for n, k in (("symbol", 0), ("decimals", 0), ("totalSupply", 0), ("balanceOf", 1))]
            ms.append({"name": "transfer", "parameters": [{"name": "a", "type": "Any"}] * 4, "returntype": "Boolean", "safe": False, "offset": 0})
            return json.dumps({"name": "T", "supportedstandards": list(std), "permissions": [], "abi": {"methods": ms,
                               "events": [{"name": "Transfer", "parameters": [{"name": "x", "type": t} for t in ev]}]}})
        self.assertEqual(run(review_n3, {"T.manifest.json": man()}), [])
        self.assertEqual(rules(run(review_n3, {"T.manifest.json": man(safe=False)})), ["N3-NEP-SAFE"])
        self.assertEqual(rules(run(review_n3, {"T.manifest.json": man(std=())})), ["N3-NEP-UNDECLARED"])
        self.assertEqual(rules(run(review_n3, {"T.manifest.json": man(ev=("Any", "Any", "Integer"))})), ["N3-NEP-EVENT"])
        # The DemoToken build passes (build output isn't tracked: only when it has been built here)
        demo = REPO / "templates/n3-dapp-nep17/contract/DemoToken/bin/sc/DemoToken.manifest.json"
        if demo.exists():
            self.assertEqual(rules(run(review_n3, {"DemoToken.manifest.json": demo.read_text()})), [])


class Pages(unittest.TestCase):
    def test_unknown_guard_in_storage_g181_g177(self):
        page = ('const key = "shop:unknown";\n'
                'function remember(tx) { localStorage.setItem(key, JSON.stringify(tx)); }\n'
                "setStatus(`Outcome unknown: don't pay again. Tx ${tx}`);\n")
        hosted = {"deploy.sh": "bash scripts/neofs_site_deploy.sh --site shop web/\n", "README.md": "# shop\n"}
        f = run(review_web, {**hosted, "web/app.js": page})
        self.assertEqual([(x[0], x[1], x[2]) for x in f], [("UNKNOWN-GUARD-IN-STORAGE", "medium", "web/app.js")])
        # a gateway URL in a config also counts as hosting; sessionStorage too
        url = {"config.json": '{"site": "https://rest.t5.fs.neo.org/v1/objects/Cx/by_attribute/FilePath/index.html"}', "README.md": "x"}
        self.assertEqual(rules(run(review_web, {**url, "web/app.js": page.replace("localStorage", "sessionStorage")})), ["UNKNOWN-GUARD-IN-STORAGE"])
        # the page asks the chain for pending sends (N3 mempool, or a Neo X pending nonce): storage is only a hint
        self.assertEqual(run(review_web, {**hosted, "web/app.js": page, "web/n3.js": 'await rpcAt(u, "getrawmempool", []);\n'}), [])
        self.assertEqual(run(review_web, {**hosted, "web/app.js": page + 'await pub.getTransactionCount({ address, blockTag: "pending" });\n'}), [])
        # not hosted on a gateway; only in a test; storage without an outcome-unknown record; hosting only in Markdown
        self.assertEqual(run(review_web, {"README.md": "x", "web/app.js": page}), [])
        self.assertEqual(run(review_web, {**hosted, "test/e2e.mjs": page}), [])
        self.assertEqual(run(review_web, {**hosted, "web/app.js": 'localStorage.setItem("theme", "dark");\n'}), [])
        self.assertEqual(run(review_web, {"README.md": "deploy with neofs_site_deploy", "web/app.js": page}), [])
        # the templates as they ship, hosted on a gateway: they ask the chain, so nothing is reported
        for tpl in ("n3-dapp-nep17", "n3-csharp-oracle-pricefeed", "neox-dapp-guestbook"):
            web = REPO / "templates" / tpl / "web"
            files = {f"web/{f.name}": f.read_text() for f in web.iterdir() if f.suffix in (".js", ".html")}
            self.assertNotIn("UNKNOWN-GUARD-IN-STORAGE", rules(run(review_web, {**hosted, **files})), tpl)

    def test_iterator_session_only_g186(self):
        sess = 'const r = await rpc("invokefunction", [h, "tokensOf", a]);\nconst page = await rpc("traverseiterator", [r.session, r.stack[0].id, 100]);\n'
        f = run(review_web, {"web/app.js": sess})
        self.assertEqual([x[0] for x in f], ["ITERATOR-SESSION-ONLY"])
        self.assertEqual(run(review_web, {"web/app.js": sess + 'if (r.stack[0].truncated) await readInVm();\n'}), [])
        self.assertEqual(run(review_web, {"test/e2e.mjs": sess}), [])
        self.assertEqual(run(review_web, {"web/app.js": "// traverseiterator is not used here\n"}), [])

    def test_evm_sweep_dust_g192(self):
        bad = "await w.sendTransaction({ to: owner, value: bal - 21000n * f.maxFeePerGas, maxFeePerGas: f.maxFeePerGas });\n"
        self.assertEqual([x[0] for x in run(review_web, {"web/app.js": bad})], ["EVM-SWEEP-DUST"])
        py = "tx = {'to': owner, 'value': bal - 21000 * max_fee_per_gas, 'maxFeePerGas': max_fee_per_gas}\n"
        self.assertEqual(rules(run(review_web, {"sweep.py": py})), ["EVM-SWEEP-DUST"])
        good = "await w.sendTransaction({ to: owner, value: bal - 21000n * gasPrice, gas: 21000n, gasPrice, type: \"legacy\" });\n"
        self.assertEqual(run(review_web, {"web/app.js": good}), [])
        pay = "await w.sendTransaction({ to, value: amount, maxFeePerGas: f.maxFeePerGas });\n"
        self.assertEqual(run(review_web, {"web/app.js": pay}), [])

    def test_key_in_page(self):
        wif = "KxDgvEKzgSBPPfuVfw67oPQBSjidEiqTHURKSDL1R7yGaGYAeYnr"   # NeoGo's published test key (wallet1)
        r = run(review_web, {"web/app.js": f'const k = "{wif}";', "test/e2e.mjs": f'const k = "{wif}";'})
        self.assertIn(("KEY-IN-PAGE", "high", "web/app.js", 1), r)
        self.assertIn(("KEY-IN-REPO", "medium", "test/e2e.mjs", 1), r)
        # A random base58 string of the same shape fails the checksum and isn't reported.
        self.assertEqual(run(review_web, {"web/app.js": 'id = "KxDgvEKzgSBPPfuVfw67oPQBSjidEiqTHURKSDL1R7yGaGYAeYnX";'}), [])
        hexkey = {"web/cfg.js": 'privateKey: "0x' + "ab" * 32 + '"'}
        self.assertEqual(rules(run(review_web, hexkey)), ["KEY-IN-PAGE"])
        self.assertEqual(run(review_web, {"web/cfg.js": 'txid: "0x' + "ab" * 32 + '"'}), [])

    def test_global_scope(self):
        for txt in ('signers: [{ account: a, scopes: "Global" }]', "neo-go contract invokefunction -r $R $H m -- $ACC:Global",
                    "new Signer(acc, WitnessScope.Global)", "AccountSigner.global(acc)"):
            self.assertEqual(rules(run(review_web, {"x.js": txt})), ["N3-GLOBAL-SCOPE"], txt)
        self.assertEqual(run(review_web, {"x.js": 'scopes: "CalledByEntry"'}), [])

    def test_abort_on_fail(self):
        bad = 'p.invoke({ hash: t, operation: "transfer", args: [{ type: "Hash160", value: a }] }, s);'
        self.assertEqual(rules(run(review_web, {"web/a.js": bad})), ["N3-ABORTONFAIL"])
        good = 'p.invoke({ hash: t, operation: "transfer", args: [{ type: "Hash160", value: a }], abortOnFail: true }, s);'
        self.assertEqual(run(review_web, {"web/a.js": good}), [])

    def test_neox_chain_and_fees(self):
        bad = {"web/app.js": "const T4 = 12227332;\nawait wallet.sendTransaction({ to, value });\n"}
        self.assertEqual(rules(run(review_web, bad)), ["NEOX-FEES", "NEOX-NO-CHAINID"])
        good = {"web/app.js": "const T4 = 12227332;\nif (await getChainId() !== T4) await switchChain();\n"
                              "await wallet.sendTransaction({ to, value, maxPriorityFeePerGas: 20n * GWEI });\n"}
        self.assertEqual(run(review_web, good), [])
        sh = {"deploy.sh": "# neox t4\nforge script script/D.s.sol --rpc-url $T4 --broadcast\n"}
        self.assertEqual(rules(run(review_web, sh)), ["NEOX-FEES"])
        sh_ok = {"deploy.sh": "# neox t4\nforge script script/D.s.sol --rpc-url $T4 --broadcast --priority-gas-price 20gwei --with-gas-price 40gwei\n"}
        self.assertEqual(run(review_web, sh_ok), [])


    def test_session_wallet_g167(self):
        bad = {"web/app.js": 'import { deriveSessionWallet } from "@cityofzion/onesig";\n'
                             'const w = await deriveSessionWallet({ app: "Demo", owner, provider });\n'}
        self.assertEqual(run(review_web, bad), [("SESSION-WALLET-UNCHECKED", "medium", "web/app.js", 2)])
        good = {"web/app.js": 'import { assertDeterministic } from "@cityofzion/onesig";\n'
                              'const w = await assertDeterministic({ app: "Demo", owner, provider });\n'
                              'const again = await deriveSessionWallet({ app: "Demo", owner, provider });\n'}
        self.assertEqual(run(review_web, good), [])
        hook = {"web/Agent.tsx": 'const { wallet } = useSessionWallet({ app: "Demo", owner, provider, storage: null });\n'}
        self.assertEqual(run(review_web, hook), [])
        optout = {"web/Agent.tsx": 'useSessionWallet({ app: "Demo", owner, provider, storage: null, verifyOnFirstDerive: false });\n'}
        self.assertEqual(rules(run(review_web, optout)), ["SESSION-WALLET-UNCHECKED"])
        # Test files may derive without the check (e.g. a stand-in signer).
        self.assertEqual(run(review_web, {"test/derive.test.mjs": "deriveFromSignature(sig, p);"}), [])

    def test_session_key_stored_g175(self):
        hook = {"web/Agent.tsx": 'const { wallet } = useSessionWallet({ app: "Demo", owner, provider });\n'}
        self.assertEqual(run(review_web, hook), [("SESSION-KEY-STORED", "medium", "web/Agent.tsx", 1)])
        self.assertEqual(run(review_web, {"web/Agent.tsx": 'useSessionWallet({ app: "Demo", owner, provider, storage: null });'}), [])
        self.assertEqual(run(review_web, {"web/Agent.tsx": 'const opts = { app, owner, provider, storage: sessionStorage };\n'
                                                           'useSessionWallet(opts);'}), [])
        self.assertEqual(rules(run(review_web, {"web/Agent.tsx": "useSessionWallet(opts);"})), ["SESSION-KEY-STORED"])

    def test_wallet_on_shared_origin_g177(self):
        page = {"web/app.js": "const provider = await new Promise(r => window.addEventListener('Neo.DapiProvider.ready', r));\n"}
        deploy = {"deploy.sh": "scripts/neofs_site_deploy.sh --cid $CID --dir web --config $CFG --address $A\n"}
        self.assertEqual(run(review_web, {**page, **deploy}), [("WALLET-ON-SHARED-ORIGIN", "high", "deploy.sh", 1)])
        url = {"site.json": "{\"url\": \"https://rest.t5.fs.neo.org/v1/objects/2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6/by_attribute/FilePath/index.html\"}"}
        self.assertEqual(rules(run(review_web, {"web/index.html": "<script>window.ethereum.request({method:'eth_requestAccounts'})</script>", **url})), ["WALLET-ON-SHARED-ORIGIN"])
        self.assertEqual(run(review_web, {**page, "README.md": "Deploy with scripts/neofs_site_deploy.sh\n"}), [])
        # no wallet: a static site on the gateway is fine; a wallet dApp that only reads images by attribute is fine
        self.assertEqual(run(review_web, deploy), [])
        self.assertEqual(run(review_web, {**page, "web/nft.js": "img.src = `${GW}/v1/objects/${cid}/by_attribute/FileName/sword.png`;\n"}), [])
        # two projects side by side: one's wallet page and the other's site deploy don't pair up
        self.assertEqual(run(review_web, {"dapp/README.md": "x", "dapp/web/app.js": page["web/app.js"],
                                          "site/README.md": "x", "site/deploy.sh": deploy["deploy.sh"]}), [])
        self.assertEqual(rules(run(review_web, {"dapp/README.md": "x", "dapp/web/app.js": page["web/app.js"],
                                                "dapp/scripts/deploy.sh": deploy["deploy.sh"]})), ["WALLET-ON-SHARED-ORIGIN"])
        # the documented exception: marked TestNet demo pages (meta + banner), no MainNet config → info only
        meta = '<meta name="neo-demo" content="testnet">'
        banner = '<div class="neo-demo-banner"><strong>TestNet demo.</strong> Use an account that holds no funds on any network, not your normal account switched to TestNet. This page shares its web address with other sites. Why (G177)</div>'
        demo = {"web/index.html": f"<head>{meta}</head><body>{banner}<script type=module src=app.js></script></body>",
                "web/app.js": page["web/app.js"], "web/config.json": '{"network": 894710606, "rpc": ["https://rpc.t5.n3.nspcc.ru:20331", "https://n3seed1.ngd.network:20332"]}', **deploy}
        self.assertEqual(run(review_web, demo), [("WALLET-ON-SHARED-ORIGIN", "info", "deploy.sh", 1)])
        # …refused with a MainNet config (N3 magic, Neo X chain 47763, or a mainnet RPC)
        for cfg in ('{"network": 860833102}', '{"chainId": 47763}', '{"rpc": ["https://mainnet1.neo.coz.io:443", "https://mainnet2.neo.coz.io:443"]}'):
            self.assertEqual(run(review_web, {**demo, "web/config.json": cfg}), [("WALLET-ON-SHARED-ORIGIN", "high", "deploy.sh", 1)], cfg)
        # …and needs both marks on every shipped page
        self.assertEqual(rules(run(review_web, {**demo, "web/index.html": f"<head>{meta}</head><body><p>no banner</p></body>"})), ["WALLET-ON-SHARED-ORIGIN"])
        self.assertEqual(run(review_web, {**demo, "web/index.html": f"<head></head><body>{banner}</body>"})[0][1], "high")
        self.assertEqual(run(review_web, {**demo, "web/other.html": "<body>unmarked page</body>"})[0][1], "high")
        # …and the old "test wallet account only" banner isn't enough (addresses and approvals span networks)
        old = '<div class="neo-demo-banner">TestNet demo: connect a test wallet account only. This gateway address is shared with other sites (G177).</div>'
        self.assertEqual(run(review_web, {**demo, "web/index.html": f"<head>{meta}</head><body>{old}</body>"})[0][1], "high")
        # the wallet code only in tests doesn't count
        self.assertEqual(run(review_web, {"test/e2e.mjs": "window.ethereum = stub;\n", **deploy}), [])

    def test_agent_placeholder_endpoint_g173(self):
        cfg = {"src/agent-config.ts": 'export const C = {\n  active: true,\n  services: [\n    {\n      "name": "A2A",\n'
                                      '      "endpoint": "https://YOUR_PUBLIC_HOST/.well-known/agent-card.json"\n    }\n  ],\n};\n'}
        self.assertEqual(run(review_web, cfg), [("AGENT-PLACEHOLDER-ENDPOINT", "medium", "src/agent-config.ts", 6)])
        # the generator's own default (a return value, not a configured endpoint) is fine
        lib = {"src/neox/services.ts": 'export function d() {\n  return "https://YOUR_PUBLIC_HOST/.well-known/agent-card.json";\n}\n'}
        self.assertEqual(run(review_web, lib), [])
        self.assertEqual(run(review_web, {"src/agent-config.ts": "services: [],\nactive: false,\n"}), [])
        # templates/neox-erc8004-agent/agent.ts before the fix: example domains, published on live T4
        erc = {"agent.ts": 'const regFile = {\n  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",\n'
                           '  image: "https://example.com/agent.png",\n'
                           '  services: [{ name: "MCP", endpoint: "https://agent.example/mcp" }],\n  active: true,\n};\n'
                           'giveFeedback(id, 95, 0, "", "", "https://agent.example/mcp");\n'}
        self.assertEqual(run(review_web, erc), [("AGENT-PLACEHOLDER-ENDPOINT", "medium", "agent.ts", n) for n in (3, 4, 7)])
        self.assertEqual(rules(run(review_web, {"cfg.ts": 'services: [{ endpoint: "https://api.example.org/a2a" }]'})), ["AGENT-PLACEHOLDER-ENDPOINT"])
        ok = {"agent.ts": 'const regFile = { type: "…#registration-v1", services: mcp ? [{ name: "MCP", endpoint: mcp }] : [], active: Boolean(mcp) };\n'
                          'const site = "https://myexample.com/x"; const other = "https://example.company.io";\n'}
        self.assertEqual(run(review_web, ok), [])

    def test_rpc_single_node_g181(self):
        # templates/n3-csharp-oracle-pricefeed/web/config.json before the G181 fix
        bad = {"web/config.json": '{\n  "network": 894710606,\n  "rpc": "https://rpc.t5.n3.nspcc.ru:20331"\n}'}
        self.assertEqual(run(review_web, bad), [("RPC-SINGLE-NODE", "low", "web/config.json", 3)])
        good = {"web/config.json": '{"network": 894710606, "rpc": ["https://rpc.t5.n3.nspcc.ru:20331", "https://n3seed1.ngd.network:20332"]}'}
        self.assertEqual(run(review_web, good), [])
        self.assertEqual(run(review_web, {"web/config.json": '{"network": 1, "rpc": "http://127.0.0.1:30333"}'}), [])

    def test_unknown_as_failed_g181(self):
        # templates/godot-neo-game/web/main.gd before the G181 fix: no app log after 60 s → "failed", the player pays again
        bad = {"web/main.gd": 'for i in 60:\n\tlog = await chain_rpc("getapplicationlog", [tx])\n'
                              'if log == null or log.executions[0].vmstate != "HALT": say("The payment failed on chain; nothing was bought."); return {}\n'}
        self.assertEqual(run(review_web, bad), [("UNKNOWN-AS-FAILED", "medium", "web/main.gd", 3)])
        good = {"web/main.gd": 'for i in 60:\n\tlog = await chain_rpc("getapplicationlog", [tx])\n'
                               'if log == null: say("Outcome unknown: no log for %s yet. Don\'t pay again." % tx); return {}\n'
                               'if log.executions[0].vmstate != "HALT": say("The payment failed on chain."); return {}\n'}
        self.assertEqual(run(review_web, good), [])
        js = {"web/app.js": 'const rc = await waitForReceipt(h);\nif (!rc) {\n  show("Payment failed.");\n}\n'}
        self.assertEqual(rules(run(review_web, js)), ["UNKNOWN-AS-FAILED"])
        timeout = {"web/app.js": 'show(`Timed out after 60 s: the payment failed`);\n'}
        self.assertEqual(rules(run(review_web, timeout)), ["UNKNOWN-AS-FAILED"])
        # an event log looked up in a receipt is not an app log
        ev = {"server/P.cs": 'var log = gr["logs"].FirstOrDefault(l => l == x);\nif (log is null) throw new Http(500, "grant failed on chain");\n'}
        self.assertEqual(run(review_web, ev), [])

    def test_agent_key_in_deploy(self):
        key = "0x" + "ab" * 32 + "\n"
        pkg = '{"scripts": {"start:a2a": "tsx src/a2a-server.ts"}}'
        env = "PRIVATE_KEY_FILE=.agent-key\n"
        # generated project, no Dockerfile: low on the key file
        self.assertEqual(run(review_web, {"agent/.agent-key": key, "agent/.env": env, "agent/package.json": pkg}),
                         [("AGENT-KEY-IN-DEPLOY", "low", "agent/.agent-key", 1)])
        # Dockerfile without .dockerignore: medium
        df = {"agent/.agent-key": key, "agent/.env": env, "agent/Dockerfile": "FROM node:22\nCOPY . .\n"}
        self.assertEqual(run(review_web, df), [("AGENT-KEY-IN-DEPLOY", "medium", "agent/.agent-key", 1)])
        # .dockerignore that excludes it (glob, leading slash), and one that re-includes it
        for ign in (".agent-key\n.env\n", "/.agent-key\n", ".agent-*\n", "**/.agent-key\n"):
            self.assertEqual(run(review_web, {**df, "agent/.dockerignore": ign}), [], ign)
        self.assertEqual(rules(run(review_web, {**df, "agent/.dockerignore": "*\n!.agent-key\n"})), ["AGENT-KEY-IN-DEPLOY"])
        # key moved out: absolute PRIVATE_KEY_FILE, no key file in the folder
        moved = {"agent/.env": "PRIVATE_KEY_FILE=/home/me/keys/agent.key\n", "agent/package.json": pkg, "agent/Dockerfile": "FROM node:22\n"}
        self.assertEqual(run(review_web, moved), [])
        # relative PRIVATE_KEY_FILE to another name inside the folder, with Dockerfile: flagged on that file
        own = {"agent/keys/k.txt": key, "agent/.env": "PRIVATE_KEY_FILE=keys/k.txt\n", "agent/Dockerfile": "FROM node:22\n"}
        self.assertEqual(run(review_web, own), [("AGENT-KEY-IN-DEPLOY", "medium", "agent/keys/k.txt", 1)])
        # a key file in a folder that is neither an agent server nor a Docker build: nothing
        self.assertEqual(run(review_web, {"tool/.agent-key": key, "tool/package.json": '{"scripts": {"register": "x"}}'}), [])

    def test_key_in_repo_nep6_and_wallet_config(self):
        nep6 = {"wallets/w.json": '{"accounts": [{"address": "NX", "key": "6PYLHmDf6AjF4AsVtosmxHuPYeuyJL3SLuw7J1U8i7HxKAnYNsp61HYRfF", "label": "a"}]}'}
        self.assertEqual(run(review_web, nep6), [("KEY-IN-REPO", "medium", "wallets/w.json", 1)])
        self.assertEqual(run(review_web, {"wallets/w.json": '{"accounts": [{"address": "NX", "key": null}]}'}), [])
        cfg = {"wc.yml": 'Path: "/home/me/.neo-go/wallets/n3-account.json"\nPassword: "hunter2"\n'}
        self.assertEqual(run(review_web, cfg), [("KEY-IN-REPO", "medium", "wc.yml", 2)])
        for placeholder in ('"<the wallet password>"', '"…"', '"${PASS}"', '""'):
            self.assertEqual(run(review_web, {"wc.yml": f'Path: "x.json"\nPassword: {placeholder}\n'}), [], placeholder)

    def test_bridge_to_byte_order_g73(self):
        bad = {"withdraw.ts": 'import bs58 from "bs58";\nconst payload = bs58.decode(n3Address).slice(1, 21);\n'
                              'await bridge.write.withdrawNative([toHex(payload), maxFee], { value });\n'}
        self.assertEqual(run(review_web, bad), [("BRIDGE-TO-BYTE-ORDER", "high", "withdraw.ts", 2)])
        rev = {"w.ts": 'const to = "0x" + reverseHex(wallet.getScriptHashFromAddress(a));\nwithdrawNative(to, fee);\n'}
        self.assertEqual(rules(run(review_web, rev)), ["BRIDGE-TO-BYTE-ORDER"])
        sh = {"w.sh": 'TO=0x$(neo-go util convert "$ADDR" | grep "BE ScriptHash" | awk \'{print $NF}\')\ncast send $BRIDGE "withdrawNative(address,uint256)" $TO $FEE\n'}
        self.assertEqual(rules(run(review_web, sh)), ["BRIDGE-TO-BYTE-ORDER"])
        good = {"withdraw.ts": 'const to = ("0x" + wallet.getScriptHashFromAddress(n3Address)) as Address;\n'
                               'await bridge.write.withdrawNative([to, maxFee], { value });\n'}
        self.assertEqual(run(review_web, good), [])
        # outside bridge code, decoding an address is fine (e.g. a leak scanner)
        self.assertEqual(run(review_web, {"scan.py": "le = b58decode(addr)[1:21]\n"}), [])

    def test_fee_preview_g182(self):
        # templates/n3-csharp-oracle-pricefeed/web before G182: a fixed "about 1.65 GAS"
        bad = {"web/app.js": 'status("Confirm in your wallet (about 1.65 GAS)…", "pending");\n'}
        self.assertEqual(run(review_web, bad), [("FEE-HARDCODED", "low", "web/app.js", 1)])
        self.assertEqual(rules(run(review_web, {"web/index.html": "<p>A request costs about 1.65 GAS.</p>"})), ["FEE-HARDCODED"])
        self.assertEqual(rules(run(review_web, {"web/a.js": "provider.invoke(inv, s, { networkFee: 200000 });"})), ["FEE-HARDCODED"])
        good = {"web/app.js": 'status(`Confirm in your wallet (about ${fmtGas(fee)} GAS)…`, "pending");\n'
                              '// a fee of about 0.002 GAS was 20x too high (comment, not shown)\n'}
        self.assertEqual(run(review_web, good), [])
        nostand = {"web/app.js": 'const nf = await rpc("calculatenetworkfee", [txWithoutWitness]);\n'}
        self.assertEqual(rules(run(review_web, nostand)), ["FEE-NO-STANDIN"])
        stand = {"web/app.js": 'const nf = await rpc("calculatenetworkfee", [feeProbeTx(script)]);\n'}
        self.assertEqual(run(review_web, stand), [])

    def test_walletconnect_network_check_g136(self):
        bad = {"web/wc.js": "const { uri, approval } = await sdk.createConnection(\"neo3:testnet\", [\"invokeFunction\"]);\nawait approval();\n"}
        self.assertEqual(run(review_web, bad), [("WC-NO-NETWORK-CHECK", "medium", "web/wc.js", 1)])
        good = {"web/wc.js": bad["web/wc.js"] + "const acc = sdk.session?.namespaces?.neo3?.accounts?.[0];\n"
                                                 "const v = await sdk.getNetworkVersion();\n"}
        self.assertEqual(run(review_web, good), [])

    def test_vote_abort_on_fail_g151(self):
        bad = 'p.invoke({ invocations: [{ scriptHash: NEO, operation: "vote", args: [acc, key] }] });'
        self.assertEqual(rules(run(review_web, {"web/v.js": bad})), ["N3-ABORTONFAIL"])
        good = 'p.invoke({ invocations: [{ scriptHash: NEO, operation: "vote", args: [acc, key], abortOnFail: true }] });'
        self.assertEqual(run(review_web, {"web/v.js": good}), [])

    def test_neofs_site_rules_g176_g180_g108(self):
        put = 'neofs-cli object put -r $R --cid $CID --file "$f" --attributes "FilePath=$p,Timestamp=$(date +%s)"\n'
        self.assertEqual(run(review_web, {"deploy.sh": put}), [("NEOFS-NO-CONTENT-TYPE", "low", "deploy.sh", 1)])
        self.assertEqual(run(review_web, {"deploy.sh": put.replace("FilePath=$p,", "FilePath=$p,Content-Type=$ct,")}), [])
        # G180: the cleanup that deleted other sites: "every object from another deploy"
        clean = ('for oid in $(neofs-cli object search -r $R --cid $CID --filters "SiteDeploy NE $ID"); do\n'
                 '  neofs-cli object delete -r $R --cid $CID --oid $oid\ndone\n')
        self.assertEqual(run(review_web, {"deploy.sh": clean}), [("NEOFS-CLEANUP-UNSCOPED", "medium", "deploy.sh", 1)])
        scoped = clean.replace('--filters "SiteDeploy NE $ID"', '--filters "SiteName EQ $SITE" --filters "SiteDeploy NE $ID"')
        self.assertEqual(run(review_web, {"deploy.sh": scoped}), [])
        # G108: public-read-write without a DELETE deny
        acl = {"README.md": "x", "make.sh": "neofs-cli container create --basic-acl eacl-public-read-write --policy 'REP 2'\n"
                                            "neofs-cli acl extended create --rule 'deny put others' --out eacl.json\n"}
        self.assertEqual(run(review_web, acl), [("NEOFS-OPEN-DELETE", "medium", "make.sh", 1)])
        acl["make.sh"] += "neofs-cli acl extended create --rule 'deny delete others' --out eacl.json\n"
        self.assertEqual(run(review_web, acl), [])
        rest = {"README.md": "x", "c.ts": 'basicAcl: "eacl-public-read-write", eacl: { records: [{ operation: "PUT", action: "DENY", filters: [], targets: [{ role: "OTHERS" }] }] }\n'}
        self.assertEqual(rules(run(review_web, rest)), ["NEOFS-OPEN-DELETE"])
        rest["c.ts"] = rest["c.ts"].replace('}] }] }', '}] }, { operation: "DELETE", action: "DENY", filters: [], targets: [{ role: "OTHERS" }] }] }')
        self.assertEqual(run(review_web, rest), [])

    def test_java_hash_tostring_g165(self):
        bad = {"src/C.java": "if (contract.getScriptHash().toString().equals(\"d2a4cff31913016155e38e474a2c06d08be276cf\")) ok();\n"}
        self.assertEqual(run(review_web, bad), [("JAVA-HASH-TOSTRING", "low", "src/C.java", 1)])
        good = {"src/C.java": "if (contract.getScriptHash().equals(GasToken.SCRIPT_HASH)) ok();\n"
                              "String hex = hash.toUnprefixedString();\n"}
        self.assertEqual(run(review_web, good), [])

    def test_login_domain_from_request_g210(self):
        mark = 'const allowed = ["ECDSA-P256"];\n'
        for line in ('const domain = req.headers.host;', 'const c = { domain: req.headers["x-forwarded-host"], nonce };',
                     'const domain = (req.get("host") ?? "").split(":")[0];', 'const domain = req.hostname;'):
            self.assertEqual(run(review_web, {"server.js": mark + line + "\n"}), [("LOGIN-DOMAIN-FROM-REQUEST", "high", "server.js", 2)], line)
        for line in ('const domain = new URL(req.url).hostname;', 'const c = { domain: req.nextUrl.hostname };',
                     'const domain = (await headers()).get("host");', 'const { host: domain } = req.headers;'):
            self.assertEqual(run(review_web, {"server.js": mark + line + "\n"}), [("LOGIN-DOMAIN-FROM-REQUEST", "high", "server.js", 2)], line)
        for first in ('const host = req.headers.host;', 'const { host } = req.headers;', 'const host = (await headers()).get("host");'):
            code = mark + first + "\nconst c = { domain: host, nonce };\n"
            self.assertEqual(run(review_web, {"server.js": code}), [("LOGIN-DOMAIN-FROM-REQUEST", "high", "server.js", 3)], first)
        logged = mark + "const host = req.headers.host;\nlog(host);\nconst domain = config.host;\n"
        self.assertEqual(run(review_web, {"server.js": logged}), [])
        siwe = {"app.py": 'msg = SiweMessage(raw)\nmsg.verify(sig, domain=request.host)\n'}
        self.assertEqual(rules(run(review_web, siwe)), ["LOGIN-DOMAIN-FROM-REQUEST"])
        for good in (mark + "const domain = new URL(process.env.ORIGIN).hostname;\n", mark + "const domain = location.hostname;\n",
                     "const domain = req.headers.host;\n"):    # the last has no login in the project
            self.assertEqual(run(review_web, {"server.js": good}), [], good)

    def test_nep17_by_symbol_g185(self):
        bad = {"web/bal.js": 'const r = await rpc("getnep17balances", [addr]);\n'
                             'const gas = r.balance.find((b) => b.symbol === "GAS");\n'}
        self.assertEqual(run(review_web, bad), [("NEP17-BY-SYMBOL", "medium", "web/bal.js", 2)])
        py = {"bal.py": 'r = rpc("getnep17balances", [a])\ngas = [b for b in r["balance"] if b["symbol"] == "GAS"]\n'}
        self.assertEqual(rules(run(review_web, py)), ["NEP17-BY-SYMBOL"])
        good = {"web/bal.js": 'const r = await rpc("getnep17balances", [addr]);\n'
                              'const gas = r.balance.find((b) => b.assethash === GAS_HASH);\n'}
        self.assertEqual(run(review_web, good), [])

    def test_wallet_on_shared_origin_key_pages_g177(self):
        deploy = {"deploy.sh": "scripts/neofs_site_deploy.sh --cid $CID --dir web --site chat --config $CFG --address $A\n"}
        for page in ('import { Meshline } from "@meshline/sdk";\nimport { IndexedDbStore } from "@meshline/storage-browser";\n',
                     "const signer = new Nep6AccountSigner(account);\n",
                     'const w = await useSessionWallet({ app, owner, provider, storage: null });\n'):
            self.assertEqual(rules(run(review_web, {"web/chat.js": page, **deploy})), ["WALLET-ON-SHARED-ORIGIN"], page)
            self.assertEqual(run(review_web, {"web/chat.js": page}), [])   # not on a gateway: fine

    def test_x402_no_cap_g169(self):
        launa = {"agent/pay.ts": 'const c = await BuyerClient.create(signer);\nawait c.pay({ url });\n'}
        self.assertEqual(run(review_web, launa), [("X402-NO-CAP", "medium", "agent/pay.ts", 1)])
        self.assertEqual(rules(run(review_web, {"a.mjs": "const r = await payAndFetch(signer, { url });"})), ["X402-NO-CAP"])
        uncapped = {"a.mjs": "const c = new x402Client(); register(c);\nconst f = wrapFetchWithPayment(fetch, c);\n"}
        self.assertEqual(run(review_web, uncapped), [("X402-NO-CAP", "medium", "a.mjs", 2)])
        capped = {"a.mjs": "const c = x402Client.fromConfig({ schemes, spendControls: { allowedAssets: [{ network, asset, "
                           "maxAmountPerPayment: CAP }] } });\nconst f = wrapFetchWithPayment(fetch, c);\n"}
        self.assertEqual(run(review_web, capped), [])
        opened = {"a.mjs": "x402Client.fromConfig({ schemes, policies: [p], spendControls: { allowedAssets: true } });\n"
                           "wrapFetchWithPayment(fetch, c);\n"}
        self.assertEqual(run(review_web, opened), [("X402-NO-CAP", "medium", "a.mjs", 1)])
        ok = {"a.mjs": "// review-ok: X402-NO-CAP shows the uncapped default on purpose\nconst c = await BuyerClient.create(s);\n"}
        self.assertEqual(run(review_web, ok), [])


class Sends(unittest.TestCase):
    def test_util_convert_address(self):
        # What happened on 2026-12-07, as a script.
        bad = """
            TO=$(neo-go util convert 3c3f4b84773ef0141576e48c3ff60e5078235891 | sed -n 2p)
            neo-go wallet nep17 transfer -r $R --wallet-config w.yml --from $A --to $TO --token GAS --amount 0.9 --force
            """
        self.assertEqual(rules(run(review_sends, {"pay.sh": bad})), ["SEND-WRONG-SOURCE"])

    def test_contract_paid_without_the_tool(self):
        # recipes/n3-go-contract-setup.md and the n3-go-gas-auction README before the security review.
        md = "- Send GAS: `neo-go wallet nep17 transfer -r … --from <addr> --to <hash> --token GAS --amount 2 --force --await`.\n"
        self.assertEqual(rules(run(review_sends, {"r.md": md})), ["SEND-NO-ADDRESS-CHECK", "SEND-NO-EVENT-CHECK"])
        good = """
            CADDR="$(python3 scripts/n3_contract.py address $R 0x$H)"
            neo-go wallet nep17 transfer -r $R --wallet-config w.yml --from $A --to "$CADDR" --token GAS --amount 2 --force --await >b.log
            python3 scripts/n3_contract.py check-event $R "$(head -1 b.log)" 0x$H Bid
            """
        self.assertEqual(run(review_sends, {"bid.sh": good}), [])
        account = "neo-go wallet nep17 transfer -r $R --wallet-config w.yml --from $COM --to $OWN --token GAS --amount 1000\n"
        self.assertEqual(run(review_sends, {"fund.sh": account}), [])

    def test_address_through_a_temp_file(self):
        # Seen in a test build: the tool's output saved to a file, then read back.
        sh = """
            TMP="$(mktemp)"
            python3 scripts/n3_contract.py address $R 0x$H > "$TMP"
            VAULT="$(cat "$TMP")"
            neo-go wallet nep17 transfer -r $R --wallet-config w.yml --from $A --to "$VAULT" --token GAS --amount 2 --force --await >b.log
            python3 scripts/n3_contract.py check-event $R "$(head -1 b.log)" 0x$H PrizeFunded
            """
        self.assertEqual(run(review_sends, {"fund.sh": sh}), [])
        other = sh.replace('python3 scripts/n3_contract.py address $R 0x$H > "$TMP"', 'echo NQY9N2w > "$TMP"')
        self.assertIn("SEND-NO-ADDRESS-CHECK", rules(run(review_sends, {"fund.sh": other})))


    def test_send_not_atomic_g183(self):
        bad = """
            CADDR="$(python3 scripts/n3_contract.py address $R 0x$H)"
            neo-go wallet nep17 transfer -r $R --wallet-config w.yml --from $A --to "$CADDR" --token GAS --amount 2 --force --await >p.log
            python3 scripts/n3_contract.py check-event $R "$(head -1 p.log)" 0x$H Staked
            neo-go contract invokefunction -r $R --wallet-config w.yml -a $A --await $H play int:3 -- $A:CalledByEntry
            """
        self.assertEqual(rules(run(review_sends, {"play.sh": bad})), ["SEND-NOT-ATOMIC"])
        good = """
            python3 scripts/n3_multicall.py $R $A calls.json --out ctx.json
            neo-go wallet sign --wallet-config w.yml -a $A --in ctx.json -r $R --await >p.log
            python3 scripts/n3_contract.py check-event $R "$(head -1 p.log)" 0x$H Staked
            """
        self.assertEqual(run(review_sends, {"play.sh": good}), [])
        # funding an account, then calling a contract later, is not "pay then call"
        fund = "neo-go wallet nep17 transfer -r $R --wallet-config w.yml --from $COM --to $OWN --token GAS --amount 10\n" \
               "neo-go contract invokefunction -r $R --wallet-config w.yml -a $OWN $H mint 1\n"
        self.assertNotIn("SEND-NOT-ATOMIC", rules(run(review_sends, {"fund.sh": fund})))

    def test_resend_on_unknown_g181(self):
        pay = 'neo-go wallet nep17 transfer -r $R --wallet-config w.yml --from $A --to "$CADDR" --token GAS --amount 1 --await >d.log\n'
        for retry in ('python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit || ' + pay,
                      'until python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit; do\n  ' + pay + 'done\n',
                      'if ! python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit; then\n  ' + pay + 'fi\n',
                      'python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit\nif [ $? -eq 3 ]; then\n  ' + pay + 'fi\n'):
            addr = 'CADDR="$(python3 scripts/n3_contract.py address $R 0x$H)"\n'
            self.assertEqual(rules(run(review_sends, {"dep.sh": addr + retry})), ["RESEND-ON-UNKNOWN"], retry)
        stop = ('python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit; rc=$?\n'
                'if [ $rc -eq 3 ]; then echo "unknown: don\'t send again, check $TX later"; exit 3; fi\n')
        self.assertEqual(run(review_sends, {"dep.sh": stop}), [])
        # re-sending the same signed tx is the safe retry
        same = 'until python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit; do\n  neo-go wallet sign --in ctx.json -r $R --await; done\n'
        self.assertEqual(run(review_sends, {"dep.sh": same}), [])
        nb = {"dep.sh": 'python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit --no-backups\n'}
        self.assertEqual(run(review_sends, nb), [("CHECK-EVENT-NO-BACKUPS", "low", "dep.sh", 1)])
        tn = {"dep.sh": 'python3 scripts/n3_contract.py check-event $R "$TX" 0x$H Deposit --trust-node\n'}
        self.assertEqual(run(review_sends, tn), [("CHECK-EVENT-TRUST-NODE", "medium", "dep.sh", 1)])

    def test_sends_without_test_run_g172_family(self):
        force = "neo-go contract invokefunction -r https://testnet1.neo.coz.io:443 --wallet-config w.yml -a $A --force --await $H setRecord x.neo 1 127.0.0.1 -- $A:CalledByEntry\n"
        self.assertEqual(rules(run(review_sends, {"nns.sh": force})), ["SEND-FORCE-UNTESTED"])
        tested = "neo-go contract testinvokefunction -r $R $H setRecord x.neo 1 1.2.3.4 -- $A\n" + force
        self.assertEqual(run(review_sends, {"nns.sh": tested}), [])
        local = 'R="http://127.0.0.1:30333"\n' + force.replace("https://testnet1.neo.coz.io:443", '"$R"')
        self.assertEqual(run(review_sends, {"nns.sh": local}), [])
        self.assertEqual(run(review_sends, {"n.sh": "# `contract invokefunction --force` sends FAULTing txs\n"}), [])
        mamba = {"deploy.py": "r = await facade.invoke(GenericContract.deploy(nef, manifest))\nprint(r)\n"}
        self.assertEqual(rules(run(review_sends, mamba)), ["MAMBA-INVOKE-UNTESTED"])
        mamba_ok = {"deploy.py": "t = await facade.test_invoke(c.call_function('mint', [a, 1]))\nassert t.state == 'HALT'\n"
                                 "r = await facade.invoke(c.call_function('mint', [a, 1]))\n"}
        self.assertEqual(run(review_sends, mamba_ok), [])
        neoxp = {"run.sh": 'neoxp contract run MyToken mint @alice 100 -a alice -i chain.neo-express\n'}
        self.assertEqual(run(review_sends, neoxp), [("NEOXP-RUN-UNCHECKED", "low", "run.sh", 1)])
        self.assertEqual(run(review_sends, {"run.sh": 'neoxp contract run MyToken mint @alice 100 -a alice --results -i c\n'}), [])
        checked = neoxp["run.sh"] + 'neoxp show transaction "$TX" | jq -r ".\\"application-log\\".executions[0].vmstate"\n'
        self.assertEqual(run(review_sends, {"run.sh": checked}), [])

    def test_neoxp_deploy_data_g190(self):
        h = "0x" + "48d98d46b6e8dcfd6fb99cc395ee421828c6b932"
        for cmd in (f"neoxp contract deploy Token.nef alice --gas 0 --data {h} -i c\n",
                    f'dotnet tool run neoxp -- contract deploy Token.nef alice -d "{h}"\n'):
            self.assertEqual(run(review_sends, {"deploy.sh": cmd}), [("NEOXP-HEX-ARG", "medium", "deploy.sh", 1)], cmd)
        for ok in ("neoxp contract deploy Token.nef alice --gas 0 --data @NQYBX9vgZh7NJ3vuN5k5vvrPzkQouFq5Cn -i c\n",
                   f'neoxp contract deploy Token.nef alice --data "#{h}" -i c\n',
                   "neoxp contract deploy Token.nef alice --gas 0 -i c\n"):
            self.assertEqual(run(review_sends, {"deploy.sh": ok}), [], ok)
        md = f"```sh\nneoxp contract deploy Token.nef alice --data {h} -i c\n```\n"
        self.assertEqual(rules(run(review_sends, {"README.md": md})), ["NEOXP-HEX-ARG"])

    def test_neoxp_hex_args_g190(self):
        h = "0x" + "c3" * 19 + "41"
        run_bad = {"pay.sh": f'neoxp contract run GAS transfer @alice {h} 100000000 null -a alice -i c --results\n'}
        self.assertEqual(run(review_sends, run_bad), [("NEOXP-HEX-ARG", "medium", "pay.sh", 1)])
        run_ok = {"pay.sh": f'neoxp contract run GAS transfer @alice "#{h}" 100000000 null -a alice -i c --results\n'
                            f'neoxp contract run {h} balanceOf @alice -r -i c\n'}   # the contract position is a hash
        self.assertEqual(run(review_sends, run_ok), [])
        short = {"t.sh": "neoxp contract run MyNft ownerOf 0x01 -r -i c\n"}  # review-ok: NEOXP-HEX-ARG the test input
        self.assertEqual(run(review_sends, short), [("NEOXP-HEX-ARG", "low", "t.sh", 1)])
        tid = {"t.sh": "neoxp contract run MyNft ownerOf 0x" + "ab" * 32 + " -r -i c\n"}   # 32-byte tokenId: bytes on purpose
        self.assertEqual(run(review_sends, tid), [])
        inv = {"pay.neo-invoke.json": json.dumps([
            {"contract": h, "operation": "transfer", "args": ["@alice", h, 1, None]},
            {"contract": "StdLib", "operation": "base64Encode", "args": [{"type": "ByteArray", "value": "0x010203"}]},
            {"contract": "StdLib", "operation": "base64Encode", "args": [{"type": "ByteArray", "value": "0x0102"}, "0x01", "#" + h]},
        ], indent=1)}
        self.assertEqual(sorted(run(review_sends, inv)),
                         sorted([("NEOXP-HEX-ARG", "medium", "pay.neo-invoke.json", 7),
                                 ("NEOXP-HEX-ARG", "low", "pay.neo-invoke.json", 18)]))
        self.assertEqual(run(review_sends, {"other.json": json.dumps({"args": [h]})}), [])

    def test_worknet_huyao_g191(self):
        bad = {"fork.sh": "dotnet tool install Neo.WorkNet -g\nneo-worknet create --gas 0 TestNet ./t.neo-worknet\n"}  # review-ok: WORKNET-HUYAO the test input
        self.assertEqual(run(review_sends, bad), [("WORKNET-HUYAO", "low", "fork.sh", 1)])
        md = {"r.md": "Run `neo-worknet run --input t.neo-worknet` and then call it.\n"}  # review-ok: WORKNET-HUYAO the test input
        self.assertEqual(rules(run(review_sends, md)), ["WORKNET-HUYAO"])
        self.assertEqual(run(review_sends, {"r.md": "Neo-WorkNet forks TestNet state (G191).\n"}), [])

    def test_applog_trigger_g200(self):
        bad = {"wait.mjs": 'const log = await rpc("getapplicationlog", [txid, "All"]);\n',  # review-ok: APPLOG-TRIGGER the test input
               "w.py": 'r = rpc(url, "getapplicationlog", [h, "System"])\n',  # review-ok: APPLOG-TRIGGER the test input
               "W.cs.md": "var log = await client.GetApplicationLogAsync(hash, TriggerType.All);\n"}  # review-ok: APPLOG-TRIGGER the test input
        self.assertEqual(sorted(f[2] for f in run(review_sends, bad) if f[0] == "APPLOG-TRIGGER"), ["W.cs.md", "w.py", "wait.mjs"])
        ok = {"wait.mjs": 'const log = await rpc("getapplicationlog", [txid]);\n',
              "w.py": 'r = rpc(url, "getapplicationlog", [h, "OnPersist"])\n'}
        self.assertEqual(run(review_sends, ok), [])

    def test_agent_uri_neofs_testnet_g202(self):
        t5 = "https://rest.t5.fs.neo.org/v1/objects/C/by_attribute/FilePath/agent.json"
        bad = {"agent.config.json": '{"metadataStorage": "uri", "metadataUri": "%s"}\n' % t5,  # review-ok: AGENT-URI-NEOFS-TESTNET the test input
               "set.mjs": 'const uri = "%s";\nawait wallet.writeContract({ functionName: "setAgentURI", args: [id, uri] });\n' % t5}  # review-ok: AGENT-URI-NEOFS-TESTNET the test input
        self.assertEqual(sorted(f[2] for f in run(review_web, bad) if f[0] == "AGENT-URI-NEOFS-TESTNET"), ["agent.config.json", "set.mjs"])
        ok = {"agent.config.json": '{"metadataStorage": "uri", "metadataUri": "https://agents.example.org/a.json"}\n',
              "page.js": 'const site = "%s";\n' % t5,
              "set.mjs": 'await wallet.writeContract({ functionName: "setAgentURI", args: [id, "https://rest.fs.neo.org/v1/objects/C/by_id/O"] });\n'}
        self.assertEqual([f for f in run(review_web, ok) if f[0] == "AGENT-URI-NEOFS-TESTNET"], [])

    def test_multitransfer_args_g201(self):
        # G201: neo-go v0.124.0 refused these on a privnet (scripts/probes/neogo-multitransfer/run.sh).
        bad = {"a.sh": 'LIST="GAS:$A:1 GAS:$B:1"\nneo-go wallet nep17 multitransfer -r "$R" --from "$F" --force "$LIST"\n',  # review-ok: MULTITRANSFER-ARGS the test input
               "b.sh": 'neo-go wallet nep17 multitransfer -r "$R" --from "$F" GAS:$A:1 GAS:$B:1 --force\n',  # review-ok: MULTITRANSFER-ARGS the test input
               "c.zsh": 'LIST="GAS:$A:1 GAS:$B:1"\nneo-go wallet nep17 multitransfer -r $R --from $F --force $LIST\n',  # review-ok: MULTITRANSFER-ARGS the test input
               "d.sh": 'LIST="$(cat recipients.txt)"\nneo-go wallet nep17 multitransfer -r "$R" --from "$F" --force "$LIST"\n',  # review-ok: MULTITRANSFER-ARGS the test input
               "e.md": "Run `neo-go wallet nep17 multitransfer -r $R --from $F GAS:A:1 GAS:B:2 --await`.\n"}  # review-ok: MULTITRANSFER-ARGS the test input
        self.assertEqual(sorted(f[2] for f in run(review_sends, bad) if f[0] == "MULTITRANSFER-ARGS"),
                         ["a.sh", "b.sh", "c.zsh", "d.sh", "e.md"])
        ok = {"a.sh": 'ONE="GAS:$A:1"\nneo-go wallet nep17 multitransfer -r "$R" --wallet-config w.yml --from "$F" --force --await "$ONE"\n',
              "b.sh": 'neo-go wallet nep17 multitransfer -r "$R" --from $MS --force --out tx.json \\\n  NEO:$A:10 GAS:$B:2 >mt.log 2>&1\n',
              "c.zsh": 'LIST=(GAS:$A:1 GAS:$B:1)\nneo-go wallet nep17 multitransfer -r $R --from $F --force "${LIST[@]}" -- "$F:Global"\n',
              "d.sh": 'LIST="GAS:$A:1 GAS:$B:1"\nneo-go wallet nep17 multitransfer -r "$R" --from "$F" --force $LIST\n'}
        self.assertEqual([f for f in run(review_sends, ok) if f[0] == "MULTITRANSFER-ARGS"], [])

    def test_forge_flag_after_constructor_args(self):
        # G184: forge 1.10.1 deployed T("x", "--json") from `--constructor-args x --json`.
        bad = "forge create src/T.sol:T --rpc-url $R --account deployer --broadcast --constructor-args x --json\n"  # review-ok: FORGE-ARGS-NOT-LAST the test input
        self.assertEqual(rules(run(review_sends, {"deploy.sh": bad})), ["FORGE-ARGS-NOT-LAST"])
        cont = "forge create src/T.sol:T --rpc-url $R \\\n  --constructor-args 1000 \\\n  --broadcast\n"  # review-ok: FORGE-ARGS-NOT-LAST the test input
        self.assertEqual(rules(run(review_sends, {"deploy.sh": cont})), ["FORGE-ARGS-NOT-LAST"])
        good = ("forge create src/T.sol:T --rpc-url $R --account deployer --broadcast --priority-gas-price 20gwei "
                "--gas-price 40gwei --constructor-args 1000 -5 | tee d.log\n"
                "forge create src/T.sol:T --broadcast --constructor-args-path args.txt --json\n")
        self.assertEqual(run(review_sends, {"deploy.sh": good}), [])
        md = "Deploy: `forge create src/T.sol:T --broadcast --constructor-args \"a b\"` then read it back.\n"
        self.assertEqual(run(review_sends, {"r.md": md}), [])


class Solidity(unittest.TestCase):
    def test_classics(self):
        bad = """// SPDX-License-Identifier: MIT
            pragma solidity ^0.8.31;
            contract V {
                mapping(address => uint256) public credit;
                function withdraw() external {
                    require(tx.origin == msg.sender);
                    uint256 a = credit[msg.sender];
                    (bool ok, ) = msg.sender.call{value: a}("");
                    require(ok);
                    credit[msg.sender] = 0;
                }
                function pay(address to) external { to.call{value: 1}(""); }
                function tip(address payable to) external { to.transfer(1); }
                function roll() external view returns (uint256) { return uint256(keccak256(abi.encodePacked(block.timestamp))) % 6; }
            }"""
        r = rules(run(review_neox, {"src/V.sol": bad}))
        for rule in ("SOL-TX-ORIGIN", "SOL-REENTRANCY", "SOL-UNCHECKED-CALL", "SOL-TRANSFER-SEND", "SOL-WEAK-RANDOM"):
            self.assertIn(rule, r)
        good = """// SPDX-License-Identifier: MIT
            pragma solidity ^0.8.31;
            contract V {
                mapping(address => uint256) public credit;
                function withdraw() external {
                    uint256 a = credit[msg.sender];
                    credit[msg.sender] = 0;
                    (bool ok, ) = msg.sender.call{value: a}("");
                    require(ok);
                }
            }"""
        self.assertEqual(run(review_neox, {"src/V.sol": good}), [])

    def test_block_period_g37(self):
        bad = """pragma solidity ^0.8.31;
            contract R {
                uint256 public endBlock;
                function start() external { endBlock = block.number + 40320; }
                function over() external view returns (bool) { return block.number >= endBlock; }
            }"""
        self.assertEqual(rules(run(review_neox, {"src/R.sol": bad})), ["SOL-BLOCK-PERIOD"])
        good = bad.replace("block.number + 40320", "block.timestamp + 7 days").replace("block.number >= endBlock", "block.timestamp >= endBlock")
        self.assertEqual(rules(run(review_neox, {"src/R.sol": good})), ["SOL-TIMESTAMP"])
        hashed = """pragma solidity ^0.8.31;
            contract H { function h() external view returns (bytes32) { return blockhash(block.number - 1); } }"""
        self.assertNotIn("SOL-BLOCK-PERIOD", rules(run(review_neox, {"src/H.sol": hashed})))
        self.assertEqual(run(review_neox, {"src/N.sol": "pragma solidity ^0.8.31;\ncontract N { uint256 public b = block.number; }"}), [])

    def test_zero_elapsed_g37(self):
        bad = """pragma solidity ^0.8.31;
            contract Z {
                uint256 public last; uint256 public rate;
                function poke(uint256 amt) external {
                    uint256 elapsed = block.timestamp - last;
                    rate = amt / elapsed;
                    last = block.timestamp;
                }
            }"""
        self.assertIn("SOL-ZERO-ELAPSED", rules(run(review_neox, {"src/Z.sol": bad})))
        direct = bad.replace("amt / elapsed", "amt / (block.timestamp - last)")
        self.assertIn("SOL-ZERO-ELAPSED", rules(run(review_neox, {"src/Z.sol": direct})))
        good = bad.replace("rate = amt / elapsed;", "if (elapsed == 0) return; rate = amt / elapsed;")
        self.assertNotIn("SOL-ZERO-ELAPSED", rules(run(review_neox, {"src/Z.sol": good})))

    def test_evm_version_and_pragma(self):
        self.assertEqual(rules(run(review_neox, {"foundry.toml": "[profile.default]\nevm_version = 'amsterdam'\n"})), ["SOL-EVM-VERSION"])
        self.assertEqual(run(review_neox, {"foundry.toml": "[profile.default]\nevm_version = 'osaka'\n"}), [])
        self.assertIn("SOL-OLD-PRAGMA", rules(run(review_neox, {"src/O.sol": "pragma solidity ^0.6.12;\ncontract O {}"})))
        self.assertEqual(run(review_neox, {"test/V.t.sol": "contract T { function f() public { tx.origin; } }"}), [])


    def test_bridge_message_target_caller_g113(self):
        bad = """pragma solidity ^0.8.31;
            interface IExecutionManager { function executingNonce() external view returns (uint256); }
            contract Target {
                IExecutionManager public executionManager;
                uint256 public last;
                function record(uint256 v) external { last = v; }
            }"""
        self.assertEqual(rules(run(review_neox, {"src/Target.sol": bad})), ["BRIDGE-MSG-CALLER"])
        caller_only = bad.replace("{ last = v; }", "{ require(msg.sender == address(executionManager), \"only bridge\"); last = v; }")
        self.assertEqual(rules(run(review_neox, {"src/Target.sol": caller_only})), ["BRIDGE-MSG-ORIGIN"])
        good = caller_only.replace("last = v; }", "(bytes memory meta, ) = bridge.getEvmMessage(executionManager.executingNonce()); last = v; }")
        self.assertEqual(run(review_neox, {"src/Target.sol": good}), [])
        n3 = CS_HEAD + """public class T : SmartContract {
              static readonly UInt160 ExecutionManager = (UInt160)"0x1c8a07253c148555bb22cfd514ef7f8777b0dfea".ToScriptHash();
              public static void Record(BigInteger v) { Storage.Put(Storage.CurrentContext, "v", v); }
            }"""
        self.assertIn("BRIDGE-MSG-CALLER", rules(run(review_n3, {"T.cs": n3})))
        n3_ok = n3.replace("{ Storage.Put", "{ ExecutionEngine.Assert(Runtime.CallingScriptHash == ExecutionManager); Storage.Put")
        self.assertNotIn("BRIDGE-MSG-CALLER", rules(run(review_n3, {"T.cs": n3_ok})))
        # caller checked but the message's sender never read: any Neo X account can send the call (G113)
        self.assertIn("BRIDGE-MSG-ORIGIN", rules(run(review_n3, {"T.cs": n3_ok})))
        n3_origin = n3_ok.replace("Storage.Put", "var meta = (object[])Contract.Call(MessageBridge, \"getMetadata\", CallFlags.ReadOnly, nonce); Storage.Put")
        self.assertNotIn("BRIDGE-MSG-ORIGIN", rules(run(review_n3, {"T.cs": n3_origin})))
        # a calling-script-hash check for something else on another line is not a caller check
        n3_other = n3.replace("public static void Record", "public static void Other() { ExecutionEngine.Assert(Runtime.CallingScriptHash == GAS.Hash); }\n              public static void Record")
        self.assertIn("BRIDGE-MSG-CALLER", rules(run(review_n3, {"T.cs": n3_other})))


    def test_bridge_caller_check_is_per_line(self):
        # msg.sender used for something else and the ExecutionManager named elsewhere is not a caller check
        # (the rule once split the source on a literal backslash-n, so the whole file counted as one line).
        bad = """pragma solidity ^0.8.31;
            contract Target {
                address public executionManager;
                address public owner = msg.sender;
                uint256 public last;
                function record(uint256 v) external { last = v; }
            }"""
        self.assertEqual(rules(run(review_neox, {"src/Target.sol": bad})), ["BRIDGE-MSG-CALLER"])
        ok = bad.replace("{ last = v; }", "onlyExecutionManager { last = v; }")
        self.assertEqual(rules(run(review_neox, {"src/Target.sol": ok})), ["BRIDGE-MSG-ORIGIN"])

    def test_oracle_gateway_read_g197(self):
        nt = lambda found: [f for f in found if f[0] != "SOL-TIMESTAMP"]   # the deadline's block.timestamp (info)
        head = """pragma solidity ^0.8.31;
            interface IOracleProxy { function getOracleResult(uint256) external view returns (string memory, uint256, bool); }
            contract Wind {
                IOracleProxy constant GW = IOracleProxy(0xce6138E61e5727a318D0DebEaD99Aff24B929131);
                mapping(uint256 => bool) public pending; string public wind;
                function settle(uint256 id) external {
                    require(pending[id], "not ours");
                    (string memory r, uint256 code, bool exists) = GW.getOracleResult(id);
                    BODY
                    pending[id] = false; wind = r;
                }
            }"""
        dl = 'if (block.timestamp > deadline[id]) { pending[id] = false; return; }\n'
        bad = head.replace("BODY", dl)
        self.assertEqual(rules(nt(run(review_neox, {"src/Wind.sol": bad}))), ["ORACLE-GW-UNCHECKED"])
        half = head.replace("BODY", dl + 'require(exists, "no answer yet");')
        self.assertEqual(rules(nt(run(review_neox, {"src/Wind.sol": half}))), ["ORACLE-GW-UNCHECKED"])
        good = head.replace("BODY", dl + 'require(exists, "no answer yet"); if (code != 0) { pending[id] = false; return; }')
        self.assertEqual(nt(run(review_neox, {"src/Wind.sol": good})), [])
        # checked answer but no deadline: a late answer is still used (G197)
        late = head.replace("BODY", 'require(exists, "no answer yet"); if (code != 0) { pending[id] = false; return; }')
        self.assertEqual(nt(run(review_neox, {"src/Wind.sol": late})), [("ORACLE-GW-NO-DEADLINE", "low", "src/Wind.sol", 8)])
        # the interface alone (or the Gateway's own source) is not a read
        iface = "pragma solidity ^0.8.31;\ninterface IOracleProxy { function getOracleResult(uint256) external view returns (string memory, uint256, bool); }"
        self.assertEqual(run(review_neox, {"src/I.sol": iface}), [])

    def test_oracle_gateway_fixed_fee_g206(self):
        head = """pragma solidity ^0.8.31;
            interface IGW { function initiateOracleCall(uint256,bytes calldata,uint256,uint256,uint256,uint256,bool) external payable returns (uint256, uint256); }
            interface IMB { function sendingFee() external view returns (uint256); }
            contract Req {
                IGW constant GW = IGW(0xce6138E61e5727a318D0DebEaD99Aff24B929131);
                IMB constant MB = IMB(0x1212000000000000000000000000000000000009);
                function ask(bytes calldata c) external payable {
                    uint256 fee = FEE;
                    GW.initiateOracleCall{value: msg.value}(0.01 ether, c, 0.2 ether, 0.5 ether, 0.5 ether, fee, false);
                }
            }"""
        fixed = run(review_neox, {"src/Req.sol": head.replace("FEE", "0.1 ether")})
        self.assertEqual([f for f in fixed if f[0] == "ORACLE-GW-FIXED-FEE"], [("ORACLE-GW-FIXED-FEE", "low", "src/Req.sol", 9)])
        live = run(review_neox, {"src/Req.sol": head.replace("FEE", "MB.sendingFee()")})
        self.assertEqual([f for f in live if f[0] == "ORACLE-GW-FIXED-FEE"], [])
        # the Gateway's own interface declaration is not a call
        iface = "pragma solidity ^0.8.31;\ninterface IGW { function initiateOracleCall(uint256,bytes calldata,uint256,uint256,uint256,uint256,bool) external payable returns (uint256, uint256); }"
        self.assertEqual(run(review_neox, {"src/I.sol": iface}), [])

    def test_oracle_gateway_house_pays_g197(self):
        head = """pragma solidity ^0.8.31;
            interface IGW { function initiateOracleCall(uint256,bytes calldata,uint256,uint256,uint256,uint256,bool) external payable returns (uint256, uint256); }
            interface IMB { function sendingFee() external view returns (uint256); }
            contract Req {
                IGW constant GW = IGW(0xce6138E61e5727a318D0DebEaD99Aff24B929131);
                IMB constant MB = IMB(0x1212000000000000000000000000000000000009);
                uint256 total = 1.065 ether; address owner;
                function ask(bytes calldata c) HEAD {
                    GUARD
                    GW.initiateOracleCall{value: VALUE}(0.01 ether, c, 0.2 ether, 0.5 ether, 0.5 ether, MB.sendingFee(), false);
                }
            }"""
        def hp(head_, guard, value):
            src = head.replace("HEAD", head_).replace("GUARD", guard).replace("VALUE", value)
            return [f for f in run(review_neox, {"src/Req.sol": src}) if f[0] == "ORACLE-GW-HOUSE-PAYS"]
        self.assertEqual(hp("external", "", "total"), [("ORACLE-GW-HOUSE-PAYS", "medium", "src/Req.sol", 10)])
        self.assertEqual(hp("public", "", "address(this).balance"), [("ORACLE-GW-HOUSE-PAYS", "medium", "src/Req.sol", 10)])
        self.assertEqual(hp("external payable", 'require(msg.value == total, "fee");', "msg.value"), [])
        self.assertEqual(hp("external", 'require(msg.sender == owner, "owner");', "total"), [])
        self.assertEqual(hp("external onlyOwner", "", "total"), [])
        self.assertEqual(hp("internal", "", "total"), [])   # nothing public reaches it
        # a player check is not an owner check
        hit = [("ORACLE-GW-HOUSE-PAYS", "medium", "src/Req.sol", 10)]
        self.assertEqual(hp("external", 'require(msg.sender == player[r], "player");', "total"), hit)
        self.assertEqual(hp("external", 'require(msg.sender == ownerOf(id), "holder");', "total"), hit)
        self.assertEqual(hp("external onlyPlayer", "", "total"), hit)
        self.assertEqual(hp("external", "if (msg.sender != owner) revert();", "total"), [])
        # through internal helpers
        def via(entry):
            src = head.replace("function ask", entry + " function ask").replace("HEAD", "internal")
            src = src.replace("GUARD", "").replace("VALUE", "total")
            return [f[0] for f in run(review_neox, {"src/Req.sol": src}) if f[0] in ("ORACLE-GW-HOUSE-PAYS", "ORACLE-GW-CALLER-QUERY")]
        self.assertEqual(via('function play() external { _mid(); } function _mid() internal { ask(""); }'), ["ORACLE-GW-HOUSE-PAYS"])
        self.assertEqual(via('function play() external onlyOwner { ask(""); }'), [])
        self.assertEqual(via('function play() external payable { require(msg.value == total); ask(""); }'), [])
        # msg.value booked as the stake, or only checked against 0, doesn't pay for the request
        self.assertEqual(via('function play() external payable { bets[msg.sender] += msg.value; ask(""); }'), ["ORACLE-GW-HOUSE-PAYS"])
        self.assertEqual(via('function play() external payable { require(msg.value > 0); ask(""); }'), ["ORACLE-GW-HOUSE-PAYS"])
        self.assertEqual(via('function play() external payable { require(0 < msg.value); ask(""); }'), ["ORACLE-GW-HOUSE-PAYS"])
        self.assertEqual(via('function play() external payable { uint256 v = msg.value; if (v != total) revert(); ask(""); }'), [])
        self.assertEqual(via('function play() external payable { require(total <= msg.value); ask(""); }'), [])

    def test_oracle_gateway_caller_query_g197(self):
        def q(sig, guard=""):
            src = "pragma solidity ^0.8.31;\ncontract R { address owner;\n" + sig + " { " + guard + \
                  " gw.initiateOracleCall{value: msg.value}(f, build(), g, e, r, mb.sendingFee(), false); } }"
            return [f for f in run(review_neox, {"src/R.sol": src}) if f[0] == "ORACLE-GW-CALLER-QUERY"]
        hit = [("ORACLE-GW-CALLER-QUERY", "medium", "src/R.sol", 3)]
        self.assertEqual(q("function ask(string calldata url, string calldata filter) external payable"), hit)
        self.assertEqual(q("function ask(bytes memory call_) public payable"), hit)
        self.assertEqual(q("function ask(uint256 round) external payable"), [])
        self.assertEqual(q("function ask(string calldata url) external payable", "if (msg.sender != owner) revert();"), [])


class SkippedFolders(unittest.TestCase):
    """review.py skipped every folder named `lib` without a word, so wallet code in web/lib/ got no review."""
    WIF = "KxDgvEKzgSBPPfuVfw67oPQBSjidEiqTHURKSDL1R7yGaGYAeYnr"   # NeoGo's published test key (wallet1)

    def setUp(self):
        import review_lib
        self.lib = review_lib
        review_lib.SKIPPED.clear()

    def test_project_lib_is_reviewed(self):
        for rel in ("src/lib/wallet.js", "web/lib/wallet.js", "lib/wallet.js"):
            self.assertIn(("KEY-IN-PAGE", "high", rel, 1), run(review_web, {rel: f'const k = "{self.WIF}";'}), rel)

    def test_foundry_lib_still_skipped(self):
        bad = "pragma solidity ^0.8.24;\ncontract C { function f() external { selfdestruct(payable(msg.sender)); } }\n"
        files = {"foundry.toml": "[profile.default]\n", "src/C.sol": "pragma solidity ^0.8.24;\ncontract C {}\n",
                 "lib/forge-std/src/Test.sol": bad, "lib/forge-std/foundry.toml": "",
                 "lib/forge-std/x.js": f'const k = "{self.WIF}";'}
        self.assertEqual([f for f in run(review_web, files) if f[2].startswith("lib/")], [])
        self.assertEqual([f for f in run(review_neox, files) if f[2].startswith("lib/")], [])
        # lib/ of submodules with no foundry.toml beside it (contracts/ is the Foundry project one level down).
        sub = {"contracts/lib/forge-std/.git": "gitdir: x\n", "contracts/lib/forge-std/x.js": f'const k = "{self.WIF}";'}
        self.assertEqual(run(review_web, sub), [])

    def test_not_reviewed_list(self):
        import io
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            for rel in ("web/app.js", "dist/bundle.js", "dist/chunk.js", "node_modules/viem/index.js", "build/README.md",
                        "foundry.toml", "lib/forge-std/src/Test.sol"):
                (root / rel).parent.mkdir(parents=True, exist_ok=True)
                (root / rel).write_text("")
            out = io.StringIO()
            self.lib.report(list(review.check([str(root)])), out=out)
            text = out.getvalue()
        self.assertIn("Not reviewed", text)
        self.assertRegex(text, r"dist: 2 source files")
        self.assertRegex(text, r"node_modules: 1 source file \(npm dependencies\)")
        self.assertRegex(text, r"lib: 1 source file \(Foundry dependencies\)")
        self.assertNotIn("build:", text)     # no source files in it: nothing to say


class Templates(unittest.TestCase):
    def test_every_template_passes(self):
        found = apply_suppressions(list(review.check([str(REPO / "templates")])))
        bad = [f.text() for f in found if f.severity in ("high", "medium") and not f.suppressed]
        self.assertEqual(bad, [], "\n" + "\n".join(bad))


if __name__ == "__main__":
    unittest.main(verbosity=1)
