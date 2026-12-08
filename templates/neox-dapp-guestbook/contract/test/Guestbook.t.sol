// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {Guestbook} from "../src/Guestbook.sol";

/// Minimal cheatcode interface so tests run without forge-std (no `forge install` needed).
interface Vm {
    function prank(address) external;
    function deal(address, uint256) external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
    function assume(bool) external;
}

contract Rejecter {
    // no receive(): withdrawing to this contract fails
}

contract GuestbookTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    event Signed(uint256 indexed id, address indexed author, uint256 tip, string message);
    event Withdrawn(address indexed to, uint256 amount);

    Guestbook book;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    uint256 constant MIN = 0.001 ether;

    function setUp() public {
        book = new Guestbook(MIN);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
    }

    function testInitialState() public view {
        require(book.owner() == address(this), "owner");
        require(book.minTip() == MIN, "minTip");
        require(book.count() == 0, "count");
    }

    function testSignEmitsAndCounts() public {
        vm.expectEmit(true, true, false, true);
        emit Signed(0, alice, MIN, unicode"hello Neo X 👋");
        vm.prank(alice);
        uint256 id = book.sign{value: MIN}(unicode"hello Neo X 👋");
        require(id == 0 && book.count() == 1, "id/count");
        vm.prank(bob);
        require(book.sign{value: 1 ether}("second") == 1, "second id");
        require(address(book).balance == MIN + 1 ether, "balance");
    }

    function testEmptyMessageReverts() public {
        vm.prank(alice);
        vm.expectRevert(Guestbook.EmptyMessage.selector);
        book.sign{value: MIN}("");
    }

    function testTooLongReverts() public {
        bytes memory b = new bytes(281);
        for (uint256 i; i < b.length; i++) b[i] = "a";
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Guestbook.MessageTooLong.selector, 281, 280));
        book.sign{value: MIN}(string(b));
    }

    function testMaxLengthOk() public {
        bytes memory b = new bytes(280);
        for (uint256 i; i < b.length; i++) b[i] = "a";
        vm.prank(alice);
        book.sign{value: MIN}(string(b));
    }

    function testTipTooSmallReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Guestbook.TipTooSmall.selector, MIN - 1, MIN));
        book.sign{value: MIN - 1}("hi");
    }

    function testOnlyOwnerSetMinTipAndWithdraw() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Guestbook.NotOwner.selector, alice));
        book.setMinTip(0);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Guestbook.NotOwner.selector, alice));
        book.withdraw(payable(alice));
        book.setMinTip(0);
        require(book.minTip() == 0, "minTip");
    }

    function testWithdraw() public {
        vm.expectRevert(Guestbook.ZeroAddress.selector);
        book.withdraw(payable(address(0)));
        vm.expectRevert(Guestbook.NothingToWithdraw.selector);
        book.withdraw(payable(bob));
        vm.prank(alice);
        book.sign{value: 2 ether}("tip");
        uint256 before = bob.balance;
        vm.expectEmit(true, false, false, true);
        emit Withdrawn(bob, 2 ether);
        book.withdraw(payable(bob));
        require(bob.balance == before + 2 ether && address(book).balance == 0, "paid");
    }

    function testWithdrawToRejecterReverts() public {
        vm.prank(alice);
        book.sign{value: MIN}("tip");
        address r = address(new Rejecter());
        vm.expectRevert(Guestbook.TransferFailed.selector);
        book.withdraw(payable(r));
    }

    function testPlainTransferReverts() public {
        vm.prank(alice);
        (bool ok, ) = address(book).call{value: 1 ether}("");
        require(!ok, "plain transfer must fail");
    }

    function testFuzzTip(uint96 tip) public {
        vm.assume(tip >= MIN);
        vm.deal(alice, tip);
        vm.prank(alice);
        book.sign{value: tip}("fuzz");
        require(address(book).balance == tip, "balance");
    }
}
