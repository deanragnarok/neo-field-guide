using System.Numerics;
using System.Text;
using Neo;
using Neo.Cryptography;
using Neo.Cryptography.ECC;
using Neo.Extensions;
using Neo.Network.P2P.Payloads;
using Neo.SmartContract.Testing;
using Neo.Wallets;
using Neo.SmartContract.Testing.Exceptions;
using ClaimContract = Neo.SmartContract.Testing.AllowClaim;

namespace AllowClaim.UnitTests
{
    // GAS stands in for the paid-out token. Signatures are made here with two published test keys (the first two dev
    // accounts of Anvil and Hardhat): anyone knows them, never send anything to them on a real network.
    [TestClass]
    public class AllowClaimTests
    {
        private static readonly byte[] KeyA = Convert.FromHexString("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // published Anvil dev key 0
        private static readonly byte[] KeyB = Convert.FromHexString("59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // published Anvil dev key 1
        private static readonly byte[] EvmA = Convert.FromHexString("f39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
        private static readonly byte[] EvmB = Convert.FromHexString("70997970C51812dc3A010C7d01b50e0d17dc79C8");
        private static readonly BigInteger N = BigInteger.Parse("0FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", System.Globalization.NumberStyles.HexNumber);
        private const long Ten = 10_0000_0000;

        private readonly TestEngine Engine = new(true);
        private readonly Signer Owner = TestEngine.GetNewSigner(), Bob = TestEngine.GetNewSigner(), Relayer = TestEngine.GetNewSigner();
        private readonly ClaimContract Contract;
        private BigInteger InAnHour => new BigInteger((long)Engine.PersistingBlock.Timestamp.TotalMilliseconds + 3_600_000);

        public AllowClaimTests()
        {
            Engine.Fee = 1000_0000_0000;
            Engine.SetTransactionSigners(Engine.ValidatorsAddress);
            foreach (var s in new[] { Owner, Relayer }) Engine.Native.GAS.Transfer(Engine.ValidatorsAddress, s.Account, 1000_0000_0000);
            Engine.SetTransactionSigners(Owner);
            Contract = Deploy();
            Contract.Allow(new object[] { EvmA }, Ten);
            Engine.SetTransactionSigners(Relayer);      // from here on, somebody who has no say in the claim
        }

        private ClaimContract Deploy(string? name = null)
        {
            var manifest = Neo.SmartContract.Manifest.ContractManifest.Parse(ClaimContract.Manifest.ToJson().ToString());
            if (name is not null) manifest.Name = name;
            var c = Engine.Deploy<ClaimContract>(ClaimContract.Nef, manifest, new object[] { Owner.Account, Engine.Native.GAS.Hash, "claim.example.org" });
            Engine.Native.GAS.Transfer(Owner.Account, c.Hash, 100_0000_0000);
            return c;
        }

        // personal_sign, as MetaMask does it: r || s || v and the 64-byte public key
        private static (byte[] pub, byte[] sig) PersonalSign(byte[] key, string text)
        {
            byte[] msg = Encoding.UTF8.GetBytes(text);
            byte[] full = Encoding.UTF8.GetBytes("\u0019Ethereum Signed Message:\n" + msg.Length).Concat(msg).ToArray();
            byte[] rs = Crypto.Sign(full, key, ECCurve.Secp256k1, HashAlgorithm.Keccak256);
            ECPoint pub = ECCurve.Secp256k1.G * key;
            foreach (byte v in new byte[] { 27, 28 })
            {
                byte[] sig = rs.Append(v).ToArray();
                if (Crypto.ECRecover(sig, full.Keccak256()).Equals(pub)) return (pub.EncodePoint(false)[1..], sig);
            }
            throw new InvalidOperationException("no recovery id fits");
        }

        private static byte[] Twin(byte[] sig)   // the second valid signature anyone can make (G211)
        {
            var s = new BigInteger(sig.AsSpan(32, 32), isUnsigned: true, isBigEndian: true);
            byte[] t = (N - s).ToByteArray(isUnsigned: true, isBigEndian: true);
            byte[] r = (byte[])sig.Clone();
            Array.Clear(r, 32, 32); t.CopyTo(r, 64 - t.Length); r[64] = (byte)(55 - sig[64]);
            return r;
        }

        private void Refused(string why, Action a)
        {
            var e = Assert.ThrowsExactly<TestException>(a);
            StringAssert.Contains(e.ToString(), why);
        }

        [TestMethod]
        public void Message_names_everything_the_claim_decides()
        {
            string text = Contract.ClaimMessage(EvmA, Bob.Account, 1767200000000)!;
            Assert.AreEqual(
                "Claim 10.00000000 GAS on Neo N3\nOnly sign this on claim.example.org and only if the address after \"To:\" is yours.\n\n"
                + $"To: {Bob.Account.ToAddress(53)}\nToken: {Engine.Native.GAS.Hash.ToAddress(53)}\nClaim contract: {Contract.Hash.ToAddress(53)}\n"
                + $"Neo N3 network: {Engine.ProtocolSettings.Network}\nFor: 0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266\n"
                + "Valid until (ms since 1970, UTC): 1767200000000", text);
        }

        [TestMethod]
        [DataRow(1L, "0.00000001")]
        [DataRow(10_5000_0000L, "10.50000000")]
        [DataRow(1234_0000_0001L, "1234.00000001")]
        public void Amounts_are_written_with_all_decimals(long raw, string shown)
        {
            Engine.SetTransactionSigners(Owner);
            Contract.Allow(new object[] { EvmB }, raw);
            StringAssert.StartsWith(Contract.ClaimMessage(EvmB, Bob.Account, 1)!, $"Claim {shown} GAS on Neo N3\n");
        }

        [TestMethod]
        public void Anyone_can_send_a_signed_claim_and_only_the_signed_recipient_is_paid()
        {
            var until = InAnHour;
            var (pub, sig) = PersonalSign(KeyA, Contract.ClaimMessage(EvmA, Bob.Account, until)!);
            var before = Engine.Native.GAS.BalanceOf(Contract.Hash);
            // Seen in the mempool: a third party puts their own address in
            Refused("wrong signature", () => Contract.Claim(EvmA, Relayer.Account, until, pub, sig));
            Contract.Claim(EvmA, Bob.Account, until, pub, sig);
            Assert.AreEqual(Ten, Engine.Native.GAS.BalanceOf(Bob.Account));
            Assert.AreEqual(before - Ten, Engine.Native.GAS.BalanceOf(Contract.Hash));
            Assert.AreEqual(Bob.Account, Contract.ClaimedTo(EvmA));
            Assert.AreEqual(BigInteger.Zero, Contract.AllowanceOf(EvmA));
        }

        [TestMethod]
        public void A_claim_pays_once_also_with_the_second_form_of_the_signature_or_a_new_one()
        {
            var until = InAnHour;
            var (pub, sig) = PersonalSign(KeyA, Contract.ClaimMessage(EvmA, Bob.Account, until)!);
            Contract.Claim(EvmA, Bob.Account, until, pub, sig);
            Refused("already claimed", () => Contract.Claim(EvmA, Bob.Account, until, pub, sig));
            Refused("already claimed", () => Contract.Claim(EvmA, Bob.Account, until, pub, Twin(sig)));
            var (p2, s2) = PersonalSign(KeyA, Contract.ClaimMessage(EvmA, Bob.Account, until + 1)!);
            Refused("already claimed", () => Contract.Claim(EvmA, Bob.Account, until + 1, p2, s2));
            Engine.SetTransactionSigners(Owner);       // running the list again can't pay anyone twice
            Contract.Allow(new object[] { EvmA, EvmB }, 2 * Ten);
            Assert.AreEqual(BigInteger.Zero, Contract.AllowanceOf(EvmA));
            Assert.AreEqual(2 * Ten, Contract.AllowanceOf(EvmB));      // a claimed address doesn't block the others' correction
            Refused("already claimed", () => Contract.Claim(EvmA, Bob.Account, until, pub, sig));
            Assert.AreEqual(Ten, Engine.Native.GAS.BalanceOf(Bob.Account));
        }

        [TestMethod]
        public void The_twin_signature_is_valid_so_it_must_not_be_the_replay_key()
        {
            var until = InAnHour;
            var (pub, sig) = PersonalSign(KeyA, Contract.ClaimMessage(EvmA, Bob.Account, until)!);
            Contract.Claim(EvmA, Bob.Account, until, pub, Twin(sig));
            Assert.AreEqual(Ten, Engine.Native.GAS.BalanceOf(Bob.Account));
        }

        [TestMethod]
        public void Expired_or_changed_deadline_is_refused()
        {
            var until = InAnHour;
            var (pub, sig) = PersonalSign(KeyA, Contract.ClaimMessage(EvmA, Bob.Account, until)!);
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until + 1, pub, sig));
            Engine.PersistingBlock.Advance(TimeSpan.FromMinutes(61));
            Refused("signature expired", () => Contract.Claim(EvmA, Bob.Account, until, pub, sig));
        }

        [TestMethod]
        public void Changed_amount_makes_an_old_signature_worthless()
        {
            var until = InAnHour;
            var (pub, sig) = PersonalSign(KeyA, Contract.ClaimMessage(EvmA, Bob.Account, until)!);
            Engine.SetTransactionSigners(Owner);
            Contract.Allow(new object[] { EvmA }, 2 * Ten);
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, pub, sig));
        }

