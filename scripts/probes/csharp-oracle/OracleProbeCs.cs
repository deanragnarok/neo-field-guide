using Neo.SmartContract;
using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;

using System.ComponentModel;

namespace OracleProbe
{
    // Oracle probe for scripts/verify_oracle_neoxp.sh (local chains only).
    // request() records the tx sender; the callback stores the response, the parsed first value
    // and whether CheckWitness(sender) holds inside the callback (depends on the request's witness scope, G74).
    [DisplayName("OracleProbeCs")]
    [ContractDescription("Oracle request/callback probe")]
    public class OracleProbeCs : Neo.SmartContract.Framework.SmartContract
    {
        public static void Request(string url, string filter, long gasForResponse)
        {
            StorageContext ctx = Storage.CurrentContext;
            Storage.Put(ctx, "requester", Runtime.Transaction.Sender);
            Storage.Delete(ctx, "witness"); // a reader can tell when this request's callback has run
            Oracle.Request(url, filter, "onOracleResponse", "probe", gasForResponse);
        }

        public static void OnOracleResponse(string url, object userData, OracleResponseCode code, string result)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, "only oracle");
            StorageContext ctx = Storage.CurrentContext;
            UInt160 requester = (UInt160)Storage.Get(ctx, "requester");
            Storage.Put(ctx, "witness", Runtime.CheckWitness(requester) ? 1 : 0);
            Storage.Put(ctx, "code", (byte)code);
            Storage.Put(ctx, "result", result);
            if (code == OracleResponseCode.Success)
            {
                // the result is the JSONPath output serialised as a JSON array (G55)
                object[] values = (object[])StdLib.JsonDeserialize(result);
                Storage.Put(ctx, "value", (string)values[0]);
            }
        }

        // [code, result, value, witness]; witness is null until the callback for the latest request has run
        [Safe]
        public static object[] Last()
        {
            StorageContext ctx = Storage.CurrentReadOnlyContext;
            return new object[] { Storage.Get(ctx, "code"), Storage.Get(ctx, "result"), Storage.Get(ctx, "value"), Storage.Get(ctx, "witness") };
        }
    }
}
