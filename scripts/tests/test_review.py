#!/usr/bin/env python3
"""Tests for the scripts/review_*.py security checks.

  python3 scripts/tests/test_review.py

Each rule has a flawed snippet it must catch and a fixed one it must pass, mostly taken from the incidents in
knowledge/security-review.md. The last test is the gate: every template under templates/ has no unsilenced
high or medium finding.
"""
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

    def test_random_permissions_manifest(self):
        cs = CS_HEAD + '[ContractPermission(Permission.Any, Method.Any)]\npublic class T : SmartContract {\n public static BigInteger Roll() => Runtime.GetRandom() % 6;\n}'
        r = rules(run(review_n3, {"T.cs": cs}))
        self.assertIn("N3-RANDOM", r)
        self.assertIn("N3-PERMISSION-ANY", r)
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


class Pages(unittest.TestCase):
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
        banner = '<div class="neo-demo-banner">TestNet demo: connect a test wallet account only. This gateway address is shared with other sites (G177).</div>'
        demo = {"web/index.html": f"<head>{meta}</head><body>{banner}<script type=module src=app.js></script></body>",
                "web/app.js": page["web/app.js"], "web/config.json": '{"network": 894710606, "rpc": "https://rpc.t5.n3.nspcc.ru:20331"}', **deploy}
        self.assertEqual(run(review_web, demo), [("WALLET-ON-SHARED-ORIGIN", "info", "deploy.sh", 1)])
        # …refused with a MainNet config (N3 magic, Neo X chain 47763, or a mainnet RPC)
        for cfg in ('{"network": 860833102}', '{"chainId": 47763}', '{"rpc": "https://mainnet1.neo.coz.io:443"}'):
            self.assertEqual(run(review_web, {**demo, "web/config.json": cfg}), [("WALLET-ON-SHARED-ORIGIN", "high", "deploy.sh", 1)], cfg)
        # …and needs both marks on every shipped page
        self.assertEqual(rules(run(review_web, {**demo, "web/index.html": f"<head>{meta}</head><body><p>no banner</p></body>"})), ["WALLET-ON-SHARED-ORIGIN"])
        self.assertEqual(run(review_web, {**demo, "web/index.html": f"<head></head><body>{banner}</body>"})[0][1], "high")
        self.assertEqual(run(review_web, {**demo, "web/other.html": "<body>unmarked page</body>"})[0][1], "high")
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

    def test_evm_version_and_pragma(self):
        self.assertEqual(rules(run(review_neox, {"foundry.toml": "[profile.default]\nevm_version = 'amsterdam'\n"})), ["SOL-EVM-VERSION"])
        self.assertEqual(run(review_neox, {"foundry.toml": "[profile.default]\nevm_version = 'osaka'\n"}), [])
        self.assertIn("SOL-OLD-PRAGMA", rules(run(review_neox, {"src/O.sol": "pragma solidity ^0.6.12;\ncontract O {}"})))
        self.assertEqual(run(review_neox, {"test/V.t.sol": "contract T { function f() public { tx.origin; } }"}), [])


class Templates(unittest.TestCase):
    def test_every_template_passes(self):
        found = apply_suppressions(list(review.check([str(REPO / "templates")])))
        bad = [f.text() for f in found if f.severity in ("high", "medium") and not f.suppressed]
        self.assertEqual(bad, [], "\n" + "\n".join(bad))


if __name__ == "__main__":
    unittest.main(verbosity=1)
