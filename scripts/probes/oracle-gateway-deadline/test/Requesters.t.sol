// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {Test} from "forge-std/Test.sol";
import {MockGateway} from "../src/MockGateway.sol";
import {HouseFundedRequester, CallerPaysRequester} from "../src/Requesters.sol";
import {GuardedReader} from "../src/Readers.sol";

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
        address keeper = address(0xCEE9);
        vm.prank(stranger); vm.expectRevert(bytes("not owner")); c.setKeeper(stranger);
        c.setKeeper(keeper);
        vm.prank(stranger); vm.expectRevert(bytes("not keeper")); c.pause();
        vm.prank(keeper); c.pause();                 // the nonce check saw N3 lagging
        vm.prank(stranger); vm.expectRevert(bytes("paused")); c.request{value: FEE}();
        c.unpause();
        vm.prank(stranger); c.request{value: FEE}();
    }

    // The owner pauses before a hard fork. The keeper sees equal nonces ("nothing waiting") and can't lift it.
    function test_keeper_cannot_lift_the_owners_pause() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        address keeper = address(0xCEE9); c.setKeeper(keeper);
        c.pause();
        vm.prank(keeper); vm.expectRevert(bytes("not owner")); c.unpause();
        vm.prank(keeper); vm.expectRevert(bytes("not owner")); c.setKeeper(stranger);
        vm.prank(stranger); vm.expectRevert(bytes("paused")); c.request{value: FEE}();
    }

    // The deadline-in-the-read pattern alone: the loser leaves a bad answer unsettled and buys a new one.
    function test_guarded_reader_allows_reroll() public {
        gw.setFee(0);
        GuardedReader g = new GuardedReader(gw);
        uint256 a = g.request();
        gw.answer(a, "[1.0]", 0);                    // in time, public, nobody settles
        vm.warp(block.timestamp + 16 minutes);
        uint256 b = g.request();
        gw.answer(b, "[27.4]", 0); g.settle(b);
        assertEq(g.value(), "[27.4]");               // second value for the same round
    }

    function test_caller_pays_no_reroll() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        vm.prank(stranger); uint256 a = c.request{value: FEE}();
        gw.answer(a, "[1.0]", 0);
        vm.warp(block.timestamp + 16 minutes);
        vm.prank(stranger); vm.expectRevert(bytes("answered: settle")); c.request{value: FEE}();
        c.settle();
        assertTrue(c.voided(0)); assertEq(c.value(0), ""); assertEq(c.round(), 1);
    }

    function test_caller_pays_anyone_settles_in_time() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        vm.prank(stranger); uint256 a = c.request{value: FEE}();
        vm.expectRevert(bytes("no answer yet")); c.settle();
        gw.answer(a, "[27.4]", 0);
        vm.prank(address(0xCAFE)); c.settle();
        assertEq(c.value(0), "[27.4]"); assertFalse(c.voided(0));
    }

    // A stall: the request is never answered and the contract is paused. Anyone frees the round after the deadline.
    function test_unanswered_round_can_be_voided_while_paused() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        vm.expectRevert(bytes("nothing open")); c.voidUnanswered();
        vm.prank(stranger); uint256 a = c.request{value: FEE}();
        c.pause();
        vm.expectRevert(bytes("request open")); c.voidUnanswered();
        vm.warp(block.timestamp + 16 minutes);
        vm.prank(stranger); c.voidUnanswered();
        assertTrue(c.voided(0)); assertEq(c.round(), 1);
        gw.answer(a, "[27.4]", 0);                   // arrives weeks later: nothing to settle
        vm.expectRevert(bytes("nothing open")); c.settle();
        assertEq(c.value(0), "");
    }

    function test_answered_round_cannot_be_voided_as_unanswered() public {
        CallerPaysRequester c = new CallerPaysRequester(gw);
        vm.prank(stranger); uint256 a = c.request{value: FEE}();
        gw.answer(a, "[1.0]", 0);
        vm.warp(block.timestamp + 16 minutes);
        vm.expectRevert(bytes("answered: settle")); c.voidUnanswered();
    }
}
