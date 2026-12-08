using System.Collections.Generic;
using System.Numerics;
using Neo;
using Neo.Extensions;
using System.Linq;
using Neo.SmartContract;
using Neo.VM;
using Neo.SmartContract.Testing;
using Neo.SmartContract.Testing.Exceptions;
using Neo.SmartContract.Testing.TestingStandards;
using Neo.VM.Types;

namespace Gallery.UnitTests
{
    // No NEP-11 test base exists in Neo.SmartContract.Testing (G34): these cover the standard by hand.
    [TestClass]
    public class GalleryNftTests : OwnableTests<Neo.SmartContract.Testing.GalleryNft>
    {
        public GalleryNftTests() : base(Neo.SmartContract.Testing.GalleryNft.Nef, Neo.SmartContract.Testing.GalleryNft.Manifest) { }

        // Security review: the contract had `Verify() => CheckWitness(owner)`, so the owner could witness as the contract
        // (the devpack's OwnableTests.TestVerify even expects that). On chain a contract is a witness only through
        // its `verify` method; with none in the ABI nobody can sign as it. Fails on the old build.
        [TestMethod]
        public void Nobody_can_sign_as_the_contract()
        {
            Assert.IsFalse(Neo.SmartContract.Testing.GalleryNft.Manifest.Abi.Methods.Any(m => m.Name == "verify"),
                "a verify method would let someone witness as the contract");
        }

        private byte[] MintTo(UInt160 to, string name = "Sunrise")
        {
            Engine.SetTransactionSigners(Alice);   // Alice deployed the contract, so she is the owner
            return Contract.Mint(to, name, "first light", "https://example.com/1.png")!;
        }

        // Iterators returned to the test (TokensOf/Tokens) come back EMPTY in Testing 3.10.2 and 3.11.3 (G68),
        // so unwrap the iterator inside the VM and return a plain array.
        private List<byte[]> TokensOf(UInt160 owner)
        {
            using var sb = new ScriptBuilder();
            sb.EmitDynamicCall(Contract.Hash, "tokensOf", owner);   // [it]
            sb.Emit(OpCode.NEWARRAY0);                                // [it, arr]
            sb.Emit(OpCode.SWAP);                                     // [arr, it]
            sb.Emit(OpCode.DUP);                                      // loop: [arr, it, it]
            sb.EmitSysCall(ApplicationEngine.System_Iterator_Next);   // [arr, it, more]
            sb.Emit(OpCode.JMPIFNOT, new byte[] { 14 });              // -> end
            sb.Emit(OpCode.DUP);
            sb.EmitSysCall(ApplicationEngine.System_Iterator_Value);  // [arr, it, val]
            sb.Emit(OpCode.PUSH2);
            sb.Emit(OpCode.PICK);                                     // [arr, it, val, arr]
            sb.Emit(OpCode.SWAP);
            sb.Emit(OpCode.APPEND);                                   // [arr, it]
            sb.Emit(OpCode.JMP, new byte[] { unchecked((byte)-18) }); // -> loop
            sb.Emit(OpCode.DROP);                                     // end: [arr]
            var result = (Neo.VM.Types.Array)Engine.Execute(sb.ToArray());
            return result.Select(i => i.GetSpan().ToArray()).ToList();
        }

        private Dictionary<string, string> Props(byte[] id) =>
            Contract.Properties(id)!.ToDictionary(kv => ((StackItem)kv.Key).GetString()!, kv => ((StackItem)kv.Value).GetString()!);

        [TestMethod]
        public void Metadata()
        {
            Assert.AreEqual("GLRY", Contract.Symbol);
            Assert.AreEqual(BigInteger.Zero, Contract.Decimals);
            Assert.AreEqual(BigInteger.Zero, Contract.TotalSupply);
            CollectionAssert.Contains(Manifest.SupportedStandards, "NEP-11");
            Assert.AreEqual(Alice.Account, Contract.Owner);
        }

