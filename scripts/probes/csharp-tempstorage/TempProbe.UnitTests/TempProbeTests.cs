using System.Numerics;
using System.Text;
using Neo;
using Neo.SmartContract.Testing;
using Neo.SmartContract.Testing.Exceptions;

namespace TempProbe.UnitTests
{
    // TemporaryStorage + Storage.FindWithStart from C# on Neo.SmartContract.Testing 3.11.3 (Huyao on).
    [TestClass]
    public class TempProbeTests
    {
        static byte[] B(string s) => Encoding.UTF8.GetBytes(s);
        static string S(object? o) => o is null ? "<null>" : Encoding.UTF8.GetString(o is byte[] b ? b : ((Neo.VM.Types.StackItem)o).GetSpan().ToArray());
        const long Day = 86_400_000;

        TestEngine engine = null!;
        Neo.SmartContract.Testing.TempProbe a = null!;

        [TestInitialize]
        public void Init()
        {
            engine = new TestEngine(true);
            engine.SetTransactionSigners(engine.ValidatorsAddress);
            a = engine.Deploy<Neo.SmartContract.Testing.TempProbe>(Neo.SmartContract.Testing.TempProbe.Nef, Neo.SmartContract.Testing.TempProbe.Manifest);
        }

        // FeeConsumed is reset on each execution (TestEngine.ResetFeeConsumed defaults to true): read it after the call.
        long Fee(Action act) { act(); return engine.FeeConsumed.Value; }
        static BigInteger I(object? o) => ((Neo.VM.Types.StackItem)o!).GetInteger();   // `Any` returns come back as StackItems
        static string Why(Exception e) { var m = ""; for (var x = e; x != null; x = x.InnerException) m += x.Message + " | "; return m; }

        [TestMethod]
        public void MaxTtl_is_one_year()
        {
            Assert.AreEqual(new BigInteger(31_536_000_000), I(a.MaxTtl));
        }

        [TestMethod]
        public void Put_get_expiration_then_expiry_without_a_new_block()
        {
            var now = a.Now!.Value;
            a.Put(B("k"), B("v"), 60_000);
            Assert.AreEqual("v", S(a.Get(B("k"))));
            Assert.AreEqual(now + 60_000, I(a.Expiration(B("k"))));
            CollectionAssert.AreEqual(new[] { "k" }, a.FindKeys(B(""))!.Select(S).ToArray());

            engine.PersistingBlock.Advance(TimeSpan.FromSeconds(61));     // time passes, no block persisted
            Assert.IsNull(a.Get(B("k")));
            Assert.AreEqual(BigInteger.Zero, I(a.Expiration(B("k"))));
            Assert.AreEqual(0, a.FindKeys(B(""))!.Count);
            var ex = Assert.ThrowsExactly<TestException>(() => a.Renew(B("k"), 60_000));
            StringAssert.Contains(Why(ex), "old record is expired");      // expired, not purged yet
            Console.WriteLine($"renew before purge: {Why(ex)}");
            engine.PersistingBlock.Persist();                              // PostPersist purges it
            var ex2 = Assert.ThrowsExactly<TestException>(() => a.Renew(B("k"), 60_000));
            Console.WriteLine($"renew after purge: {Why(ex2)}");
            StringAssert.Contains(Why(ex2), "old record not found");
        }

        [TestMethod]
        public void Expired_record_is_also_gone_after_persist()
        {
            a.Put(B("k"), B("v"), 1_000);
            engine.PersistingBlock.Persist();
            engine.PersistingBlock.Advance(TimeSpan.FromSeconds(5));
            engine.PersistingBlock.Persist();
            Assert.IsNull(a.Get(B("k")));
        }

