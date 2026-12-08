using System.Collections.Generic;
using System.Numerics;
using Neo;
using Neo.Network.P2P.Payloads;
using Neo.SmartContract.Testing;
using Neo.SmartContract.Testing.Exceptions;

namespace PriceFeed.UnitTests
{
    // Neo.SmartContract.Testing has no oracle node, so nothing ever answers a request here.
    // The callback is called directly, and OnGetCallingScriptHash makes it look as if the
    // Oracle native contract called it (the contract's "only oracle" check reads CallingScriptHash).
    [TestClass]
    public class PriceFeedTests
    {
        const int Decimals = 8;
        const byte Success = 0x00, NotFound = 0x14;   // OracleResponseCode values (n3-services.md §1)
        const int BadResult = 256;                     // PriceFeed.BadResult: not an OracleResponseCode

        TestEngine Engine = null!;
        Neo.SmartContract.Testing.PriceFeed Contract = null!;
        Signer Owner = null!, Bob = null!;

        [TestInitialize]
        public void Setup()
        {
            Engine = new TestEngine(true);
            Owner = TestEngine.GetNewSigner();
            Bob = TestEngine.GetNewSigner();
            Engine.SetTransactionSigners(Owner);
            Contract = Engine.Deploy<Neo.SmartContract.Testing.PriceFeed>(
                Neo.SmartContract.Testing.PriceFeed.Nef, Neo.SmartContract.Testing.PriceFeed.Manifest);
        }

        // Call the callback as the Oracle contract would.
        void Respond(BigInteger nonce, byte code, string result)
        {
            Engine.OnGetCallingScriptHash = (current, expected) =>
                current == Contract.Hash ? Engine.Native.Oracle.Hash : null;
            try { Contract.OnOracleResponse("https://example.com", nonce, code, result); }
            finally { Engine.OnGetCallingScriptHash = null; }
        }

        // state() = [price, updatedBlock, decimals, lastCode, pendingNonce, pendingAt]
        BigInteger S(int i) => (BigInteger)Contract.State![i];

        void SkipBlocks(int n) { for (int i = 0; i < n; i++) Engine.PersistingBlock.Persist(); }

        static void Faults(string reason, System.Action call)
        {
            var e = Assert.ThrowsExactly<TestException>(call);
            StringAssert.Contains(e.Message, reason);
        }

        [TestMethod]
        public void Deploy_OwnerIsTxSender()
        {
            Assert.AreEqual(Owner.Account, Contract.Owner);
            Assert.AreEqual(BigInteger.Zero, S(0));
            Assert.AreEqual(new BigInteger(Decimals), S(2));
            Assert.AreEqual(BigInteger.Zero, S(4));
        }

        [TestMethod]
        [DataRow("[\"12.345\"]", "1234500000")]
        [DataRow("[12.34]", "1234000000")]            // unquoted decimal: JsonDeserialize would FAULT (G77)
        [DataRow("[12]", "1200000000")]
        [DataRow("[\n  \"3.5\"\n]", "350000000")]     // indented, as Neo-Express returns it (G55)
        [DataRow("[\"1.123456789\"]", "112345678")]   // extra fraction digits are truncated
        [DataRow("[\"0.00000001\"]", "1")]
        [DataRow("[0]", "0")]
        [DataRow("[]", "-1")]
        [DataRow("[1,2]", "-1")]
        [DataRow("[-1]", "-1")]
        [DataRow("[1e5]", "-1")]
        [DataRow("[\"1.2.3\"]", "-1")]
        [DataRow("[null]", "-1")]
        [DataRow("", "-1")]
        public void ParsePrice(string text, string expected)
        {
            Assert.AreEqual(BigInteger.Parse(expected), Contract.ParsePrice(text, Decimals));
        }

        [TestMethod]
        public void RequestPrice_OnlyOwner()
        {
            Engine.SetTransactionSigners(Bob);
            Faults("not owner", () => Contract.RequestPrice());
        }

        [TestMethod]
        public void RequestPrice_SetsPendingAndEmits()
        {
            var requested = new List<(BigInteger?, BigInteger?)>();
            Contract.OnRequested += (n, b) => requested.Add((n, b));

            Contract.RequestPrice();

            Assert.AreEqual(1, requested.Count);
            Assert.AreEqual(BigInteger.One, requested[0].Item1);
            Assert.AreEqual(BigInteger.One, S(4));                  // pending nonce
            Assert.AreEqual(requested[0].Item2, S(5));              // pendingAt = block of the request
        }

