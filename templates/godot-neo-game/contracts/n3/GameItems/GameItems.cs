using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;
using System.Numerics;

namespace GameItems
{
    // In-game items as NEP-11 tokens, sold through a game server:
    //   1. the player pays GAS to this contract with an order id as `data`  -> OrderPaid event
    //   2. the game server sees the payment, decides the result, and calls Grant(orderId, kind) as owner
    //   3. the item is minted to whoever paid for that order (stored here, not passed by the server)
    // Anyone can read ownership (balanceOf / tokensOf / properties) without a wallet.
    [DisplayName("GameItems")]
    [ContractDescription("Game items sold through a game server (neo-field-guide Godot template)")]
    [ContractVersion("1.0.0")]
    [ContractPermission(Permission.Any, Method.OnNEP11Payment)]                    // mint/transfer call receivers
    [ContractPermission("0xd2a4cff31913016155e38e474a2c06d08be276cf", "transfer")] // GAS.transfer for Withdraw only
    [SupportedStandards(NepStandard.Nep11)]
    public class GameItems : Nep11Token<ItemState>
    {
        // Own prefixes: never 0x00-0x06, the Nep11Token base uses those (G33).
        private const byte Prefix_Owner = 0xff;
        private const byte Prefix_Price = 0xfe;
        private const byte Prefix_Order = 0xfd;    // orderId -> player who paid
        private const byte Prefix_Granted = 0xfc;  // orderId -> tokenId once granted

        public override string Symbol { [Safe] get => "ITEM"; }

        public delegate void OrderPaidDelegate(ByteString orderId, UInt160 player, BigInteger amount);
        [DisplayName("OrderPaid")]
        public static event OrderPaidDelegate OnOrderPaid = null!;

        public delegate void ItemGrantedDelegate(ByteString orderId, UInt160 player, ByteString tokenId, string kind);
        [DisplayName("ItemGranted")]
        public static event ItemGrantedDelegate OnItemGranted = null!;

        [Safe]
        public static UInt160 GetOwner() => (UInt160)Storage.Get(new[] { Prefix_Owner });

        [Safe]
        public static BigInteger GetPrice() => (BigInteger)Storage.Get(new[] { Prefix_Price });

        [Safe]
        public static UInt160 OrderPlayer(ByteString orderId) => (UInt160)new StorageMap(Storage.CurrentReadOnlyContext, Prefix_Order).Get(orderId);

        [Safe]
        public static ByteString GrantedToken(ByteString orderId) => new StorageMap(Storage.CurrentReadOnlyContext, Prefix_Granted).Get(orderId);

        private static void RequireOwner() =>
            ExecutionEngine.Assert(Runtime.CheckWitness(GetOwner()), "only owner");

        // Step 1: the player's GAS payment. data = order id (16-32 bytes, made by the game server).
        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == GAS.Hash, "GAS only");   // else anyone could fake a payment
            ExecutionEngine.Assert(from is not null && from.IsValid, "no payer");          // GAS minted by a claim has from = null
            ExecutionEngine.Assert(amount == GetPrice(), "wrong amount");
            ByteString orderId = (ByteString)data;
            ExecutionEngine.Assert(orderId is not null && orderId.Length >= 16 && orderId.Length <= 32, "order id 16-32 bytes");
            StorageMap orders = new(Storage.CurrentContext, Prefix_Order);
            ExecutionEngine.Assert(orders.Get(orderId) is null, "order already paid");
            orders.Put(orderId, from!);
            OnOrderPaid(orderId, from!, amount);
        }

        // Step 2: the game server (owner) grants the result of a paid order, once.
        public static ByteString Grant(ByteString orderId, string kind)
        {
            RequireOwner();
            ExecutionEngine.Assert(kind.Length > 0 && kind.Length <= 32, "kind 1-32 chars");
            UInt160 player = OrderPlayer(orderId);
            ExecutionEngine.Assert(player is not null, "order not paid");
            StorageMap granted = new(Storage.CurrentContext, Prefix_Granted);
            ExecutionEngine.Assert(granted.Get(orderId) is null, "order already granted");
            ByteString tokenId = NewTokenId();
            granted.Put(orderId, tokenId);                          // state before the external call (mint calls onNEP11Payment)
            Mint(tokenId, new ItemState { Owner = player, Name = kind, Kind = kind });
            OnItemGranted(orderId, player, tokenId, kind);
            return tokenId;
        }

        public static void SetPrice(BigInteger price)
        {
            RequireOwner();
            ExecutionEngine.Assert(price > 0 && price <= 100_00000000, "price 0-100 GAS");
            Storage.Put(new[] { Prefix_Price }, price);
        }

        public static void Withdraw(UInt160 to, BigInteger amount)
        {
            RequireOwner();
            ExecutionEngine.Assert(to.IsValid && to.NotZero && amount > 0, "bad withdraw");
            ExecutionEngine.Assert(GAS.Transfer(Runtime.ExecutingScriptHash, to, amount, null), "GAS transfer failed");   // G30
        }

        [Safe]
        public override Map<string, object> Properties(ByteString tokenId)
        {
            StorageMap tokens = new(Storage.CurrentReadOnlyContext, Prefix_Token);
            ByteString? raw = tokens[tokenId];
            ExecutionEngine.Assert(raw is not null, "no such token");
            ItemState item = (ItemState)StdLib.Deserialize(raw!);
            return new Map<string, object> { ["name"] = item.Name, ["kind"] = item.Kind };
        }

        // No Verify(): nobody, not even the owner, can sign as this contract and move the GAS players paid.

        public static void _deploy(object data, bool update)
        {
            if (update) return;
            UInt160 owner = Runtime.Transaction.Sender;   // caller here is ContractManagement (G53)
            Storage.Put(new[] { Prefix_Owner }, owner);
            Storage.Put(new[] { Prefix_Price }, 10_000000);   // 0.1 GAS
        }

        public static void Update(ByteString nefFile, string manifest, object? data = null)
        {
            RequireOwner();
            ContractManagement.Update(nefFile, manifest, data);
        }
    }

    public class ItemState : Nep11TokenState   // Owner + Name from the base
    {
        public string Kind = string.Empty;
    }
}
