using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;
using System.Numerics;

namespace Probe5
{
    // What does the analyzer accept as a guard? Each public method writes storage; only GoodAssert and GoodHelper are safe.
    [DisplayName("Probe5")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class Probe5 : SmartContract
    {
        [Hash160("NVg7LjGcUSrgxgjX3zEgqaksfMaiS8Z6e1")]
        private static readonly UInt160 Owner = default!;

        private static bool IsOwner() => Runtime.CheckWitness(Owner);
        private static void Write(string key) => Storage.Put(Storage.CurrentContext, key, 1);

        public static void GoodAssert() { ExecutionEngine.Assert(Runtime.CheckWitness(Owner)); Write("a"); }
        public static void GoodHelper() { ExecutionEngine.Assert(IsOwner(), "owner only"); Write("b"); }

        // Unsafe: anyone may write.
        public static void BadNone() { Write("c"); }
        public static void BadDropped() { Runtime.CheckWitness(Owner); Write("d"); }
        public static void BadInverted() { if (Runtime.CheckWitness(Owner)) return; Write("e"); }
        public static void BadOneBranch(BigInteger n) { if (n > 0) ExecutionEngine.Assert(Runtime.CheckWitness(Owner)); Write("f"); }
        public static void BadCallerNamesWitness(UInt160 anyone) { ExecutionEngine.Assert(Runtime.CheckWitness(anyone)); Write("g"); }

        // Unsafe: the payment callback compares the caller, but refuses nobody but one contract.
        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash != NEO.Hash);
            Storage.Put(Storage.CurrentContext, from, amount);
        }

        // Lets the owner sign as the contract.
        public static bool Verify() => IsOwner();
    }
}
