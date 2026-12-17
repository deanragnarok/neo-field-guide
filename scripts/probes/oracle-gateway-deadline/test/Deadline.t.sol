// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {Test} from "forge-std/Test.sol";
import {MockGateway} from "../src/MockGateway.sol";
import {NaiveReader, GuardedReader} from "../src/Readers.sol";

contract DeadlineTest is Test {
    MockGateway gw;
    function setUp() public { gw = new MockGateway(); vm.warp(1_766_000_000); }

    // Relay stalled: the answer arrives 3 days later (the oracle fetched the URL then, not at request time).
    function test_naive_uses_late_answer() public {
        NaiveReader n = new NaiveReader(gw);
        uint256 id = n.request();
        vm.warp(block.timestamp + 3 days);
        gw.answer(id, "[99.9]", 0);
        n.settle(id);
        assertEq(n.value(), "[99.9]");
        assertEq(n.uses(), 1);
    }

    function test_naive_uses_retry_and_original() public {
        NaiveReader n = new NaiveReader(gw);
        uint256 a = n.request();
        vm.warp(block.timestamp + 20 minutes);      // no answer: the user retries
        uint256 b = n.request();
        gw.answer(b, "[27.4]", 0); n.settle(b);
        vm.warp(block.timestamp + 3 days);          // relay resumes, the original answers too
        gw.answer(a, "[31.0]", 0); n.settle(a);
        assertEq(n.uses(), 2);                      // settled twice
        assertEq(n.value(), "[31.0]");              // and the stale answer won
    }

    function test_guarded_ignores_late_answer() public {
        GuardedReader g = new GuardedReader(gw);
        uint256 id = g.request();
        vm.warp(block.timestamp + 3 days);
        gw.answer(id, "[99.9]", 0);
        vm.expectEmit(address(g)); emit GuardedReader.Expired(id);
        g.settle(id);
        assertEq(g.uses(), 0);
        (uint64 deadline,) = g.pending(id);
        assertEq(deadline, 0);                      // entry deleted
        vm.expectRevert(bytes("not pending")); g.settle(id);
    }

    function test_guarded_retry_and_original_used_once() public {
        GuardedReader g = new GuardedReader(gw);
        uint256 a = g.request();
        vm.warp(block.timestamp + 20 minutes);
        uint256 b = g.request();                    // retry in the same round
        gw.answer(b, "[27.4]", 0); g.settle(b);
        vm.warp(block.timestamp + 3 days);
        gw.answer(a, "[31.0]", 0); g.settle(a);     // late original: expired
        assertEq(g.uses(), 1);
        assertEq(g.value(), "[27.4]");
    }

    // Both answer in time (relay was just slow): the first settle wins, the second is ignored.
    function test_guarded_two_in_time_used_once() public {
        GuardedReader g = new GuardedReader(gw);
        uint256 a = g.request();
        uint256 b = g.request();
        gw.answer(a, "[27.4]", 0); gw.answer(b, "[27.5]", 0);
        g.settle(a);
        vm.expectEmit(address(g)); emit GuardedReader.Ignored(b);
        g.settle(b);
        assertEq(g.uses(), 1);
        assertEq(g.value(), "[27.4]");
    }

    function test_guarded_in_time_answer_used() public {
        GuardedReader g = new GuardedReader(gw);
        uint256 id = g.request();
        vm.warp(block.timestamp + 108);             // MainNet round trip 77–108 s
        vm.expectRevert(bytes("no answer yet")); g.settle(id);
        gw.answer(id, "[27.4]", 0); g.settle(id);
        assertEq(g.uses(), 1);
    }
}
