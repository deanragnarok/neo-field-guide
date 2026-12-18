// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {MockGateway} from "./MockGateway.sol";

/// Anti-pattern (G197): anyone can trigger a request, and the contract pays the Gateway from its own balance.
/// During a relay stall every request whose message expires is lost, so repeated calls drain the contract.
contract HouseFundedRequester {
    MockGateway public immutable gw;
    constructor(MockGateway g) payable { gw = g; }
    function request() external returns (uint256) { return gw.initiateOracleCall{value: gw.fee()}(); }
}

/// G197 Fix: the caller pays the exact required sum (G198: excess is kept by the Gateway), one open request per
/// round (a retry only after the previous one's deadline), and an owner-set pause that an off-chain nonce check
/// (scripts/check_bridge_relay.sh) flips while N3 lags.
contract CallerPaysRequester {
    uint256 public constant WINDOW = 15 minutes;
    MockGateway public immutable gw;
    address public immutable owner;
    bool public paused;
    uint64 public round;
    uint64 public openDeadline;          // deadline of the round's open request; 0 = none
    constructor(MockGateway g) { gw = g; owner = msg.sender; }

    function setPaused(bool p) external { require(msg.sender == owner, "not owner"); paused = p; }

    function request() external payable returns (uint256 id) {
        require(!paused, "paused");
        require(msg.value == gw.fee(), "send the exact fee");
        require(block.timestamp > openDeadline, "request open");
        openDeadline = uint64(block.timestamp + WINDOW);
        id = gw.initiateOracleCall{value: msg.value}();
    }
}
