// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {MockGateway} from "./MockGateway.sol";

/// The pattern G197's Fix described before 2026-12-18: keep the id, read any id still pending, check exists + code.
/// No deadline in the read, so a late answer (relay resumed days later) is still used, and a retry plus the
/// original are both used.
contract NaiveReader {
    MockGateway public immutable gw;
    mapping(uint256 => bool) public pending;
    string public value;
    uint256 public uses;
    constructor(MockGateway g) { gw = g; }

    function request() external returns (uint256 id) { id = gw.initiateOracleCall(); pending[id] = true; }
    function settle(uint256 id) external {
        require(pending[id], "not ours");
        (string memory r, uint256 code, bool exists) = gw.getOracleResult(id);
        require(exists, "no answer yet");
        require(code == 0, "oracle failed");
        pending[id] = false;
        value = r;
        uses++;
    }
}

/// G197 Fix: each request belongs to a round and has a deadline; reading after the deadline deletes the entry and
/// ignores the answer; a round is settled once, so a retry and a late original can't both count.
contract GuardedReader {
    struct Req { uint64 deadline; uint64 round; }
    uint256 public constant WINDOW = 15 minutes;
    MockGateway public immutable gw;
    mapping(uint256 => Req) public pending;
    mapping(uint64 => bool) public settled;
    uint64 public round;
    string public value;
    uint256 public uses;
    event Expired(uint256 id);
    event Ignored(uint256 id);
    constructor(MockGateway g) { gw = g; }

    /// A retry is just another request for the same round, allowed once the previous one's deadline passed.
    function request() external returns (uint256 id) {
        require(!settled[round], "round settled");
        id = gw.initiateOracleCall();
        pending[id] = Req(uint64(block.timestamp + WINDOW), round);
    }

    function settle(uint256 id) external {
        Req memory q = pending[id];
        require(q.deadline != 0, "not pending");
        if (block.timestamp > q.deadline) { delete pending[id]; emit Expired(id); return; }   // late: ignored
        (string memory r, uint256 code, bool exists) = gw.getOracleResult(id);
        require(exists, "no answer yet");
        delete pending[id];
        if (code != 0 || settled[q.round]) { emit Ignored(id); return; }                     // failed, or already used
        settled[q.round] = true;
        value = r;
        uses++;
        round++;
    }
}
