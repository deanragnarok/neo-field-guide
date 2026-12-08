"""
Tests for MyToken using boa-test-constructor (real NeoGo node, in-memory chain).

Run from the template folder:
    neo3-boa compile mytoken.py --debug
    python -m unittest discover -s tests -v

Notes:
- self.call(...) WITHOUT signing_accounts = test-invoke (nothing persisted).
- self.call(...) WITH signing_accounts = real invoke (persisted), default scope CalledByEntry.
- Tests run in name order; numbered names keep stateful tests sequential.
"""
import asyncio

from boaconstructor import AbortException, AssertException, Nep17TransferEvent, SmartContractTestCase
from neo3.contracts.contract import CONTRACT_HASHES
from neo3.core import types
from neo3.wallet import account

DECIMALS = 8
ONE = 10**DECIMALS


class MyTokenTest(SmartContractTestCase):
    genesis: account.Account
    owner: account.Account
    alice: account.Account
    bob: account.Account

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.owner = cls.node.wallet.account_new("owner")
        cls.alice = cls.node.wallet.account_new("alice")
        cls.bob = cls.node.wallet.account_new("bob")
        asyncio.run(cls.asyncSetupClass())

    @classmethod
    async def asyncSetupClass(cls) -> None:
        cls.genesis = cls.node.wallet.account_get_by_label("committee")  # type: ignore
        for acc in (cls.owner, cls.alice, cls.bob):
            await cls.transfer(CONTRACT_HASHES.GAS_TOKEN, cls.genesis.script_hash, acc.script_hash, 100, 8)
        # the deploying account becomes the owner (see _deploy)
        cls.contract_hash = await cls.deploy("../mytoken.nef", cls.owner)

    # ---------------------------------------------------------------- reads
    async def test_00_metadata(self):
        self.assertEqual("MYT", (await self.call("symbol", return_type=str))[0])
        self.assertEqual(DECIMALS, (await self.call("decimals", return_type=int))[0])
        self.assertEqual(0, (await self.call("totalSupply", return_type=int))[0])
        owner, _ = await self.call("getOwner", return_type=types.UInt160)
        self.assertEqual(self.owner.script_hash, owner)

    async def test_01_balance_of_invalid_account(self):
        with self.assertRaises(AssertException) as ctx:
            await self.call("balanceOf", [b"\x01"], return_type=int)
        self.assertIn("invalid account", str(ctx.exception))

    # ---------------------------------------------------------------- mint
    async def test_02_mint_requires_owner(self):
        with self.assertRaises(AssertException) as ctx:
            await self.call("mint", [self.alice.script_hash, 10 * ONE], return_type=bool,
                            signing_accounts=[self.alice])
        self.assertIn("only owner", str(ctx.exception))

    async def test_03_mint_by_owner(self):
        ok, notifications = await self.call("mint", [self.alice.script_hash, 10 * ONE], return_type=bool,
                                            signing_accounts=[self.owner])
        self.assertTrue(ok)
        self.assertEqual(1, len(notifications))
        self.assertEqual("Transfer", notifications[0].event_name)   # from = null (mint)
        self.assertEqual(10 * ONE, (await self.call("balanceOf", [self.alice.script_hash], return_type=int))[0])
        self.assertEqual(10 * ONE, (await self.call("totalSupply", return_type=int))[0])

    # ---------------------------------------------------------------- transfer
    async def test_04_transfer_without_witness_returns_false(self):
        # bob signs, but tries to move alice's tokens -> NEP-17 says return False (not throw)
        ok, notifications = await self.call(
            "transfer", [self.alice.script_hash, self.bob.script_hash, 1 * ONE, None],
            return_type=bool, signing_accounts=[self.bob])
        self.assertFalse(ok)
        self.assertEqual(0, len(notifications))

    async def test_05_transfer_insufficient_returns_false(self):
        ok, _ = await self.call(
            "transfer", [self.alice.script_hash, self.bob.script_hash, 1000 * ONE, None],
            return_type=bool, signing_accounts=[self.alice])
        self.assertFalse(ok)

    async def test_06_transfer_success(self):
        ok, notifications = await self.call(
            "transfer", [self.alice.script_hash, self.bob.script_hash, 4 * ONE, None],
            return_type=bool, signing_accounts=[self.alice])
        self.assertTrue(ok)
        self.assertEqual(1, len(notifications))
        event = Nep17TransferEvent.from_notification(notifications[0])
        self.assertEqual(self.alice.script_hash, event.source)
        self.assertEqual(self.bob.script_hash, event.destination)
        self.assertEqual(4 * ONE, event.amount)
        self.assertEqual(6 * ONE, (await self.call("balanceOf", [self.alice.script_hash], return_type=int))[0])
        self.assertEqual(4 * ONE, (await self.call("balanceOf", [self.bob.script_hash], return_type=int))[0])

    async def test_07_zero_and_self_transfer_still_emit_event(self):
        ok, notifications = await self.call(
            "transfer", [self.bob.script_hash, self.bob.script_hash, 0, None],
            return_type=bool, signing_accounts=[self.bob])
        self.assertTrue(ok)
        self.assertEqual(1, len(notifications))

    async def test_08_transfer_to_rejecting_contract_aborts(self):
        # the token contract itself rejects incoming tokens in onNEP17Payment -> whole transfer aborts
        with self.assertRaises(AbortException):
            await self.call("transfer", [self.bob.script_hash, self.contract_hash, 1 * ONE, None],
                            return_type=bool, signing_accounts=[self.bob])
        self.assertEqual(4 * ONE, (await self.call("balanceOf", [self.bob.script_hash], return_type=int))[0])

    # ---------------------------------------------------------------- burn
    async def test_09_burn(self):
        # Security review (N3-OWNER-BURN): the owner can't burn a holder's tokens (fails on the old owner-only burn);
        # the holder can burn their own.
        with self.assertRaises(AssertException):
            await self.call("burn", [self.bob.script_hash, 1 * ONE], return_type=bool,
                            signing_accounts=[self.owner])
        await self.call("burn", [self.bob.script_hash, 1 * ONE], return_type=bool,
                        signing_accounts=[self.bob])
        self.assertEqual(3 * ONE, (await self.call("balanceOf", [self.bob.script_hash], return_type=int))[0])
        self.assertEqual(9 * ONE, (await self.call("totalSupply", return_type=int))[0])
