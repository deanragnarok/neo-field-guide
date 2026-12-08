using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;
using System.Numerics;

namespace Probe
{
    // Small probe for nccs --security-analysis. Each method is one case.
    [DisplayName("Probe")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class Probe : SmartContract
    {
        private const string KeyOwner = "owner";

        public static void _deploy(object data, bool update)
        {
            if (update) return;
            Storage.Put(Storage.CurrentContext, KeyOwner, Runtime.Transaction.Sender);
        }

        [Safe] public static UInt160 Owner() => (UInt160)Storage.Get(Storage.CurrentReadOnlyContext, KeyOwner);

        // A: read-only native call (Ledger) then a storage write. Ledger cannot call back.
        public static void A_LedgerThenWrite()
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner()), "only owner");
            Storage.Put(Storage.CurrentContext, "height", Ledger.CurrentIndex);
        }

        // B: pure native call (CryptoLib) then a storage write. CryptoLib cannot call back.
        public static void B_HashThenWrite(ByteString data)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner()), "only owner");
            Storage.Put(Storage.CurrentContext, "hash", CryptoLib.Sha256(data));
        }

        // C: GAS.Transfer then a storage write. The recipient's onNEP17Payment can re-enter: a real finding.
        public static void C_PayThenWrite(UInt160 to, BigInteger amount)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner()), "only owner");
            ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, to, amount, null), "transfer failed");
            Storage.Put(Storage.CurrentContext, "paid", amount);
        }

        // D: oracle request + callback that checks the caller is the Oracle contract (the documented pattern).
        public static void D_Request(string url)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner()), "only owner");
            Oracle.Request(url, "$.price", "onOracleResponse", null, Oracle.MinimumResponseFee);
        }

        public static void OnOracleResponse(string url, object userData, OracleResponseCode code, string result)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, "only the oracle");
            if (code != OracleResponseCode.Success) return;
            Storage.Put(Storage.CurrentContext, "price", result);
        }

        // E: CheckWitness of an account the caller chooses: passes for anyone who signs as `who`.
        public static void E_WrongWitness(UInt160 who, BigInteger value)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(who), "no witness");
            Storage.Put(Storage.CurrentContext, "config", value);
        }

        // F: payment callback that compares CallingScriptHash with the wrong contract (NEO instead of GAS).
        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == NEO.Hash, "GAS only");
            StorageMap credits = new(Storage.CurrentContext, 0x01);
            credits.Put(from, (BigInteger)credits.Get(from) + amount);
        }

        // G: owner-signed verify: the owner can sign as this contract (spend its GAS).
        public static bool Verify() => Runtime.CheckWitness(Owner());
    }
}
