// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

/// Stand-in for the Neo X Oracle Gateway (0xce6138E6…9131): same getOracleResult return shape
/// (string result, uint256 responseCode, bool exists). `answer` plays the relay delivering persistOracleResult.
contract MockGateway {
    struct R { string result; uint256 code; bool exists; }
    mapping(uint256 => R) private results;
    uint256 public nextId;
    uint256 public fee;   // the required sum (gasOracleRequestExec + gasOracleResponseReturn + both fees); 0 = not checked

    function setFee(uint256 f) external { fee = f; }
    function initiateOracleCall() external payable returns (uint256 requestId) {
        require(msg.value == fee, "wrong value");
        requestId = nextId++;
    }
    function answer(uint256 id, string calldata result, uint256 code) external { results[id] = R(result, code, true); }
    function getOracleResult(uint256 id) external view returns (string memory, uint256, bool) {
        R storage r = results[id];
        return (r.result, r.code, r.exists);
    }
}
