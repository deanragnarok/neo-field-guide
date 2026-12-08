using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System;
using System.ComponentModel;

namespace Gallery
{
    // Non-divisible NEP-11 collection: owner mints, holders transfer and burn.
    [DisplayName("GalleryNft")]
    [ContractDescription("Example NEP-11 collection (neo-field-guide practice task)")]
    [ContractVersion("1.0.0")]
    [ContractPermission(Permission.Any, Method.OnNEP11Payment)]   // transfer must be able to call receivers
    [SupportedStandards(NepStandard.Nep11)]
    public class GalleryNft : Nep11Token<TokenState>
    {
        private const byte Prefix_Owner = 0xff;   // own prefixes: never 0x00-0x06 (G33)

        public override string Symbol { [Safe] get => "GLRY"; }

        [Safe]
        public static UInt160 GetOwner() => (UInt160)Storage.Get(new[] { Prefix_Owner });

        private static void RequireOwner() =>
            ExecutionEngine.Assert(Runtime.CheckWitness(GetOwner()), "only owner");

        public delegate void OnSetOwnerDelegate(UInt160? previousOwner, UInt160? newOwner);
        [DisplayName("SetOwner")]
        public static event OnSetOwnerDelegate OnSetOwner = null!;

        public static void SetOwner(UInt160 newOwner)
        {
            RequireOwner();
            ExecutionEngine.Assert(newOwner.IsValid && newOwner.NotZero, "invalid owner");
            UInt160 previous = GetOwner();
            Storage.Put(new[] { Prefix_Owner }, newOwner);
            OnSetOwner(previous, newOwner);
        }

        // Returns the new 32-byte tokenId (fits the 43-byte limit, G31).
        public static ByteString Mint(UInt160 to, string name, string description, string image)
        {
            RequireOwner();
            ExecutionEngine.Assert(to.IsValid && to.NotZero, "invalid recipient");
            ExecutionEngine.Assert(name.Length > 0 && name.Length <= 64, "name 1-64 chars");
            ExecutionEngine.Assert(image.Length <= 256 && description.Length <= 256, "field too long");
            ByteString tokenId = NewTokenId();
            Mint(tokenId, new TokenState { Owner = to, Name = name, Description = description, Image = image });
            return tokenId;
        }

        // The base Burn does no authorisation check: only the current holder may burn.
        public static void Burn(ByteString tokenId)
        {
            UInt160 holder = OwnerOf(tokenId);
            ExecutionEngine.Assert(Runtime.CheckWitness(holder), "only holder");
            Nep11Token<TokenState>.Burn(tokenId);
        }

        [Safe]
        public override Map<string, object> Properties(ByteString tokenId)
        {
            StorageMap tokens = new(Storage.CurrentReadOnlyContext, Prefix_Token);
            ByteString? raw = tokens[tokenId];
            ExecutionEngine.Assert(raw is not null, "no such token");
            TokenState token = (TokenState)StdLib.Deserialize(raw!);
            return new Map<string, object>
            {
                ["name"] = token.Name,
                ["description"] = token.Description,
                ["image"] = token.Image
            };
        }

        // No `Verify()`. A `Verify() => CheckWitness(owner)` would let the owner sign *as this contract* and
        // move anything at its address (NFTs minted or sent to it, GAS); scripts/review_n3.py flags it
        // (N3-VERIFY-WITNESS). Test: Nobody_can_sign_as_the_contract.

        public static void _deploy(object data, bool update)
        {
            if (update) return;
            // Caller here is ContractManagement, so use the tx sender (G53) unless an owner is passed.
            UInt160 owner = data is null ? Runtime.Transaction.Sender : (UInt160)data;
            ExecutionEngine.Assert(owner.IsValid && owner.NotZero, "invalid owner");
            Storage.Put(new[] { Prefix_Owner }, owner);
            OnSetOwner(null, owner);
        }

        public static void Update(ByteString nefFile, string manifest, object? data = null)
        {
            RequireOwner();
            ContractManagement.Update(nefFile, manifest, data);
        }
    }

    public class TokenState : Nep11TokenState   // Owner + Name come from the base
    {
        public string Description = string.Empty;
        public string Image = string.Empty;
    }
}
