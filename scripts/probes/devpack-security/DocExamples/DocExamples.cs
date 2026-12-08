using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System;
using System.ComponentModel;
using System.Numerics;

namespace DocExamples
{
    // Code copied from neo-devpack-dotnet docs (master-n3 4824489 = v3.11.3 for these files), marked per block.
    // Only the owner storage, IsPausedNow and the int helper are added, to make the examples callable.
    [DisplayName("DocExamples")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class DocExamples : SmartContract
    {
        public static void _deploy(object data, bool update)
        {
            if (update) return;
            Storage.Put(Storage.CurrentContext, "owner", Runtime.Transaction.Sender);
        }
        private static UInt160 GetOwner() => (UInt160)Storage.Get(Storage.CurrentReadOnlyContext, "owner");

        // ---- guidance/PRODUCTION-DEPLOYMENT-GUIDE.md, "Proper owner verification" (lines 130-134), verbatim
        private static bool IsOwner()
        {
            return Runtime.CheckWitness(GetOwner());
        }

        // ---- guidance/PRODUCTION-DEPLOYMENT-GUIDE.md, "Emergency Procedures" (lines 177-199), verbatim
        // Emergency pause mechanism
        private static bool _paused = false;

        public static void Pause()
        {
            if (!IsOwner())
                throw new Exception("Only owner can pause");
            _paused = true;
        }

        public static void Unpause()
        {
            if (!IsOwner())
                throw new Exception("Only owner can unpause");
            _paused = false;
        }

        private static void RequireNotPaused()
        {
            if (_paused)
                throw new Exception("Contract is paused");
        }
        // ---- end verbatim

        // Added: a guarded operation, as the guide's RequireNotPaused is meant to be used.
        public static string GuardedOperation()
        {
            RequireNotPaused();
            return "ran";
        }

        // ---- guidance/security-guide.md, "Simple commit-reveal pattern" (lines 614-634), verbatim
        // Simple commit-reveal pattern for fair randomness
        public static bool CommitChoice(ByteString hashedValue)
        {
            var caller = Runtime.Transaction.Sender;
            ExecutionEngine.Assert(Runtime.CheckWitness(caller), "Access denied");
            Storage.Put("commit_" + caller, hashedValue);
            return true;
        }

        public static bool RevealChoice(BigInteger value, BigInteger nonce)
        {
            var caller = Runtime.Transaction.Sender;
            ExecutionEngine.Assert(Runtime.CheckWitness(caller), "Access denied");
            var commitment = Storage.Get("commit_" + caller);
            var hash = CryptoLib.Sha256((ByteString)(value + nonce));   // CHANGED: the doc's line does not compile (CS1503); smallest fix

            ExecutionEngine.Assert(hash == commitment, "Invalid reveal");
            Storage.Put("reveal_" + caller, value);
            return true;
        }
        // ---- end verbatim

        [Safe] public static BigInteger RevealedValue(UInt160 who) => (BigInteger)Storage.Get("reveal_" + who);

        // ---- docs/security/runtime-and-randomness.md, "Using Neo's Built-in Randomness" (lines 192-212), verbatim
        public static BigInteger GetSecureRandom()
        {
            // Neo N3 provides improved randomness through various sources
            // Combine multiple entropy sources for better security

            // Get current block hash as entropy source
            var currentBlockHash = Ledger.CurrentHash;

            // Get transaction hash
            var txHash = Runtime.Transaction.Hash;

            // Create composite entropy
            ByteString entropy = currentBlockHash
                .Concat(txHash)
                .Concat((ByteString)(System.Numerics.BigInteger)Runtime.Time);

            // Hash the combined entropy
            ByteString randomBytes = CryptoLib.Sha256(entropy);

            return (BigInteger)randomBytes;
        }
        // ---- end verbatim

        // Added: fixed-width arithmetic with the template's default build (no CheckForOverflowUnderflow).
        public static int AddInt(int a, int b) => a + b;
    }
}