        [TestMethod]
        public void OwnerMints_EmitsTransferAndStoresProperties()
        {
            var events = new List<(UInt160? from, UInt160? to, BigInteger? amount, byte[]? id)>();
            Contract.OnTransfer += (f, t, a, id) => events.Add((f, t, a, id));

            var id = MintTo(Bob.Account);

            Assert.AreEqual(32, id.Length);                       // SHA-256 id, under the 43-byte limit (G31)
            Assert.AreEqual(BigInteger.One, Contract.TotalSupply);
            Assert.AreEqual(BigInteger.One, Contract.BalanceOf(Bob.Account));
            Assert.AreEqual(Bob.Account, Contract.OwnerOf(id));
            var props = Props(id);   // keys/values are Neo.VM.Types.ByteString, not string
            Assert.AreEqual("Sunrise", props["name"]);
            Assert.AreEqual("https://example.com/1.png", props["image"]);
            Assert.AreEqual(1, events.Count);
            Assert.IsNull(events[0].from);                        // mint = Transfer from null
            Assert.AreEqual(Bob.Account, events[0].to);
            Assert.AreEqual(BigInteger.One, events[0].amount);
            CollectionAssert.AreEqual(id, events[0].id);
            Assert.AreEqual(1, TokensOf(Bob.Account).Count);
        }

        [TestMethod]
        public void NonOwnerCannotMint()
        {
            Engine.SetTransactionSigners(Bob);
            Assert.ThrowsExactly<TestException>(() => Contract.Mint(Bob.Account, "x", "", ""));
            Assert.AreEqual(BigInteger.Zero, Contract.TotalSupply);
        }

        [TestMethod]
        public void RejectsBadInput()
        {
            Engine.SetTransactionSigners(Alice);
            Assert.ThrowsExactly<TestException>(() => Contract.Mint(Bob.Account, "", "", ""));
            Assert.ThrowsExactly<TestException>(() => Contract.Mint(UInt160.Zero, "x", "", ""));
            Assert.ThrowsExactly<TestException>(() => Contract.Properties(new byte[] { 1, 2, 3 }));
        }

        [TestMethod]
        public void HolderTransfers()
        {
            var id = MintTo(Bob.Account);
            Engine.SetTransactionSigners(Bob);
            Assert.IsTrue(Contract.Transfer(Alice.Account, id, null));
            Assert.AreEqual(Alice.Account, Contract.OwnerOf(id));
            Assert.AreEqual(BigInteger.Zero, Contract.BalanceOf(Bob.Account));
            Assert.AreEqual(BigInteger.One, Contract.BalanceOf(Alice.Account));
            Assert.AreEqual(0, TokensOf(Bob.Account).Count);
            CollectionAssert.AreEqual(id, TokensOf(Alice.Account)[0]);
        }

        [TestMethod]
        public void NonHolderTransfer_ReturnsFalse_NoStateChange()
        {
            var id = MintTo(Bob.Account);
            Engine.SetTransactionSigners(Alice);                  // contract owner, but not the holder
            Assert.IsFalse(Contract.Transfer(Alice.Account, id, null));   // HALTs with false (G30)
            Assert.AreEqual(Bob.Account, Contract.OwnerOf(id));
        }

        [TestMethod]
        public void TransferToContractWithoutReceiver_Faults()
        {
            var id = MintTo(Bob.Account);
            Engine.SetTransactionSigners(Bob);
            // GAS has no onNEP11Payment, so the base PostTransfer call faults (NEP-26)
            Assert.ThrowsExactly<TestException>(() => Contract.Transfer(Engine.Native.GAS.Hash, id, null));
            Assert.AreEqual(Bob.Account, Contract.OwnerOf(id));
        }

        [TestMethod]
        public void OnlyHolderBurns()
        {
            var id = MintTo(Bob.Account);
            Engine.SetTransactionSigners(Alice);
            Assert.ThrowsExactly<TestException>(() => Contract.Burn(id));
            Engine.SetTransactionSigners(Bob);
            Contract.Burn(id);
            Assert.AreEqual(BigInteger.Zero, Contract.TotalSupply);
            Assert.AreEqual(BigInteger.Zero, Contract.BalanceOf(Bob.Account));
            Assert.ThrowsExactly<TestException>(() => Contract.OwnerOf(id));
        }

        [TestMethod]
        public void SequentialIdsAreUnique()
        {
            var a = MintTo(Bob.Account, "a");
            var b = MintTo(Bob.Account, "b");
            CollectionAssert.AreNotEqual(a, b);
            Assert.AreEqual(new BigInteger(2), Contract.BalanceOf(Bob.Account));
        }

        [TestMethod]
        public void UpdateOnlyOwner()
        {
            Engine.SetTransactionSigners(Bob);
            Assert.ThrowsExactly<TestException>(() => Contract.Update(NefFile.ToArray(), Manifest.ToJson().ToString()));
            Engine.SetTransactionSigners(Alice);
            Contract.Update(NefFile.ToArray(), Manifest.ToJson().ToString());
        }
    }
}
