using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;
using System.ComponentModel;
using System.Numerics;

namespace EvmClaim
{
    // Holds a NEP-17 token and pays it out to people on an allow-list of Ethereum-style addresses (Neo X accounts).
    // Whoever controls the address signs a text with MetaMask (`personal_sign`) that names the N3 recipient; anyone
    // may send the N3 transaction, because the contract checks the signature, not the sender (G211).
    [DisplayName("AllowClaim")]
    [ContractDescription("Claim NEP-17 tokens on N3 with an Ethereum signature")]
    [ContractVersion("1.0.0")]
    [ContractPermission(Permission.Any, "transfer", "symbol", "decimals")]
    public class AllowClaim : SmartContract
    {
        private const byte Prefix_Allowance = 0x01;   // 20-byte address, as Ethereum writes it -> amount
        private const byte Prefix_Claimed = 0x02;     // same key -> the N3 address that was paid. One claim per address, for good
        private const byte Prefix_Token = 0x10;
        private const byte Prefix_Symbol = 0x11;
        private const byte Prefix_Decimals = 0x12;
        private const byte Prefix_Site = 0x13;
        private const byte Prefix_Owner = 0xff;

        public delegate void OnClaimedDelegate(ByteString evmAddress, UInt160 recipient, BigInteger amount);
        [DisplayName("Claimed")]
        public static event OnClaimedDelegate OnClaimed = null!;

        public delegate void OnAllowedDelegate(ByteString evmAddress, BigInteger amount);
        [DisplayName("Allowed")]
        public static event OnAllowedDelegate OnAllowed = null!;

        public delegate void OnAlreadyClaimedDelegate(ByteString evmAddress);
        [DisplayName("AlreadyClaimed")]
        public static event OnAlreadyClaimedDelegate OnAlreadyClaimed = null!;

        // ---------- reads ----------
        [Safe] public static UInt160 GetOwner() => (UInt160)Storage.Get(new[] { Prefix_Owner })!;
        [Safe] public static UInt160 GetToken() => (UInt160)Storage.Get(new[] { Prefix_Token })!;

        // Ethereum addresses are ByteArray parameters, never Hash160: N3 tools reverse a Hash160 (G12, G73).
        [Safe]
        public static BigInteger AllowanceOf(ByteString evmAddress) =>
            (BigInteger)Storage.Get(Key(Prefix_Allowance, evmAddress));

        [Safe]
        public static UInt160? ClaimedTo(ByteString evmAddress) => (UInt160?)Storage.Get(Key(Prefix_Claimed, evmAddress));   // null: not claimed

        // The exact text the holder of evmAddress signs. The page builds the same text itself and refuses to sign if the
        // two differ. It names everything the claim decides: amount, token, recipient, network, this contract, deadline.
        [Safe]
        public static string ClaimMessage(ByteString evmAddress, UInt160 recipient, BigInteger validUntil)
        {
            string amount = Decimal(AllowanceOf(evmAddress), (int)(BigInteger)Storage.Get(new[] { Prefix_Decimals }));
            return "Claim " + amount + " " + (string)Storage.Get(new[] { Prefix_Symbol })! + " on Neo N3\n"
                + "Only sign this on " + (string)Storage.Get(new[] { Prefix_Site })! + " and only if the address after \"To:\" is yours.\n\n"
                + "To: " + Address(recipient) + "\n"
                + "Token: " + Address(GetToken()) + "\n"
                + "Claim contract: " + Address(Runtime.ExecutingScriptHash) + "\n"
                + "Neo N3 network: " + StdLib.Itoa(Runtime.GetNetwork()) + "\n"
                + "For: 0x" + StdLib.HexEncode(evmAddress) + "\n"
                + "Valid until (ms since 1970, UTC): " + StdLib.Itoa(validUntil);
        }

        // ---------- the claim: anyone may send it ----------
        // publicKey: the 64-byte X || Y of the signer (the page recovers it from the signature). The node only gives back
        // the compressed key, and an Ethereum address is a hash of the full one.
        public static void Claim(ByteString evmAddress, UInt160 recipient, BigInteger validUntil, ByteString publicKey, ByteString signature)
        {
            ExecutionEngine.Assert(recipient.IsValid && recipient.NotZero, "invalid recipient");
            ExecutionEngine.Assert(Runtime.Time <= validUntil, "signature expired");      // both in milliseconds (G159)
            ExecutionEngine.Assert(ClaimedTo(evmAddress) is null, "already claimed");
            BigInteger amount = AllowanceOf(evmAddress);
            ExecutionEngine.Assert(amount > 0, "not on the list");
            ExecutionEngine.Assert(IsSigner(evmAddress, ClaimMessage(evmAddress, recipient, validUntil), publicKey, signature), "wrong signature");

            // The address is the replay key, not the signature (a second valid form of it exists, G211). Written before
            // the transfer, which calls the recipient if it is a contract.
            Storage.Put(Key(Prefix_Claimed, evmAddress), recipient);
            Storage.Delete(Key(Prefix_Allowance, evmAddress));
            ExecutionEngine.Assert((bool)Contract.Call(GetToken(), "transfer", CallFlags.All,
                Runtime.ExecutingScriptHash, recipient, amount, null)!, "not enough tokens in the contract");   // G30
            OnClaimed(evmAddress, recipient, amount);
        }