        [TestMethod]
        public void SecondRequest_FaultsUntilRetryWindow_ThenRetries()
        {
            Contract.RequestPrice();
            var at = S(5);
            Faults("request pending", () => Contract.RequestPrice());

            SkipBlocks(4);
            Faults("request pending", () => Contract.RequestPrice());

            SkipBlocks(1);                                          // now at + RetryAfterBlocks
            Contract.RequestPrice();
            Assert.AreEqual(new BigInteger(2), S(4));
            Assert.AreEqual(at + 5, S(5));
        }

        [TestMethod]
        public void Callback_OnlyOracle()
        {
            Contract.RequestPrice();
            Faults("only oracle", () => Contract.OnOracleResponse("x", BigInteger.One, Success, "[1]"));
        }

        [TestMethod]
        public void Callback_StoresPrice()
        {
            var updates = new List<(BigInteger?, BigInteger?, BigInteger?)>();
            Contract.OnPriceUpdated += (n, p, b) => updates.Add((n, p, b));
            Contract.RequestPrice();

            Respond(1, Success, "[12.34]");

            Assert.AreEqual(1, updates.Count);
            Assert.AreEqual(new BigInteger(1234000000), updates[0].Item2);
            Assert.AreEqual(new BigInteger(1234000000), S(0));
            Assert.AreEqual(BigInteger.Zero, S(3));                 // lastCode
            Assert.AreEqual(BigInteger.Zero, S(4));                 // pending cleared
            Contract.RequestPrice();                                // slot is free again, no wait
            Assert.AreEqual(new BigInteger(2), S(4));
        }

        [TestMethod]
        public void LateAnswer_AfterRetry_IsIgnored()
        {
            var stale = new List<BigInteger?>();
            Contract.OnStaleResponse += n => stale.Add(n);
            Contract.RequestPrice();                                // nonce 1, never answered in time
            SkipBlocks(5);
            Contract.RequestPrice();                                // nonce 2

            Respond(1, Success, "[99]");                            // late answer to nonce 1
            CollectionAssert.AreEqual(new List<BigInteger?> { 1 }, stale);
            Assert.AreEqual(BigInteger.Zero, S(0));
            Assert.AreEqual(new BigInteger(2), S(4));               // still waiting for nonce 2

            Respond(2, Success, "[\"7.5\"]");
            Assert.AreEqual(new BigInteger(750000000), S(0));
            Assert.AreEqual(BigInteger.Zero, S(4));

            Respond(2, Success, "[8]");                             // duplicate answer
            Assert.AreEqual(2, stale.Count);
            Assert.AreEqual(new BigInteger(750000000), S(0));
        }

        [TestMethod]
        public void OracleErrorCode_RecordedAndSlotFreed()
        {
            var failed = new List<(BigInteger?, BigInteger?)>();
            Contract.OnRequestFailed += (n, c) => failed.Add((n, c));
            Contract.RequestPrice();

            Respond(1, NotFound, "");

            Assert.AreEqual((BigInteger)NotFound, failed[0].Item2);
            Assert.AreEqual((BigInteger)NotFound, S(3));
            Assert.AreEqual(BigInteger.Zero, S(4));
            Assert.AreEqual(BigInteger.Zero, S(0));
        }

        [TestMethod]
        public void UnusableResult_RecordedAsBadResult_CallbackHalts()
        {
            Contract.RequestPrice();
            Respond(1, Success, "[]");                              // filter matched nothing
            Assert.AreEqual((BigInteger)BadResult, S(3));
            Assert.AreEqual(BigInteger.Zero, S(4));
        }

        [TestMethod]
        public void G77_JsonDeserialize_FaultsOnDecimal()
        {
            // Why the contract parses text: StdLib.jsonDeserialize rejects JSON numbers with a fraction.
            Assert.ThrowsExactly<TestException>(() => Engine.Native.StdLib.JsonDeserialize(System.Text.Encoding.UTF8.GetBytes("[12.34]")));
            Assert.IsNotNull(Engine.Native.StdLib.JsonDeserialize(System.Text.Encoding.UTF8.GetBytes("[\"12.34\"]")));
        }

        [TestMethod]
        public void Update_OnlyOwner()
        {
            Engine.SetTransactionSigners(Bob);
            Faults("not owner", () => Contract.Update(new byte[] { 0 }, "{}", null));
        }
    }
}
