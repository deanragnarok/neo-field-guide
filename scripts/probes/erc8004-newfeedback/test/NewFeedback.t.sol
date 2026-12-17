// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Test, Vm} from "forge-std/Test.sol";
import {SplitFeedback} from "../src/Split.sol";

contract NewFeedbackTest is Test {
    // topic0 of the verified ReputationRegistryUpgradeable 2.0.0 on T4 (implementation 0xEe43505b…ea4e)
    bytes32 constant TOPIC0 = 0x6a4a61743519c9d648a14e6493f47dbe3ff1aa29e7785c96c8326a205e58febc;

    function test_split_emits_the_registry_event() public {
        SplitFeedback c = new SplitFeedback();
        vm.recordLogs();
        vm.prank(address(0xBEEF));
        c.giveFeedback(7, 95, 0, "battleship", "win", "https://a.example/agent", "", bytes32(0));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], TOPIC0);
        assertEq(logs[0].topics[1], bytes32(uint256(7)));
        assertEq(logs[0].topics[2], bytes32(uint256(uint160(address(0xBEEF)))));
        assertEq(logs[0].topics[3], keccak256(bytes("battleship")));   // indexed string: only its hash is in the log
        (uint64 i, int128 v, uint8 d, string memory t1, string memory t2,,,) =
            abi.decode(logs[0].data, (uint64, int128, uint8, string, string, string, string, bytes32));
        assertEq(i, 1); assertEq(v, 95); assertEq(d, 0); assertEq(t1, "battleship"); assertEq(t2, "win");
    }
}
