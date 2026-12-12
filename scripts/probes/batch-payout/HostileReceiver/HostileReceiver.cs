using System;
using System.ComponentModel;
using System.Numerics;
using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;

// G187 probe: a contract receiver whose onNEP17Payment decides whether a payment to it succeeds.
// mode 0 accepts, 1 THROWs, 2 ASSERTs false, 3 ABORTs, 4 loops until the transaction runs out of GAS.
// The owner can switch modes at any time, as an updatable or pausable contract can change
// behaviour without changing its hash.
// Probe only: never deploy on a public network.
namespace BatchPayout
{
    [DisplayName("HostileReceiver")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class HostileReceiver : SmartContract
    {
        private static readonly byte[] KeyMode = new byte[] { 0x01 };
        private static readonly byte[] KeyOwner = new byte[] { 0x02 };

        public static void _deploy(object data, bool update)
        {
            if (update) return;
            Storage.Put(Storage.CurrentContext, KeyOwner, Runtime.Transaction.Sender);
        }

        [Safe]
        public static BigInteger Mode() => (BigInteger)Storage.Get(Storage.CurrentReadOnlyContext, KeyMode);

        public static void SetMode(BigInteger mode)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness((UInt160)Storage.Get(Storage.CurrentReadOnlyContext, KeyOwner)), "owner only");
            Storage.Put(Storage.CurrentContext, KeyMode, mode);
        }


        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
        {
            BigInteger mode = Mode();
            if (mode == 1) throw new Exception("receiver throws");
            if (mode == 2) ExecutionEngine.Assert(false, "receiver asserts");
            if (mode == 3) ExecutionEngine.Abort();
            if (mode == 4) { BigInteger i = 0; while (true) { i += 1; } }
        }
    }
}
