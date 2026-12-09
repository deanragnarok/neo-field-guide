using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;
using System.Numerics;

namespace Probe3
{
    // Both callbacks are missing the caller check: anyone can call them and write storage.
    // The analyzer should report both, with advice to check Runtime.CallingScriptHash.
    [DisplayName("Probe3")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class Probe3 : SmartContract
    {
        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
        {
            StorageMap credits = new(Storage.CurrentContext, 0x01);
            credits.Put(from, (BigInteger)credits.Get(from) + amount);
        }

        public static void OnOracleResponse(string url, object userData, OracleResponseCode code, string result)
        {
            Storage.Put(Storage.CurrentContext, "price", result);
        }
    }
}
