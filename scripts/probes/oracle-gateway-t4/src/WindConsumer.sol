// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NeoSerializerLib} from "neo-serializer-evm/contracts/libraries/NeoSerializerLib.sol";

/// Neo Oracle Gateway (Neo X side). Same address on MainNet and T4 (bane-labs docs, checked 2026-12-18).
interface IOracleGateway {
    function initiateOracleCall(
        uint256 maxBridgeFee,
        bytes calldata serializedOracleCall,
        uint256 gasForOracle,
        uint256 gasOracleRequestExec,
        uint256 gasOracleResponseReturn,
        uint256 maxMessageFee,
        bool storeResult
    ) external payable returns (uint256 messageNonce, uint256 requestId);
    function getOracleResult(uint256 requestId)
        external view returns (string memory result, uint256 responseCode, bool exists);
}

interface ITokenBridge {
    struct State { uint256 nonce; bytes32 root; }
    struct Config { uint256 fee; uint256 minAmount; uint256 maxAmount; uint256 maxDeposits; uint256 decimalScalingFactor; }
    function nativeBridge() external view returns (bool paused, State memory deposits, State memory withdrawals, Config memory config);
}

interface IMessageBridge {
    function sendingFee() external view returns (uint256);
}

/// One pending request at a time; the answer is polled (the Gateway never calls back) and used once,
/// and only if it arrived before the deadline (G197). Raw oracle text is kept; parse it yourself (G77).
contract WindConsumer {
    IOracleGateway public constant GATEWAY = IOracleGateway(0xce6138E61e5727a318D0DebEaD99Aff24B929131);
    ITokenBridge public constant BRIDGE = ITokenBridge(0x1212000000000000000000000000000000000004);
    IMessageBridge public constant MESSAGES = IMessageBridge(0x1212000000000000000000000000000000000009);
    bytes20 public constant N3_GATEWAY = bytes20(hex"5a0a0f188f2582ad60c1970267df30ec5428100d"); // display order
    string public constant CALLBACK = "onOracleResponse"; // ignored by the N3 Gateway (G198)

    // The values the MainNet requests used (bridge.md §10). 18 decimals; at most 8 significant (Gateway rule).
    uint256 public constant GAS_FOR_ORACLE = 0.2 ether;
    uint256 public constant GAS_REQUEST_EXEC = 0.5 ether;
    uint256 public constant GAS_RESPONSE_RETURN = 0.5 ether;
    uint256 public constant DEADLINE = 1 hours;

    address public immutable owner;
    bool public pending;
    uint256 public pendingId;
    uint256 public requestedAt;

    string public lastResult;
    uint256 public lastCode;
    uint256 public lastAnsweredId;
    uint256 public lastSettledAt;

    event WindRequested(uint256 indexed requestId, uint256 messageNonce, uint256 paid);
    event WindSettled(uint256 indexed requestId, uint256 code, string result);
    event WindExpired(uint256 indexed requestId);
    event WindFailed(uint256 indexed requestId, uint256 code);

    error NotOwner();
    error StillPending(uint256 requestId, uint256 until);
    error WrongValue(uint256 expected, uint256 sent);
    error NothingPending();
    error NoAnswerYet(uint256 requestId);

    constructor() { owner = msg.sender; }

    /// Exact amount requestWind needs right now: both fees are read live, because the Neo X MessageBridge
    /// refuses a contract that sends more than sendingFee (ExactFeeRequired), and any bridge-fee excess
    /// is bridged to the N3 Gateway, not refunded.
    function quote() public view returns (uint256 total, uint256 bridgeFee, uint256 messageFee) {
        (, , , ITokenBridge.Config memory cfg) = BRIDGE.nativeBridge();
        bridgeFee = cfg.fee;
        messageFee = MESSAGES.sendingFee();
        total = GAS_REQUEST_EXEC + GAS_RESPONSE_RETURN + bridgeFee + messageFee;
    }

    function buildCall(string memory url, string memory filter) public pure returns (bytes memory) {
        bytes[] memory args = new bytes[](3);
        args[0] = NeoSerializerLib.serialize(url);
        args[1] = NeoSerializerLib.serialize(filter);
        args[2] = NeoSerializerLib.serialize(CALLBACK);
        return NeoSerializerLib.serializeCall(N3_GATEWAY, "requestOracleData", NeoSerializerLib.CALL_FLAGS_ALL, args);
    }

    /// Owner only, and that is what makes the `url` and `filter` parameters safe. If you open this to players, remove
    /// both parameters and build them here: whoever picks the URL writes the answer. Also refuse a new request once
    /// the old one has an answer, or a loser can wait out the deadline and buy another (G197, CallerPaysRequester).
    function requestWind(string calldata url, string calldata filter) external payable returns (uint256 requestId) {
        if (msg.sender != owner) revert NotOwner();
        if (pending && block.timestamp <= requestedAt + DEADLINE) revert StillPending(pendingId, requestedAt + DEADLINE);
        if (pending) emit WindExpired(pendingId); // a late answer to it will never be used
        (uint256 total, uint256 bridgeFee, uint256 messageFee) = quote();
        if (msg.value != total) revert WrongValue(total, msg.value);
        uint256 messageNonce;
        (messageNonce, requestId) = GATEWAY.initiateOracleCall{value: total}(
            bridgeFee, buildCall(url, filter), GAS_FOR_ORACLE, GAS_REQUEST_EXEC, GAS_RESPONSE_RETURN, messageFee, false
        );
        pending = true;
        pendingId = requestId;
        requestedAt = block.timestamp;
        emit WindRequested(requestId, messageNonce, total);
    }

    /// Anyone may call. Uses the pending answer once; after the deadline it is dropped instead.
    function settle() external {
        if (!pending) revert NothingPending();
        uint256 id = pendingId;
        if (block.timestamp > requestedAt + DEADLINE) { pending = false; emit WindExpired(id); return; }
        (string memory result, uint256 code, bool exists) = GATEWAY.getOracleResult(id);
        if (!exists) revert NoAnswerYet(id);
        pending = false;
        if (code != 0) { emit WindFailed(id, code); return; } // oracle error, or 32 = answer too large (G198)
        lastResult = result;
        lastCode = code;
        lastAnsweredId = id;
        lastSettledAt = block.timestamp;
        emit WindSettled(id, code, result);
    }
}
