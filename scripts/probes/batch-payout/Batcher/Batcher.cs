using System;
using System.ComponentModel;
using System.Numerics;
using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;

// G187 probe: a contract that holds GAS for several users and pays them out three ways.
//   payAll(to[], amount)      push in one batch, no try: one failing receiver should stop everyone
//   payAllWrapped(to[], amt)  push in one batch, each transfer in try/catch: what can it skip?
//   credit(to[], amount) + withdraw(user)   pull: each user takes their own share in their own tx
// Probe only: never deploy on a public network.
namespace BatchPayout
{
    [DisplayName("Batcher")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class Batcher : SmartContract
    {
        private static readonly byte[] KeyOwner = new byte[] { 0x01 };
        private static readonly byte[] PrefixCredit = new byte[] { 0x02 };

        public delegate void PaidDelegate(UInt160 to, BigInteger amount);
        public delegate void SkippedDelegate(UInt160 to, BigInteger amount, string reason);
        [DisplayName("Paid")] public static event PaidDelegate OnPaid;
        [DisplayName("Skipped")] public static event SkippedDelegate OnSkipped;

        public static void _deploy(object data, bool update)
        {
            if (update) return;
            Storage.Put(Storage.CurrentContext, KeyOwner, Runtime.Transaction.Sender);
        }

        private static void OwnerOnly() =>
            ExecutionEngine.Assert(Runtime.CheckWitness((UInt160)Storage.Get(Storage.CurrentReadOnlyContext, KeyOwner)), "owner only");

        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == GAS.Hash, "GAS only");
        }

        public static BigInteger PayAll(UInt160[] to, BigInteger amount)
        {
            OwnerOnly();
            BigInteger paid = 0;
            foreach (UInt160 t in to)
            {
                ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, t, amount, null), "transfer returned false");
                OnPaid(t, amount);
                paid += 1;
            }
            return paid;
        }

        public static BigInteger PayAllWrapped(UInt160[] to, BigInteger amount)
        {
            OwnerOnly();
            BigInteger paid = 0;
            foreach (UInt160 t in to)
            {
                try
                {
                    if (GAS.Transfer(Runtime.ExecutingScriptHash, t, amount, null)) { OnPaid(t, amount); paid += 1; }
                    else OnSkipped(t, amount, "false");
                }
                catch
                {
                    OnSkipped(t, amount, "caught");
                }
            }
            return paid;
        }

        public static void Credit(UInt160[] to, BigInteger amount)
        {
            OwnerOnly();
            StorageMap credits = new(Storage.CurrentContext, PrefixCredit);
            foreach (UInt160 t in to) credits.Put(t, (BigInteger)credits.Get(t) + amount);
        }

        [Safe]
        public static BigInteger CreditOf(UInt160 user) => (BigInteger)new StorageMap(Storage.CurrentReadOnlyContext, PrefixCredit).Get(user);

        public static bool Withdraw(UInt160 user)
        {
            if (!Runtime.CheckWitness(user)) return false;
            StorageMap credits = new(Storage.CurrentContext, PrefixCredit);
            BigInteger amount = (BigInteger)credits.Get(user);
            if (amount <= 0) return false;
            credits.Delete(user);  // effects before the transfer
            ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, user, amount, null), "transfer returned false");
            OnPaid(user, amount);
            return true;
        }
    }
}
