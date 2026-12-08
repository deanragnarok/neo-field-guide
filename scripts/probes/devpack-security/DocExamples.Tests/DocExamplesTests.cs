using System.Numerics;
using System.Security.Cryptography;
using Neo.SmartContract.Testing;
using Neo.SmartContract.Testing.Exceptions;
using Neo.VM;
using Neo.Extensions;
using Neo;

namespace DocExamples.Tests
{
    [TestClass]
    public class DocExamplesTests
    {
        private TestEngine engine = null!;
        private Neo.SmartContract.Testing.DocExamples c = null!;

        [TestInitialize]
        public void Setup()
        {
            engine = new TestEngine(true);
            engine.SetTransactionSigners(TestEngine.Alice);           // Alice deploys, so she is the owner
            c = engine.Deploy<Neo.SmartContract.Testing.DocExamples>(
                Neo.SmartContract.Testing.DocExamples.Nef, Neo.SmartContract.Testing.DocExamples.Manifest);
        }

        // PRODUCTION-DEPLOYMENT-GUIDE.md: the pause is a static field, so it is gone when the next call starts.
        [TestMethod]
        public void Pause_from_the_guide_does_not_persist()
        {
            Assert.AreEqual("ran", c.GuardedOperation());
            engine.SetTransactionSigners(TestEngine.Bob);
            Assert.ThrowsExactly<TestException>(() => c.Pause(), "only the owner can pause");   // the owner check works
            engine.SetTransactionSigners(TestEngine.Alice);
            c.Pause();                                                                             // HALTs
            engine.SetTransactionSigners(TestEngine.Bob);
            Assert.AreEqual("ran", c.GuardedOperation(), "the contract should be paused, but the next call runs");
        }

        // security-guide.md commit-reveal (with the cast it needs to compile): the commitment is to value + nonce.
        [TestMethod]
        public void Commit_reveal_from_the_guide_accepts_a_different_value()
        {
            BigInteger committedValue = 1, committedNonce = 41;
            byte[] commitment = SHA256.HashData(((BigInteger)(committedValue + committedNonce)).ToByteArray());
            engine.SetTransactionSigners(TestEngine.Bob);
            Assert.IsTrue(c.CommitChoice(commitment));
            Assert.IsTrue(c.RevealChoice(41, 1), "a different value with the same sum is accepted");
            Assert.AreEqual(new BigInteger(41), c.RevealedValue(TestEngine.Bob.Account));
        }

        // runtime-and-randomness.md GetSecureRandom: every input is the same for the whole transaction,
        // so any contract in the same transaction gets the same number before deciding what to do.
        [TestMethod]
        public void Secure_random_from_the_docs_is_known_to_the_caller()
        {
            using ScriptBuilder sb = new();
            sb.EmitDynamicCall(c.Hash, "getSecureRandom");
            sb.EmitDynamicCall(c.Hash, "getSecureRandom");
            sb.Emit(OpCode.NUMEQUAL);
            Assert.IsTrue(engine.Execute(sb.ToArray()).GetBoolean(), "two calls in one transaction return the same number");
        }

        // Fixed-width C# arithmetic wraps without --checked (documented in docs/csharp-syntax/SemanticDifferences.md).
        [TestMethod]
        public void Int_addition_wraps_without_checked()
        {
            Assert.AreEqual(new BigInteger(int.MinValue), c.AddInt(int.MaxValue, 1));
        }
    }
}
