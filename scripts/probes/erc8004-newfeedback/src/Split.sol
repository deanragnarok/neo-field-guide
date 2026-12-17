// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// The same event, emitted from a small function that takes the stored struct: fewer live variables, so it
/// compiles without via_ir.
contract SplitFeedback {
    event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value,
        uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint,
        string feedbackURI, bytes32 feedbackHash);

    struct Feedback { int128 value; uint8 valueDecimals; string tag1; string tag2; bool isRevoked; }
    mapping(uint256 => mapping(address => uint64)) public lastIndex;
    mapping(uint256 => mapping(address => mapping(uint64 => Feedback))) internal feedback;

    function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string calldata tag1,
        string calldata tag2, string calldata endpoint, string calldata feedbackURI, bytes32 feedbackHash) external {
        uint64 i = ++lastIndex[agentId][msg.sender];
        Feedback storage f = feedback[agentId][msg.sender][i];
        f.value = value;
        f.valueDecimals = valueDecimals;
        f.tag1 = tag1;
        f.tag2 = tag2;
        _emitFeedback(agentId, i, f, endpoint, feedbackURI, feedbackHash);
    }

    function _emitFeedback(uint256 agentId, uint64 i, Feedback storage f, string calldata endpoint,
        string calldata feedbackURI, bytes32 feedbackHash) private {
        emit NewFeedback(agentId, msg.sender, i, f.value, f.valueDecimals, f.tag1, f.tag1, f.tag2, endpoint, feedbackURI, feedbackHash);
    }
}
