using System.Numerics;
using Neo;
using Neo.SmartContract.Testing;
using Neo.SmartContract.Testing.Exceptions;
using Neo.SmartContract.Testing.TestingStandards;

namespace DemoToken.UnitTests
{
    // Nep17Tests<T> brings the standard NEP-17 checks (symbol, decimals, totalSupply, balanceOf,
    // transfer rules and events). The tests below cover what this token adds: owner-only mint/burn, and
    // that nobody (owner included) can sign for or park tokens at the contract's own address.
    [TestClass]
    public class DemoTokenTests : Nep17Tests<Neo.SmartContract.Testing.DemoToken>
    {
        public DemoTokenTests() : base(Neo.SmartContract.Testing.DemoToken.Nef, Neo.SmartContract.Testing.DemoToken.Manifest) { }

        public override string ExpectedSymbol => "DEMO";
        public override byte ExpectedDecimals => 8;

        private static readonly BigInteger One = BigInteger.Pow(10, 8);

        // The base TestTransfer needs Alice to hold more than 5 tokens; this token starts with none.
        [TestMethod]
        public override void TestTransfer()
        {
            Engine.SetTransactionSigners(Alice);
            Contract.Mint(Alice.Account, 10 * One);
            AssertTransferEvent(null, Alice.Account, 10 * One);   // consume the mint event, or the base test's event check fails
            base.TestTransfer();
        }

        [TestMethod]
        public void Owner_is_deployer()
        {
            Assert.AreEqual(Alice.Account, Contract.Owner);
        }

        [TestMethod]
        public void Owner_mints_holder_burns()
        {
            Engine.SetTransactionSigners(Alice);
            Contract.Mint(Bob.Account, 5 * One);
            AssertTransferEvent(null, Bob.Account, 5 * One);
            Assert.AreEqual(5 * One, Contract.BalanceOf(Bob.Account));
            Assert.AreEqual(5 * One, Contract.TotalSupply);

            Engine.SetTransactionSigners(Bob);
            Contract.Burn(Bob.Account, 2 * One);
            AssertTransferEvent(Bob.Account, null, 2 * One);
            Assert.AreEqual(3 * One, Contract.BalanceOf(Bob.Account));
            Assert.AreEqual(3 * One, Contract.TotalSupply);
        }

        // Security review: the owner must not be able to burn a holder's tokens. Fails on the old build,
        // where Burn checked the owner's witness instead of the holder's.
        [TestMethod]
        public void Owner_cannot_burn_a_holders_tokens()
        {
            Engine.SetTransactionSigners(Alice);
            Contract.Mint(Bob.Account, 5 * One);
            AssertTransferEvent(null, Bob.Account, 5 * One);
            Assert.ThrowsExactly<TestException>(() => Contract.Burn(Bob.Account, One));
            Assert.AreEqual(5 * One, Contract.BalanceOf(Bob.Account));
            Assert.AreEqual(5 * One, Contract.TotalSupply);
        }

        [TestMethod]
        public void Non_owner_cannot_mint_or_burn()
        {
            Engine.SetTransactionSigners(Bob);
            Assert.ThrowsExactly<TestException>(() => Contract.Mint(Bob.Account, One));
            Assert.ThrowsExactly<TestException>(() => Contract.Burn(Alice.Account, One));
            AssertNoTransferEvent();
        }

        // The devpack template's `Verify() => IsOwner()` let the owner sign as the contract and move what it
        // holds (token-standards.md §7). On chain a contract can only be a witness through its `verify`
        // method, so with none in the ABI nobody, owner included, can move tokens from the contract's address.
        [TestMethod]
        public void Nobody_can_sign_as_the_contract()
        {
            var manifest = Neo.SmartContract.Testing.DemoToken.Manifest;
            Assert.IsFalse(manifest.Abi.Methods.Any(m => m.Name == "verify"), "a verify method would let someone witness as the contract");
        }

        // And nothing can be put there in the first place: there is no onNEP17Payment, so a mint or a
        // transfer to the contract's own address FAULTs (G130) and leaves no balance behind.
        [TestMethod]
        public void Contract_address_cannot_receive_tokens()
        {
            Engine.SetTransactionSigners(Alice);
            Assert.ThrowsExactly<TestException>(() => Contract.Mint(Contract.Hash, One));
            // Neo.SmartContract.Testing 3.11.3 still lists the Transfer raised before the FAULT (on chain a
            // FAULTed transaction's notifications are dropped); consume it so the next check starts clean.
            AssertTransferEvent(null, Contract.Hash, One);
            Contract.Mint(Alice.Account, 10 * One);
            AssertTransferEvent(null, Alice.Account, 10 * One);
            Assert.ThrowsExactly<TestException>(() => Contract.Transfer(Alice.Account, Contract.Hash, One, null));
            Assert.AreEqual(BigInteger.Zero, Contract.BalanceOf(Contract.Hash));
            Assert.AreEqual(10 * One, Contract.BalanceOf(Alice.Account));
            Assert.AreEqual(10 * One, Contract.TotalSupply);
        }

        [TestMethod]
        public void Holder_transfer_and_failed_transfer()
        {
            Engine.SetTransactionSigners(Alice);
            Contract.Mint(Alice.Account, 10 * One);
            AssertTransferEvent(null, Alice.Account, 10 * One);   // events are checked as a list since the last assert

            // Holder signs: moves the tokens, emits Transfer.
            Assert.IsTrue(Contract.Transfer(Alice.Account, Bob.Account, 4 * One, null));
            AssertTransferEvent(Alice.Account, Bob.Account, 4 * One);
            Assert.AreEqual(6 * One, Contract.BalanceOf(Alice.Account));

            // More than the balance: returns false (no FAULT). This is why the page sets abortOnFail (G30).
            Assert.IsFalse(Contract.Transfer(Alice.Account, Bob.Account, 100 * One, null));

            // Someone else's tokens without their witness: false as well.
            Engine.SetTransactionSigners(Bob);
            Assert.IsFalse(Contract.Transfer(Alice.Account, Bob.Account, One, null));
            Assert.AreEqual(6 * One, Contract.BalanceOf(Alice.Account));
        }
    }
}
