using System.Numerics;
using System.Security.Cryptography;
using Neo;
using Neo.SmartContract;
using Neo.SmartContract.Testing;
using Neo.SmartContract.Testing.Exceptions;
using Neo.VM;
using Neo.VM.Types;
using Neo.Extensions;
using Pause = Neo.SmartContract.Testing.PauseExample;
using SecureRandom = Neo.SmartContract.Testing.SecureRandomContract;
using Patterns = Neo.SmartContract.Testing.Neo3RandomnessPatterns;

namespace DocExamplesMerged.Tests
{
    // The examples as fixed in neo-devpack-dotnet master-n3 df72862d (PRs #2453, #2454, #2455).
    [TestClass]
    public class DocExamplesMergedTests
    {
        private TestEngine engine = null!;

        [TestInitialize]
        public void Setup()
        {
            engine = new TestEngine(true);
            engine.SetTransactionSigners(TestEngine.Alice);   // Alice deploys, so she is the owner
        }

        // #2453: the pause flag is in storage, so it lasts until Unpause.
        [TestMethod]
        public void Pause_persists_across_transactions()
        {
            var c = engine.Deploy<Pause>(Pause.Nef, Pause.Manifest);
            engine.SetTransactionSigners(TestEngine.Bob);
            Assert.AreEqual("ran", c.GuardedOperation());
            Assert.ThrowsExactly<TestException>(() => c.Pause(), "only the owner can pause");
            engine.SetTransactionSigners(TestEngine.Alice);
            c.Pause();
            engine.SetTransactionSigners(TestEngine.Bob);
            var e = Assert.ThrowsExactly<TestException>(() => c.GuardedOperation());
            StringAssert.Contains(e.Message, "Contract is paused");
            engine.SetTransactionSigners(TestEngine.Alice);
            c.Unpause();
            engine.SetTransactionSigners(TestEngine.Bob);
            Assert.AreEqual("ran", c.GuardedOperation());
        }

        // The commitment, computed off-chain the way the guide's comment says:
        // Sha256(StdLib.Serialize([value, nonce])). Neo's BinarySerializer is StdLib.serialize's encoding.
        private static byte[] Commitment(BigInteger value, BigInteger nonce) =>
            SHA256.HashData(BinarySerializer.Serialize(
                new Neo.VM.Types.Array(new StackItem[] { new Integer(value), new Integer(nonce) }),
                ExecutionEngineLimits.Default));

        // #2454: a reveal must match the committed value and nonce; the same sum no longer reveals.
        [TestMethod]
        public void Commit_reveal_accepts_only_the_committed_pair()
        {
            var c = engine.Deploy<SecureRandom>(SecureRandom.Nef, SecureRandom.Manifest);
            engine.SetTransactionSigners(TestEngine.Bob);
            Assert.IsTrue(c.CommitChoice(Commitment(1, 41)));
            Assert.ThrowsExactly<TestException>(() => c.RevealChoice(41, 1), "same sum, other value");
            Assert.ThrowsExactly<TestException>(() => c.RevealChoice(2, 40), "same sum, other pair");
            Assert.IsTrue(c.RevealChoice(1, 41));
        }

        // #2454: the range function now compiles and runs; the sign fix keeps results in range.
        [TestMethod]
        public void Range_random_from_the_guide_stays_in_range()
        {
            var c = engine.Deploy<SecureRandom>(SecureRandom.Nef, SecureRandom.Manifest);
            for (int i = 0; i < 40; i++)
            {
                var v = c.GetSecureRandom(10, 20)!.Value;
                Assert.IsTrue(v >= 10 && v < 20, $"out of range: {v}");
            }
        }

        // #2455: GetSecureRandom is Runtime.GetRandom, so two calls in one transaction differ.
        [TestMethod]
        public void GetRandom_example_differs_within_one_transaction()
        {
            var c = engine.Deploy<Patterns>(Patterns.Nef, Patterns.Manifest);
            using ScriptBuilder sb = new();
            sb.EmitDynamicCall(c.Hash, "getSecureRandom");
            sb.EmitDynamicCall(c.Hash, "getSecureRandom");
            sb.Emit(OpCode.NUMEQUAL);
            Assert.IsFalse(engine.Execute(sb.ToArray()).GetBoolean(), "two calls in one transaction should differ");
            for (int i = 0; i < 40; i++)
            {
                var v = c.GetRandomInRange(5, 9)!.Value;
                Assert.IsTrue(v >= 5 && v < 9, $"out of range: {v}");
            }
        }

        // #2455 regression: GetRandomBytes still accepts up to 64, but GetRandom gives 16 bytes and one
        // 32-byte hash is added, so any length above 48 FAULTs (the old hash-based version returned 64).
        [TestMethod]
        public void GetRandomBytes_faults_above_48()
        {
            var c = engine.Deploy<Patterns>(Patterns.Nef, Patterns.Manifest);
            foreach (int n in new[] { 8, 32, 48 })
                Assert.AreEqual(n, c.GetRandomBytes(n)!.Length);
            foreach (int n in new[] { 49, 64 })
                Assert.ThrowsExactly<TestException>(() => c.GetRandomBytes(n), $"length {n}");
        }
    }
}
