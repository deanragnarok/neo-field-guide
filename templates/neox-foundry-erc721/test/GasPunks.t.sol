// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {GasPunks} from "../src/GasPunks.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

contract NoReceiver {}

contract GasPunksTest is Test {
    GasPunks nft;
    address owner = address(this);
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint256 constant PRICE = 0.5 ether; // 0.5 GAS

    function setUp() public {
        nft = new GasPunks("ipfs://cid/", 5, PRICE, owner, 500);
        vm.deal(alice, 100 ether);
    }

    receive() external payable {}

    function test_MintPaysAndAssigns() public {
        vm.prank(alice);
        nft.mint{value: 2 * PRICE}(2);
        assertEq(nft.ownerOf(1), alice);
        assertEq(nft.ownerOf(2), alice);
        assertEq(nft.balanceOf(alice), 2);
        assertEq(nft.totalSupply(), 2);
        assertEq(address(nft).balance, 1 ether);
        assertEq(nft.tokenURI(1), "ipfs://cid/1");
    }

    function test_WrongPaymentReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(GasPunks.WrongPayment.selector, PRICE, PRICE - 1));
        nft.mint{value: PRICE - 1}(1);
    }

    function test_SoldOut() public {
        vm.startPrank(alice);
        nft.mint{value: 5 * PRICE}(5);
        vm.expectRevert(GasPunks.SoldOut.selector);
        nft.mint{value: PRICE}(1);
        vm.stopPrank();
    }

    function test_BadQuantity() public {
        vm.expectRevert(GasPunks.BadQuantity.selector);
        nft.mint(0);
    }

    function test_MintToContractWithoutReceiverReverts() public {
        NoReceiver r = new NoReceiver();
        vm.deal(address(r), 1 ether);
        vm.prank(address(r));
        vm.expectRevert();
        nft.mint{value: PRICE}(1);
    }

    function test_TransferAndApproval() public {
        vm.prank(alice);
        nft.mint{value: PRICE}(1);
        vm.prank(bob);
        vm.expectRevert();
        nft.transferFrom(alice, bob, 1);
        vm.prank(alice);
        nft.approve(bob, 1);
        vm.prank(bob);
        nft.transferFrom(alice, bob, 1);
        assertEq(nft.ownerOf(1), bob);
    }

    function test_WithdrawOnlyOwner() public {
        vm.prank(alice);
        nft.mint{value: 2 * PRICE}(2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        nft.withdraw(payable(alice));
        uint256 before = bob.balance;
        nft.withdraw(payable(bob));
        assertEq(bob.balance - before, 1 ether);
        assertEq(address(nft).balance, 0);
    }

    function test_RoyaltyAndInterfaces() public view {
        (address r, uint256 amt) = nft.royaltyInfo(1, 100 ether);
        assertEq(r, owner);
        assertEq(amt, 5 ether);
        assertTrue(nft.supportsInterface(0x80ac58cd)); // ERC-721
        assertTrue(nft.supportsInterface(0x5b5e139f)); // metadata
        assertTrue(nft.supportsInterface(0x2a55205a)); // ERC-2981
    }

    function testFuzz_MintQuantity(uint8 q) public {
        uint256 n = bound(q, 1, 5);
        vm.prank(alice);
        nft.mint{value: n * PRICE}(n);
        assertEq(nft.balanceOf(alice), n);
    }
}
