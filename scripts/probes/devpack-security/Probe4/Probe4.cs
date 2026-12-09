using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;

namespace Probe4
{
    // An oracle callback's name is whatever Oracle.Request passes, so it need not be onOracleResponse.
    // OnPrice checks its caller correctly; OnRate does not. Neither should get CheckWitness advice:
    // the response transaction is signed by the oracle nodes, so a CheckWitness there always fails.
    [DisplayName("Probe4")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class Probe4 : SmartContract
    {
        private static readonly UInt160 Owner = UInt160.Zero;   // placeholder; only the analysis is run

        public static void RequestPrice(string url)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner), "only owner");
            Oracle.Request(url, "$.price", "onPrice", null, Oracle.MinimumResponseFee);
        }

        public static void RequestRate(string url)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner), "only owner");
            Oracle.Request(url, "$.rate", "onRate", null, Oracle.MinimumResponseFee);
        }

        public static void OnPrice(string url, object userData, OracleResponseCode code, string result)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, "only the oracle");
            Storage.Put(Storage.CurrentContext, "price", result);
        }

        public static void OnRate(string url, object userData, OracleResponseCode code, string result)
        {
            Storage.Put(Storage.CurrentContext, "rate", result);
        }
    }
}
