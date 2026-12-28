using System;
using System.ComponentModel;
using System.Numerics;
using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;

namespace PriceFeed
{
    /// Oracle price feed: owner requests, one request pending at a time, retry after RetryAfterBlocks,
    /// stale/late responses ignored by nonce, price stored as fixed point with 8 decimals.
    [DisplayName("PriceFeed")]
    [ContractDescription("Oracle price feed with pending state and retries")]
    [ContractVersion("1.0.0")]
    public class PriceFeed : SmartContract
    {
        // Binance's public market-data host. api.binance.com returns the same JSON to you but fails with code Error (255)
        // from the TestNet oracle nodes (G212): try a new URL with a real request on the target network.
        public const string Url = "https://data-api.binance.vision/api/v3/ticker/price?symbol=NEOUSDT";
        public const string Filter = "$.price";
        public const int Decimals = 8;
        public const uint RetryAfterBlocks = 5;
        public const long GasForResponse = 1_0000_0000; // 1 GAS: covers the response netfee too (G72)
        public const int BadResult = 256;               // lastCode when the result isn't a usable number: outside
                                                        // 0–255 so it can't be mistaken for OracleResponseCode.Error (0xff)

        const string KOwner = "owner", KNonce = "nonce", KPending = "pending", KPendingAt = "pendingAt",
                     KPrice = "price", KUpdated = "updated", KLastCode = "lastCode";

        [DisplayName("Requested")] public static event Action<BigInteger, uint> OnRequested;          // nonce, block
        [DisplayName("PriceUpdated")] public static event Action<BigInteger, BigInteger, uint> OnPriceUpdated; // nonce, price, block
        [DisplayName("RequestFailed")] public static event Action<BigInteger, BigInteger> OnRequestFailed; // nonce, code
        [DisplayName("StaleResponse")] public static event Action<BigInteger> OnStaleResponse;        // nonce

        [Safe] public static UInt160 Owner() => (UInt160)Storage.Get(Storage.CurrentReadOnlyContext, KOwner);

        public static void _deploy(object data, bool update)
        {
            if (update) return;
            Storage.Put(Storage.CurrentContext, KOwner, Runtime.Transaction.Sender);
        }

        public static void RequestPrice()
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner()), "not owner"); // authorise here, not in the callback (G74)
            var ctx = Storage.CurrentContext;
            var pending = Storage.Get(ctx, KPending);
            if (pending is not null)
            {
                uint at = (uint)(BigInteger)Storage.Get(ctx, KPendingAt);
                ExecutionEngine.Assert(Ledger.CurrentIndex >= at + RetryAfterBlocks, "request pending");
            }
            BigInteger nonce = (BigInteger)Storage.Get(ctx, KNonce) + 1;
            Storage.Put(ctx, KNonce, nonce);
            Storage.Put(ctx, KPending, nonce);
            Storage.Put(ctx, KPendingAt, Ledger.CurrentIndex);
            Oracle.Request(Url, Filter, "onOracleResponse", nonce, GasForResponse);
            OnRequested(nonce, Ledger.CurrentIndex);
        }

        public static void OnOracleResponse(string url, object userData, OracleResponseCode code, string result)
        {
            ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, "only oracle");
            var ctx = Storage.CurrentContext;
            BigInteger nonce = (BigInteger)userData;
            var pending = Storage.Get(ctx, KPending);
            if (pending is null || (BigInteger)pending != nonce) { OnStaleResponse(nonce); return; }
            Storage.Delete(ctx, KPending);
            Storage.Delete(ctx, KPendingAt);
            if (code != OracleResponseCode.Success)
            {
                Storage.Put(ctx, KLastCode, (BigInteger)(byte)code);
                OnRequestFailed(nonce, (byte)code);
                return;
            }
            // Don't use StdLib.JsonDeserialize here: a JSON number with a fraction ([12.34]) makes it FAULT
            // ("Decimal value is not allowed") and the answer is lost. Parse the text instead.
            BigInteger price = ParsePrice(result, Decimals);
            if (price <= 0)
            {
                Storage.Put(ctx, KLastCode, BadResult);
                OnRequestFailed(nonce, BadResult);
                return;
            }
            Storage.Put(ctx, KPrice, price);
            Storage.Put(ctx, KUpdated, Ledger.CurrentIndex);
            Storage.Put(ctx, KLastCode, 0);
            OnPriceUpdated(nonce, price, Ledger.CurrentIndex);
        }

        /// Oracle result text -> fixed point. Accepts one non-negative number, quoted or not, inside the
        /// JSON array the oracle sends (G55): ["12.345"], [12.345], [12], or indented. Extra fraction digits
        /// are truncated. Returns -1 for anything else (empty [], several values, negative, exponent, junk).
        public static BigInteger ParsePrice(string result, int decimals)
        {
            BigInteger value = 0;
            int frac = -1, digits = 0;
            for (int i = 0; i < result.Length; i++)
            {
                char c = result[i];
                if (c >= '0' && c <= '9')
                {
                    if (frac >= decimals) continue;
                    value = value * 10 + (c - '0');
                    digits++;
                    if (frac >= 0) frac++;
                }
                else if (c == '.')
                {
                    if (frac >= 0) return -1;
                    frac = 0;
                }
                else if (c == '[' || c == ']' || c == '"' || c == ' ' || c == '\n' || c == '\r' || c == '\t') continue;
                else return -1;
            }
            if (digits == 0) return -1;
            if (frac < 0) frac = 0;
            return value * BigInteger.Pow(10, decimals - frac);
        }

        /// [price, updatedBlock, decimals, lastCode, pendingNonce, pendingAt]
        [Safe]
        public static object[] State()
        {
            var ctx = Storage.CurrentReadOnlyContext;
            return new object[] {
                (BigInteger)Storage.Get(ctx, KPrice), (BigInteger)Storage.Get(ctx, KUpdated), Decimals,
                (BigInteger)Storage.Get(ctx, KLastCode), (BigInteger)Storage.Get(ctx, KPending), (BigInteger)Storage.Get(ctx, KPendingAt) };
        }

        public static void Update(ByteString nef, string manifest, object data)
        {
            ExecutionEngine.Assert(Runtime.CheckWitness(Owner()), "not owner");
            ContractManagement.Update(nef, manifest, data);
        }
    }
}