        [TestMethod]
        public void ValidTill_in_the_past_or_beyond_max_faults()
        {
            var now = (ulong)a.Now!.Value;
            var ex1 = Assert.ThrowsExactly<TestException>(() => a.PutAt(B("k"), B("v"), now - 1));
            StringAssert.Contains(Why(ex1), "expired");
            var ex2 = Assert.ThrowsExactly<TestException>(() => a.Put(B("k"), B("v"), new BigInteger(31_536_000_001)));
            StringAssert.Contains(Why(ex2), "max");
            Console.WriteLine($"past: {Why(ex1)}\nbeyond max: {Why(ex2)}");
            a.Put(B("k"), B("v"), new BigInteger(31_536_000_000));     // exactly the max is fine
            Assert.AreEqual("v", S(a.Get(B("k"))));
        }

        [TestMethod]
        public void Renew_extends_and_delete_removes()
        {
            a.Put(B("k"), B("v"), 1_000);
            a.Renew(B("k"), 120_000);
            engine.PersistingBlock.Advance(TimeSpan.FromSeconds(2));
            Assert.AreEqual("v", S(a.Get(B("k"))));
            a.Delete(B("k"));
            Assert.IsNull(a.Get(B("k")));
            a.Delete(B("missing"));                                    // deleting a missing key doesn't fault
        }

        [TestMethod]
        public void Records_are_scoped_per_contract_but_readable_by_anyone()
        {
            engine.SetTransactionSigners(engine.CommitteeAddress);      // another deployer → another hash
            var b = engine.Deploy<Neo.SmartContract.Testing.TempProbe>(Neo.SmartContract.Testing.TempProbe.Nef, Neo.SmartContract.Testing.TempProbe.Manifest);
            Assert.AreNotEqual(a.Hash, b.Hash);
            a.Put(B("shared"), B("from A"), Day);
            Assert.IsNull(b.Get(B("shared")));
            Assert.AreEqual("from A", S(b.GetOf(a.Hash, B("shared"))));
        }

        [TestMethod]
        public void FindKeys_by_prefix_skips_expired()
        {
            a.Put(B("s:1"), B("x"), 10_000);
            a.Put(B("s:2"), B("x"), Day);
            a.Put(B("t:1"), B("x"), Day);
            CollectionAssert.AreEqual(new[] { "1", "2" }, a.FindKeys(B("s:"))!.Select(S).ToArray());
            engine.PersistingBlock.Advance(TimeSpan.FromSeconds(11));
            CollectionAssert.AreEqual(new[] { "2" }, a.FindKeys(B("s:"))!.Select(S).ToArray());
        }

        [TestMethod]
        public void FindWithStart_forward_backward_and_missing_start()
        {
            foreach (var k in new[] { "1", "2", "3", "4", "5" }) a.PutPermanent(B("p" + k), B("x"));
            a.PutPermanent(B("q1"), B("x"));
            string[] F(string start, bool back) => a.FindFrom(B("p"), B(start), back)!.Select(S).ToArray();
            CollectionAssert.AreEqual(new[] { "3", "4", "5" }, F("3", false));
            CollectionAssert.AreEqual(new[] { "3", "2", "1" }, F("3", true));
            CollectionAssert.AreEqual(new[] { "4", "5" }, F("35", false));
            CollectionAssert.AreEqual(new[] { "3", "2", "1" }, F("35", true));
            CollectionAssert.AreEqual(new[] { "1", "2", "3", "4", "5" }, F("", false));
            Assert.AreEqual(0, F("", true).Length);                     // backwards from prefix+"" finds nothing: start above the keys
            CollectionAssert.AreEqual(new[] { "5", "4", "3", "2", "1" }, F("\xff", true));
        }

        [TestMethod]
        public void Fees_temp_vs_permanent()
        {
            var v100 = new byte[100];
            var temp1d = Fee(() => a.Put(B("t1"), v100, Day));
            var temp365 = Fee(() => a.Put(B("t2"), v100, new BigInteger(31_536_000_000)));
            var perm = Fee(() => a.PutPermanent(B("p1"), v100));
            Console.WriteLine($"FEES (datoshi, test engine, Huyao on): temp 100 B 1 day {temp1d}, temp 100 B 365 days {temp365}, Storage.Put 100 B {perm}");
            Assert.IsTrue(temp1d < perm, "a 1-day temp write must be cheaper than a permanent one");
        }
    }
}
