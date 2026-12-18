// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {Test} from "forge-std/Test.sol";
import {MockGateway} from "../src/MockGateway.sol";
import {HouseFundedRequester, CallerPaysRequester} from "../src/Requesters.sol";

contract RequestersTest is Test {
    uint256 constant FEE = 1.065 ether;   // MainNet total with gasForOracle 0.2, exec 0.5, return 0.5 (G198, 2026-12-18)
    MockGateway gw;
    address stranger = address(0xBEEF);
    function setUp() public { gw = new MockGateway(); gw.setFee(FEE); vm.warp(1_766_000_000); vm.deal(stranger, 10 ether); }

    // A stranger calls the house-funded request 4 times during a stall: the contract's balance is gone.
    function test_house_funded_drained_by_stranger() public {
        HouseFundedRequester h = new HouseFundedRequester{value: 5 ether}(gw);
        vm.startPrank(stranger);
        for (uint256 i; i < 4; i++) h.request();
        vm.stopPrank();
        assertEq(address(h).balance, 5 ether - 4 * FEE);
        assertEq(stranger.balance, 10 ether);        // and it cost the stranger only tx gas
    }

    function test_caller_pays_no_value_refused() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        vm.prank(stranger); vm.expectRevert(bytes("send the exact fee")); c.request();
        vm.prank(stranger); vm.expectRevert(bytes("send the exact fee")); c.request{value: FEE + 1}();
    }

    function test_caller_pays_repeat_refused_until_deadline() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        vm.prank(stranger); c.request{value: FEE}();
        vm.prank(stranger); vm.expectRevert(bytes("request open")); c.request{value: FEE}();
        vm.warp(block.timestamp + 16 minutes);       // deadline passed: one retry allowed
        vm.prank(stranger); c.request{value: FEE}();
        assertEq(stranger.balance, 10 ether - 2 * FEE);
        assertEq(address(c).balance, 0);
    }

    function test_caller_pays_paused_refused() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        vm.prank(stranger); vm.expectRevert(bytes("not owner")); c.setPaused(true);
        c.setPaused(true);                           // the nonce check saw N3 lagging
        vm.prank(stranger); vm.expectRevert(bytes("paused")); c.request{value: FEE}();
        c.setPaused(false);
        vm.prank(stranger); c.request{value: FEE}();
    }
}
