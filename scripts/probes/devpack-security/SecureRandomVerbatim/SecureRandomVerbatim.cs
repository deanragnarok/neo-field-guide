using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.Numerics;
namespace SecureRandomVerbatim {   // guidance/security-guide.md lines 597-641 verbatim (master-n3 4824489)
public class SecureRandomContract : SmartContract
{
    public static BigInteger GetSecureRandom(BigInteger min, BigInteger max)
    {
        ExecutionEngine.Assert(max > min, "Invalid range");
        
        // Combine multiple entropy sources
        var nonce = GetAndIncrementNonce();
        var random = Runtime.GetRandom();
        var blockHash = Ledger.GetBlock(Ledger.CurrentIndex).Hash;
        var combined = CryptoLib.Sha256(random + nonce + blockHash);
        
        // Scale to range
        var value = new BigInteger(combined);
        return (value % (max - min)) + min;
    }
    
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
        var hash = CryptoLib.Sha256(value + nonce);
        
        ExecutionEngine.Assert(hash == commitment, "Invalid reveal");
        Storage.Put("reveal_" + caller, value);
        return true;
    }
    
    private static BigInteger GetAndIncrementNonce()
    {
        var nonce = (BigInteger)(Storage.Get("nonce") ?? 0);
        Storage.Put("nonce", nonce + 1);
        return nonce;
    }
}
}
