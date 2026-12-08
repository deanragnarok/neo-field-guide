using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;

using System;
using System.ComponentModel;
using System.Numerics;

namespace Neo.SmartContract.Template
{
    // NEP-17 token for the dApp template. Based on `dotnet new neocontractnep17` (devpack 3.11.3),
    // with the placeholders filled in and the demo storage ("Hello") removed.
    [DisplayName(nameof(DemoToken))]
    [ContractAuthor("neo-field-guide", "n/a")]
    [ContractDescription("NEP-17 token for the n3-dapp-nep17 template")]
    [ContractVersion("1.0.0")]
    [ContractPermission(Permission.Any, "onNEP17Payment")]
    [SupportedStandards(NepStandard.Nep17)]
    public class DemoToken : Neo.SmartContract.Framework.Nep17Token
    {
        #region Owner

        private const byte Prefix_Owner = 0xff;   // base class uses 0x00/0x01 (G33)

        [Safe]
        public static UInt160 GetOwner()
        {
            return (UInt160)Storage.Get(new[] { Prefix_Owner });
        }

        private static bool IsOwner() =>
            Runtime.CheckWitness(GetOwner());

        public delegate void OnSetOwnerDelegate(UInt160 previousOwner, UInt160 newOwner);

        [DisplayName("SetOwner")]
        public static event OnSetOwnerDelegate OnSetOwner;

        public static void SetOwner(UInt160 newOwner)
        {
            if (!IsOwner())
                throw new InvalidOperationException("No Authorization!");

            ExecutionEngine.Assert(newOwner.IsValid && newOwner.NotZero, "owner must be valid");

            UInt160 previous = GetOwner();
            Storage.Put(new[] { Prefix_Owner }, newOwner);
            OnSetOwner(previous, newOwner);
        }

        #endregion

        #region NEP17

        public override string Symbol { [Safe] get => "DEMO"; }

        public override byte Decimals { [Safe] get => 8; }

        // Holders burn their own tokens. The devpack template lets the *owner* burn anyone's balance, a power to
        // take holders' tokens that a security review flags (scripts/review_n3.py N3-OWNER-BURN).
        public static new void Burn(UInt160 account, BigInteger amount)
        {
            if (!Runtime.CheckWitness(account))
                throw new InvalidOperationException("No Authorization!");
            Nep17Token.Burn(account, amount);
        }

        public static new void Mint(UInt160 to, BigInteger amount)
        {
            if (!IsOwner())
                throw new InvalidOperationException("No Authorization!");
            Nep17Token.Mint(to, amount);
        }

        #endregion

        // No `Verify()`. The devpack template has `Verify() => IsOwner()`, which lets the owner sign
        // *as this contract* and move anything held at its address (token-standards.md §7).
        // Without a `verify` method nobody can be a witness for the contract.

        // Owner = the Hash160 passed as deploy data, or the deploy tx sender (G53).
        public static void _deploy(object data, bool update)
        {
            if (update) return;

            if (data is null) data = Runtime.Transaction.Sender;
            UInt160 initialOwner = (UInt160)data;
            ExecutionEngine.Assert(initialOwner.IsValid && initialOwner.NotZero, "owner must exists");

            Storage.Put(new[] { Prefix_Owner }, initialOwner);
            OnSetOwner(null, initialOwner);
        }

        // Owner upgrade: kept so bugs can be fixed, but it is full trust in the owner (new code can do
        // anything). If you make this contract hold tokens (add onNEP17Payment), remove it or put it
        // behind a timelock or multisig (README "Making it yours" step 4).
        public static void Update(ByteString nefFile, string manifest, object? data = null)
        {
            if (!IsOwner())
                throw new InvalidOperationException("No authorization.");
            ContractManagement.Update(nefFile, manifest, data);
        }
    }
}
