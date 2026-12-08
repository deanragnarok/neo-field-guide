// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {Test} from "forge-std/Test.sol";
import {GameItems} from "../src/GameItems.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

contract GameItemsTest is Test {
    GameItems items;
    address server = address(this);
    address player = address(0xBEEF);
    address other = address(0xCAFE);
    bytes32 constant ORDER = keccak256("order-1");
    uint256 constant PRICE = 0.01 ether;

    receive() external payable {}

    function setUp() public {
        items = new GameItems(PRICE);
        vm.deal(player, 1 ether);
        vm.deal(other, 1 ether);
    }

    function test_pay_then_grant_mints_to_payer() public {
        vm.prank(player);
        items.pay{value: PRICE}(ORDER);
        assertEq(items.orderPlayer(ORDER), player);
        uint256 id = items.grant(ORDER, "sword");
        assertEq(items.ownerOf(id), player);
        assertEq(items.kindOf(id), "sword");
        assertEq(items.balanceOf(player), 1);
    }

    function test_wrong_amount_refused() public {
        vm.prank(player);
        vm.expectRevert(abi.encodeWithSelector(GameItems.WrongAmount.selector, PRICE - 1, PRICE));
        items.pay{value: PRICE - 1}(ORDER);
    }

    function test_order_paid_once() public {
        vm.prank(player);
        items.pay{value: PRICE}(ORDER);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(GameItems.OrderAlreadyPaid.selector, ORDER));
        items.pay{value: PRICE}(ORDER);
    }

    function test_grant_needs_payment_and_happens_once() public {
        vm.expectRevert(abi.encodeWithSelector(GameItems.OrderNotPaid.selector, ORDER));
        items.grant(ORDER, "sword");
        vm.prank(player);
        items.pay{value: PRICE}(ORDER);
        items.grant(ORDER, "sword");
        vm.expectRevert(abi.encodeWithSelector(GameItems.OrderAlreadyGranted.selector, ORDER));
        items.grant(ORDER, "sword");
    }

    function test_only_owner_grants_and_withdraws() public {
        vm.prank(player);
        items.pay{value: PRICE}(ORDER);
        vm.prank(player);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, player));
        items.grant(ORDER, "sword");
        vm.prank(player);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, player));
        items.withdraw(payable(player));
        uint256 before = server.balance;
        items.withdraw(payable(server));
        assertEq(server.balance - before, PRICE);
    }
}
