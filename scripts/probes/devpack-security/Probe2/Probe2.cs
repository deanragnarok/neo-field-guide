using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;
using System.Numerics;

namespace Probe2
{
    // Control: both callbacks check the caller correctly (the documented patterns) and do nothing else.
    [DisplayName("Probe2")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class Probe2 : SmartContract
    {
        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == GAS.Hash, "GAS only");
            StorageMap credits = new(Storage.CurrentContext, 0x01);
            credits.Put(from, (BigInteger)credits.Get(from) + amount);
        }

        public static void OnOracleResponse(string url, object userData, OracleResponseCode code, string result)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, "only the oracle");
            Storage.Put(Storage.CurrentContext, "price", result);
        }
    }
}
