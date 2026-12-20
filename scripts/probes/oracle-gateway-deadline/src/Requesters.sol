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

/// G197 Fix: the caller pays the exact required sum (G198: excess is kept by the Gateway) and supplies nothing else:
/// URL, filter and gas values are built here from the round's own data. One open request per round. A keeper
/// running scripts/check_bridge_relay.sh can only pause; only the owner (a person, key off the server) unpauses, so a
/// pause set before a hard fork can't be undone by "nothing waiting". Anyone may settle.
/// No re-roll: once an answer exists for the open request there is never a second one. Read after the deadline it
/// voids the round (refund the stakes), because the contract can't tell a late answer from one nobody settled.
/// No lock-up: a round whose request got no answer by its deadline can be voided by anyone, also while paused.
contract CallerPaysRequester {
    uint256 public constant WINDOW = 15 minutes;
    MockGateway public immutable gw;
    address public immutable owner;
    address public keeper;               // server key: may pause, nothing else
    bool public paused;
    uint64 public round;
    uint64 public openDeadline;          // deadline of the round's open request; 0 = none
    uint256 public openId;
    mapping(uint64 => string) public value;
    mapping(uint64 => bool) public voided;
    constructor(MockGateway g) { gw = g; owner = msg.sender; }

    function setKeeper(address k) external { require(msg.sender == owner, "not owner"); keeper = k; }
    function pause() external { require(msg.sender == keeper || msg.sender == owner, "not keeper"); paused = true; }
    function unpause() external { require(msg.sender == owner, "not owner"); paused = false; }

    function request() external payable returns (uint256 id) {
        require(!paused, "paused");
        require(msg.value == gw.fee(), "send the exact fee");
        if (openDeadline != 0) {
            require(block.timestamp > openDeadline, "request open");
            (, , bool exists) = gw.getOracleResult(openId);
            require(!exists, "answered: settle");
        }
        openDeadline = uint64(block.timestamp + WINDOW);
        id = gw.initiateOracleCall{value: msg.value}();
        openId = id;
    }

    /// Not blocked by the pause: a relay stall can last weeks, and stakes must not wait for a person to unpause.
    function voidUnanswered() external {
        require(openDeadline != 0, "nothing open");
        require(block.timestamp > openDeadline, "request open");
        (, , bool exists) = gw.getOracleResult(openId);
        require(!exists, "answered: settle");
        voided[round] = true;
        openDeadline = 0;
        round++;
    }

    function settle() external {
        require(openDeadline != 0, "nothing open");
        (string memory r, uint256 code, bool exists) = gw.getOracleResult(openId);
        require(exists, "no answer yet");
        if (block.timestamp > openDeadline || code != 0) voided[round] = true;
        else value[round] = r;
        openDeadline = 0;
        round++;
    }
}
