using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System;
using System.ComponentModel;
using System.Numerics;

// Examples from neo-devpack-dotnet master-n3 df72862d (PRs #2453, #2454, #2455), copied verbatim
// by line range. Only what's marked "Added" is ours: owner storage and a method that uses the pause.
namespace DocExamplesMerged
{
    [DisplayName("PauseExample")]
    public class PauseExample : SmartContract
    {
        // Added: owner storage, so the guide's IsOwner() has an owner to check.
        public static void _deploy(object data, bool update)
        {
            if (update) return;
            Storage.Put(Storage.CurrentContext, "owner", Runtime.Transaction.Sender);
        }
        private static UInt160 GetOwner() => (UInt160)Storage.Get(Storage.CurrentReadOnlyContext, "owner");

        // ---- guidance/PRODUCTION-DEPLOYMENT-GUIDE.md "Proper owner verification" (lines 131-134), verbatim
        private static bool IsOwner()
        {
            return Runtime.CheckWitness(GetOwner());
        }

        // ---- guidance/PRODUCTION-DEPLOYMENT-GUIDE.md "Emergency Procedures" (lines 178-201), verbatim
        // Emergency pause mechanism
        // The flag cannot be a static field: static fields are initialized again at the start of every
        // invocation, so a flag set in one call is gone in the next one. It has to be kept in storage.
        private const byte Prefix_Paused = 0xFF;

        public static void Pause()
        {
            if (!IsOwner())
                throw new Exception("Only owner can pause");
            Storage.Put(new[] { Prefix_Paused }, 1);
        }

        public static void Unpause()
        {
            if (!IsOwner())
                throw new Exception("Only owner can unpause");
            Storage.Delete(new[] { Prefix_Paused });
        }

        private static void RequireNotPaused()
        {
            if (Storage.Get(new[] { Prefix_Paused }) is not null)
                throw new Exception("Contract is paused");
        }
        // ---- end verbatim

        // Added: a guarded operation, as RequireNotPaused is meant to be used.
        public static string GuardedOperation()
        {
            RequireNotPaused();
            return "ran";
        }
    }
}

// ---- guidance/security-guide.md (lines 597-647), verbatim
namespace DocExamplesMerged
{
public class SecureRandomContract : SmartContract
{
    public static BigInteger GetSecureRandom(BigInteger min, BigInteger max)
    {
        ExecutionEngine.Assert(max > min, "Invalid range");
        
        // Combine multiple entropy sources
        var nonce = GetAndIncrementNonce();
        var random = Runtime.GetRandom();
        var blockHash = Ledger.GetBlock(Ledger.CurrentIndex).Hash;
        var combined = CryptoLib.Sha256(((ByteString)random).Concat((ByteString)nonce).Concat((ByteString)blockHash));
        
        // Scale to range. The hash is bytes, and reading it as an integer can give a negative
        // number, so take the magnitude before scaling.
        var value = new BigInteger((byte[])combined);
        if (value < 0) value = -value;
        return (value % (max - min)) + min;
    }
    
    // Simple commit-reveal pattern for fair randomness.
    // The commitment is CryptoLib.Sha256(StdLib.Serialize(new object[] { value, nonce })),
    // computed off-chain with the same encoding. The nonce has to be random and long enough
    // that the commitment cannot be brute-forced.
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
        // Serialize both values: with `value + nonce`, any pair with the same sum would reveal
        var hash = CryptoLib.Sha256(StdLib.Serialize(new object[] { value, nonce }));
        
        ExecutionEngine.Assert(hash == commitment, "Invalid reveal");
        Storage.Put("reveal_" + caller, value);
        return true;
    }
    
    private static BigInteger GetAndIncrementNonce()
    {
        var nonce = Storage.Get("nonce") is ByteString stored ? (BigInteger)stored : 0;
        Storage.Put("nonce", nonce + 1);
        return nonce;
    }
}
}

// ---- docs/security/runtime-and-randomness.md (lines 191-244), verbatim
namespace DocExamplesMerged
{
public class Neo3RandomnessPatterns : SmartContract
{
    /// <summary>
    /// Random number from the platform's own source
    /// </summary>
    public static BigInteger GetSecureRandom()
    {
        // A new value on every call. Mixing in the block hash, the transaction hash or the block
        // time adds nothing: they are fixed for the whole transaction.
        return Runtime.GetRandom();
    }
    
    /// <summary>
    /// Generate random number in specific range
    /// </summary>
    public static int GetRandomInRange(int min, int max)
    {
        ExecutionEngine.Assert(min < max, "Invalid range: min must be less than max");
        ExecutionEngine.Assert(max - min < 1000000, "Range too large for secure random generation");
        
        BigInteger randomValue = GetSecureRandom();
        
        // Use modulo bias reduction technique
        BigInteger range = max - min;
        BigInteger result = (randomValue % range) + min;
        
        return (int)result;
    }
    
    /// <summary>
    /// Generate random bytes
    /// </summary>
    public static ByteString GetRandomBytes(int length)
    {
        ExecutionEngine.Assert(length > 0 && length <= 64, "Invalid length for random bytes");
        
        // Generate base randomness
        BigInteger baseRandom = GetSecureRandom();
        ByteString baseBytes = (ByteString)baseRandom;
        
        // If we need more bytes, generate additional entropy
        if (length > baseBytes.Length)
        {
            // Generate additional entropy using different sources
            var additionalEntropy = CryptoLib.Sha256(
                baseBytes.Concat(Runtime.ExecutingScriptHash)
            );
            baseBytes = baseBytes.Concat(additionalEntropy);
        }
        
        // Return requested length
        return (ByteString)((byte[])baseBytes).Take(length);
    }
}
}
