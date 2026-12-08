// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

/// A guestbook on Neo X: anyone signs with a short message and a tip in GAS (the native coin, 18 decimals).
/// Messages live in events only (cheap); the page reads them with eth_getLogs.
contract Guestbook {
    uint256 public constant MAX_MESSAGE_BYTES = 280;

    address public immutable owner;
    uint256 public minTip;   // wei
    uint256 public count;    // entries so far; the next id

    event Signed(uint256 indexed id, address indexed author, uint256 tip, string message);
    event MinTipChanged(uint256 oldMinTip, uint256 newMinTip);
    event Withdrawn(address indexed to, uint256 amount);

    error EmptyMessage();
    error MessageTooLong(uint256 length, uint256 max);
    error TipTooSmall(uint256 sent, uint256 min);
    error NotOwner(address caller);
    error NothingToWithdraw();
    error TransferFailed();
    error ZeroAddress();

    constructor(uint256 minTip_) {
        owner = msg.sender;
        minTip = minTip_;
        emit MinTipChanged(0, minTip_);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner(msg.sender);
        _;
    }

    /// Sign the guestbook. `message` is UTF-8, 1..280 bytes; msg.value >= minTip.
    function sign(string calldata message) external payable returns (uint256 id) {
        uint256 len = bytes(message).length;
        if (len == 0) revert EmptyMessage();
        if (len > MAX_MESSAGE_BYTES) revert MessageTooLong(len, MAX_MESSAGE_BYTES);
        if (msg.value < minTip) revert TipTooSmall(msg.value, minTip);
        id = count++;
        emit Signed(id, msg.sender, msg.value, message);
    }

    function setMinTip(uint256 newMinTip) external onlyOwner {
        emit MinTipChanged(minTip, newMinTip);
        minTip = newMinTip;
    }

    /// Send all collected tips to `to`.
    function withdraw(address payable to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = address(this).balance;
        if (amount == 0) revert NothingToWithdraw();
        emit Withdrawn(to, amount);
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // No receive()/fallback(): plain GAS transfers revert, so every tip comes with a message.
}
