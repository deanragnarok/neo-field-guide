using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Services;
using System;
using System.ComponentModel;
using System.Numerics;

namespace Probe
{
    // Hand-written NEP-17 that breaks the standard: transfer throws where NEP-17 says return false;
    // see README.md for which variant nccs 3.11.3 refuses (G187).
    [DisplayName("UnsafeNep17")]
    [SupportedStandards(NepStandard.Nep17)]
    [ContractPermission(Permission.Any, "onNEP17Payment")]
    public class UnsafeNep17 : SmartContract
    {
        public delegate void OnTransferDelegate(UInt160? from, UInt160? to, BigInteger amount);
        [DisplayName("Transfer")]
        public static event OnTransferDelegate OnTransfer = default!;

        public static string Symbol() => "BAD";
        public static byte Decimals() => 0;
        public static BigInteger TotalSupply() => 0;
        public static BigInteger BalanceOf(UInt160 owner) => (BigInteger)Storage.Get(owner);

        public static bool Transfer(UInt160 from, UInt160 to, BigInteger amount, object data)
        {
            if (!Runtime.CheckWitness(from)) throw new Exception("No authorization.");
            if (BalanceOf(from) < amount) throw new Exception("Insufficient balance.");
            OnTransfer(from, to, amount);
            return true;
        }
    }
}