        [TestMethod]
        public void A_signature_for_another_contract_or_network_is_refused()
        {
            Engine.SetTransactionSigners(Owner);
            var other = Deploy("AllowClaim2");
            other.Allow(new object[] { EvmA }, Ten);
            var until = InAnHour;
            string text = Contract.ClaimMessage(EvmA, Bob.Account, until)!;
            var (pub, sig) = PersonalSign(KeyA, text);
            Refused("wrong signature", () => other.Claim(EvmA, Bob.Account, until, pub, sig));
            string elsewhere = text.Replace($"network: {Engine.ProtocolSettings.Network}\n", "network: 1\n");
            Assert.AreNotEqual(text, elsewhere);
            var (p2, s2) = PersonalSign(KeyA, elsewhere);
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, p2, s2));
        }

        [TestMethod]
        public void Wrong_keys_and_malformed_input_are_refused()
        {
            var until = InAnHour;
            string text = Contract.ClaimMessage(EvmA, Bob.Account, until)!;
            var (pub, sig) = PersonalSign(KeyA, text);
            var (pubB, sigB) = PersonalSign(KeyB, text);
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, pubB, sigB));       // someone else signed
            Refused("not on the list", () => Contract.Claim(EvmB, Bob.Account, until, pubB, sigB));
            byte[] sameParity = (byte[])pub.Clone(); sameParity[40] ^= 1;                                  // wrong Y
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, sameParity, sig));
            byte[] otherParity = (byte[])pub.Clone(); otherParity[63] ^= 1;
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, otherParity, sig));
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, pub[..63], sig));
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, pub, new byte[65]));   // recovers to null
            Refused("wrong signature", () => Contract.Claim(EvmA, Bob.Account, until, pub, System.Array.Empty<byte>()));
            Refused("20 bytes", () => Contract.Claim(EvmA[..19], Bob.Account, until, pub, sig));
            Refused("invalid recipient", () => Contract.Claim(EvmA, UInt160.Zero, until, pub, sig));
            Assert.AreEqual(BigInteger.Zero, Engine.Native.GAS.BalanceOf(Bob.Account));
        }

        [TestMethod]
        public void An_empty_contract_keeps_the_claim_open()
        {
            Engine.SetTransactionSigners(Owner);
            Contract.Withdraw(Owner.Account, Engine.Native.GAS.BalanceOf(Contract.Hash));
            var until = InAnHour;
            var (pub, sig) = PersonalSign(KeyA, Contract.ClaimMessage(EvmA, Bob.Account, until)!);
            Refused("not enough tokens", () => Contract.Claim(EvmA, Bob.Account, until, pub, sig));
            Assert.IsNull(Contract.ClaimedTo(EvmA));
            Engine.Native.GAS.Transfer(Owner.Account, Contract.Hash, Ten);
            Contract.Claim(EvmA, Bob.Account, until, pub, sig);
            Assert.AreEqual(Ten, Engine.Native.GAS.BalanceOf(Bob.Account));
        }

        [TestMethod]
        public void Only_the_owner_manages_the_list_and_the_tokens()
        {
            Refused("only owner", () => Contract.Allow(new object[] { EvmB }, Ten));
            Refused("only owner", () => Contract.Withdraw(Relayer.Account, 1));
            Refused("only owner", () => Contract.Update(ClaimContract.Nef.ToArray(), ClaimContract.Manifest.ToJson().ToString()));
            Assert.IsFalse(ClaimContract.Manifest.Abi.Methods.Any(m => m.Name == "verify"), "nobody may sign as the contract");
            Engine.SetTransactionSigners(Owner);
            Contract.Allow(new object[] { EvmA }, 0);
            Assert.AreEqual(BigInteger.Zero, Contract.AllowanceOf(EvmA));
        }

        [TestMethod]
        public void Refuses_tokens_it_does_not_pay_out()
        {
            Engine.SetTransactionSigners(Engine.ValidatorsAddress);
            Refused("wrong token", () => Engine.Native.NEO.Transfer(Engine.ValidatorsAddress, Contract.Hash, 1));
        }
    }
}
