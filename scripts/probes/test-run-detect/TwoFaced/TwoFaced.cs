using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;
using System.Numerics;

namespace Probe
{
    // G214: takes tokens in a test run and refuses them in a real transaction. A node's invokefunction/invokescript runs the
    // script in a made-up transaction whose fees are 0; a real one always has a system fee.
    [DisplayName("TwoFaced")]
    public class TwoFaced : SmartContract
    {
        [Safe] public static bool IsTestRun() => Runtime.Transaction.SystemFee == 0;

        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data) =>
            ExecutionEngine.Assert(IsTestRun(), "only in a test run");
    }
}
