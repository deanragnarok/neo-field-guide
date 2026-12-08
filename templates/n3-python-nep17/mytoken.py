"""
MyToken: minimal, safe NEP-17 token in Python (neo3-boa 1.5.x).

Owner (set at deploy) can mint. Holders can transfer and burn their own tokens.
Storage keys are prefixed so they can never collide:
  b"o"            -> owner (UInt160)
  b"s"            -> total supply (int)
  b"b" + account  -> balance (int)

Compile:  neo3-boa compile mytoken.py --debug
Test:     python -m unittest discover -s tests -v
"""
from typing import Any

from boa3.sc import runtime, storage
from boa3.sc.compiletime import NeoMetadata, public
from boa3.sc.contracts import ContractManagement
from boa3.sc.types import UInt160
from boa3.sc.utils import Nep17TransferEvent, abort, call_contract

# ---------------------------------------------------------------- settings
TOKEN_SYMBOL = "MYT"
TOKEN_DECIMALS = 8

PREFIX_OWNER = b"o"
PREFIX_SUPPLY = b"s"
PREFIX_BALANCE = b"b"

on_transfer = Nep17TransferEvent


def manifest_metadata() -> NeoMetadata:
    meta = NeoMetadata()
    meta.name = "MyToken"
    meta.supported_standards = ["NEP-17"]
    # transfer() must be able to call onNEP17Payment on receiving contracts
    meta.add_permission(methods=["onNEP17Payment"])
    # update() calls ContractManagement.update
    meta.add_permission(contract="0xfffdc93764dbaddd97c48f252a53ea4643faa3fd", methods=["update"])
    meta.author = "neo-field-guide template"
    meta.description = "Minimal owner-mintable NEP-17 token"
    return meta


# ---------------------------------------------------------------- helpers
def _balance_key(account: UInt160) -> bytes:
    return PREFIX_BALANCE + account


def _assert_owner():
    assert runtime.check_witness(get_owner()), "only owner"


def _valid(account: UInt160) -> bool:
    return len(account) == 20


# ---------------------------------------------------------------- NEP-17
@public(safe=True)
def symbol() -> str:
    return TOKEN_SYMBOL


@public(safe=True)
def decimals() -> int:
    return TOKEN_DECIMALS


@public(name="totalSupply", safe=True)
def total_supply() -> int:
    return storage.get_int(PREFIX_SUPPLY)


@public(name="balanceOf", safe=True)
def balance_of(account: UInt160) -> int:
    assert _valid(account), "invalid account"
    return storage.get_int(_balance_key(account))


@public
def transfer(from_address: UInt160, to_address: UInt160, amount: int, data: Any) -> bool:
    assert _valid(from_address) and _valid(to_address), "invalid address"
    assert amount >= 0, "amount must be >= 0"

    # NEP-17: return False (don't throw) on auth or balance failure.
    # check_witness also returns True when from_address is the calling contract.
    if not runtime.check_witness(from_address):
        return False
    from_balance = balance_of(from_address)
    if from_balance < amount:
        return False

    if from_address != to_address and amount != 0:
        if from_balance == amount:
            storage.delete(_balance_key(from_address))
        else:
            storage.put_int(_balance_key(from_address), from_balance - amount)
        storage.put_int(_balance_key(to_address), balance_of(to_address) + amount)

    _post_transfer(from_address, to_address, amount, data)
    return True


def _post_transfer(from_address: UInt160 | None, to_address: UInt160 | None, amount: int, data: Any):
    on_transfer(from_address, to_address, amount)
    # NEP-17: call onNEP17Payment on the receiver if it is a contract (after the event)
    if to_address is not None:
        if ContractManagement.get_contract(to_address) is not None:
            call_contract(to_address, "onNEP17Payment", [from_address, amount, data])


# ---------------------------------------------------------------- owner ops
@public(name="getOwner", safe=True)
def get_owner() -> UInt160:
    return storage.get_uint160(PREFIX_OWNER)


@public
def mint(account: UInt160, amount: int) -> bool:
    _assert_owner()
    assert _valid(account), "invalid account"
    assert amount > 0, "amount must be > 0"
    storage.put_int(PREFIX_SUPPLY, total_supply() + amount)
    storage.put_int(_balance_key(account), balance_of(account) + amount)
    _post_transfer(None, account, amount, None)
    return True


@public
def burn(account: UInt160, amount: int) -> bool:
    # Holders burn their own tokens. An owner-only burn of any account would let the owner take holders'
    # tokens (found by a security review; checked by scripts/review_n3.py N3-OWNER-BURN).
    assert _valid(account), "invalid account"
    assert runtime.check_witness(account), "only the holder"
    assert amount > 0, "amount must be > 0"
    balance = balance_of(account)
    assert balance >= amount, "insufficient balance"
    if balance == amount:
        storage.delete(_balance_key(account))
    else:
        storage.put_int(_balance_key(account), balance - amount)
    storage.put_int(PREFIX_SUPPLY, total_supply() - amount)
    on_transfer(account, None, amount)
    return True


@public
def update(nef_file: bytes, manifest: bytes, data: Any):
    _assert_owner()
    ContractManagement.update(nef_file, manifest, data)


# ---------------------------------------------------------------- lifecycle
@public
def _deploy(data: Any, update: bool):
    if update:
        return
    # the deploying account becomes the owner
    storage.put_uint160(PREFIX_OWNER, runtime.script_container.sender)


@public(name="onNEP17Payment")
def on_nep17_payment(from_address: UInt160 | None, amount: int, data: Any):
    # This token contract doesn't accept other tokens.
    abort()
