// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Stand-in that emits ERC-8004 v2.0.0's NewFeedback the way the verified ReputationRegistryUpgradeable does:
/// straight from giveFeedback's calldata. Without via_ir this is "Stack too deep".
contract InlineFeedback {
    event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value,
        uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint,
        string feedbackURI, bytes32 feedbackHash);

    struct Feedback { int128 value; uint8 valueDecimals; string tag1; string tag2; bool isRevoked; }
    mapping(uint256 => mapping(address => uint64)) public lastIndex;
    mapping(uint256 => mapping(address => mapping(uint64 => Feedback))) internal feedback;

    function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string calldata tag1,
        string calldata tag2, string calldata endpoint, string calldata feedbackURI, bytes32 feedbackHash) external {
        uint64 i = ++lastIndex[agentId][msg.sender];
        feedback[agentId][msg.sender][i] = Feedback(value, valueDecimals, tag1, tag2, false);
        emit NewFeedback(agentId, msg.sender, i, value, valueDecimals, tag1, tag1, tag2, endpoint, feedbackURI, feedbackHash);
    }
}