        private static bool IsSigner(ByteString evmAddress, string message, ByteString publicKey, ByteString signature)
        {
            if (publicKey.Length != 64) return false;
            ByteString signedHash = CryptoLib.Keccak256("\x19" + "Ethereum Signed Message:\n" + StdLib.Itoa(message.Length) + message);
            ByteString? recovered = CryptoLib.RecoverSecp256K1(signedHash, signature);
            if (recovered is null) return false;                       // null for anything invalid: check before comparing
            byte[] xy = (byte[])publicKey;
            byte[] prefix = new byte[] { (byte)(xy[63] % 2 == 0 ? 0x02 : 0x03) };
            if ((ByteString)prefix.Concat(xy.Range(0, 32)) != recovered) return false;
            return (ByteString)((byte[])CryptoLib.Keccak256(publicKey)).Range(12, 20) == evmAddress;
        }

        // ---------- owner ----------
        // Sets the amount for each address; 0 takes an address off. An address that has claimed is skipped, so running the
        // same list twice can't pay anyone twice, and nobody can block a correction by claiming before it.
        public static void Allow(ByteString[] evmAddresses, BigInteger amount)
        {
            RequireOwner();
            ExecutionEngine.Assert(amount >= 0, "invalid amount");
            foreach (ByteString a in evmAddresses)
            {
                if (ClaimedTo(a) is not null) { OnAlreadyClaimed(a); continue; }
                if (amount == 0) Storage.Delete(Key(Prefix_Allowance, a));
                else Storage.Put(Key(Prefix_Allowance, a), amount);
                OnAllowed(a, amount);
            }
        }

        // Takes tokens back out, also those promised to people who haven't claimed yet: an owner power to tell users about.
        public static void Withdraw(UInt160 to, BigInteger amount)
        {
            RequireOwner();
            ExecutionEngine.Assert(to.IsValid && to.NotZero && amount > 0, "invalid arguments");
            ExecutionEngine.Assert((bool)Contract.Call(GetToken(), "transfer", CallFlags.All,
                Runtime.ExecutingScriptHash, to, amount, null)!, "transfer failed");
        }

        public static void Update(ByteString nefFile, string manifest, object? data = null)
        {
            RequireOwner();
            ContractManagement.Update(nefFile, manifest, data);
        }

        // Accepts only the token it pays out (G130).
        public static void OnNEP17Payment(UInt160 from, BigInteger amount, object data) =>
            ExecutionEngine.Assert(Runtime.CallingScriptHash == GetToken(), "wrong token");

        // data = [owner, token, site], site = where the page lives, e.g. "claim.example.org". No `verify` method: nobody can sign as this contract.
        public static void _deploy(object data, bool update)
        {
            if (update) return;
            object[] args = (object[])data;
            UInt160 owner = (UInt160)args[0], token = (UInt160)args[1];
            string site = (string)args[2];
            ExecutionEngine.Assert(site.Length > 0 && site.Length <= 100, "site 1-100 bytes");
            ExecutionEngine.Assert(owner.IsValid && owner.NotZero, "invalid owner");
            ExecutionEngine.Assert(ContractManagement.GetContract(token) is not null, "no such token contract");
            string symbol = (string)Contract.Call(token, "symbol", CallFlags.ReadOnly)!;
            BigInteger decimals = (BigInteger)Contract.Call(token, "decimals", CallFlags.ReadOnly)!;
            ExecutionEngine.Assert(symbol.Length > 0 && symbol.Length <= 12, "symbol 1-12 bytes");
            Storage.Put(new[] { Prefix_Owner }, owner);
            Storage.Put(new[] { Prefix_Token }, token);
            Storage.Put(new[] { Prefix_Symbol }, symbol);
            Storage.Put(new[] { Prefix_Decimals }, decimals);
            Storage.Put(new[] { Prefix_Site }, site);
        }

        // ---------- helpers ----------
        private static void RequireOwner() => ExecutionEngine.Assert(Runtime.CheckWitness(GetOwner()), "only owner");

        private static byte[] Key(byte prefix, ByteString evmAddress)
        {
            ExecutionEngine.Assert(evmAddress.Length == 20, "address must be 20 bytes");
            return new byte[] { prefix }.Concat((byte[])evmAddress);
        }

        private static string Address(UInt160 hash) =>
            StdLib.Base58CheckEncode((ByteString)new byte[] { Runtime.AddressVersion }.Concat((byte[])hash));

        // 1050000000 with 8 decimals -> "10.50000000"
        private static string Decimal(BigInteger raw, int decimals)
        {
            if (decimals == 0) return StdLib.Itoa(raw);
            BigInteger unit = BigInteger.Pow(10, decimals);
            string fraction = StdLib.Itoa(unit + raw % unit);          // the leading 1 keeps the zeros
            return StdLib.Itoa(raw / unit) + "." + fraction.Substring(1, decimals);
        }
    }
}
