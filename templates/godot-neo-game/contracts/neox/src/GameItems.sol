// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// In-game items as ERC-721 tokens, sold through a game server (same flow as the N3 GameItems contract):
///   1. the player calls pay(orderId) with exactly `price` GAS          -> OrderPaid
///   2. the game server sees the event, decides the result, calls grant(orderId, kind) as owner
///   3. the item is minted to whoever paid for that order (stored here, not passed by the server)
/// Reading ownership (balanceOf / ownerOf / kindOf) needs no wallet.
contract GameItems is ERC721, Ownable {
    uint256 public price;
    uint256 public nextTokenId = 1;
    mapping(bytes32 => address) public orderPlayer;
    mapping(bytes32 => uint256) public grantedToken;
    mapping(uint256 => string) public kindOf;

    event OrderPaid(bytes32 indexed orderId, address indexed player, uint256 amount);
    event ItemGranted(bytes32 indexed orderId, address indexed player, uint256 tokenId, string kind);

    error WrongAmount(uint256 sent, uint256 price);
    error OrderAlreadyPaid(bytes32 orderId);
    error OrderNotPaid(bytes32 orderId);
    error OrderAlreadyGranted(bytes32 orderId);
    error BadKind();
    error BadPrice();
    error WithdrawFailed();

    constructor(uint256 price_) ERC721("GameItems", "ITEM") Ownable(msg.sender) {
        if (price_ == 0) revert BadPrice();
        price = price_;
    }

    function pay(bytes32 orderId) external payable {
        if (msg.value != price) revert WrongAmount(msg.value, price);
        if (orderPlayer[orderId] != address(0)) revert OrderAlreadyPaid(orderId);
        orderPlayer[orderId] = msg.sender;
        emit OrderPaid(orderId, msg.sender, msg.value);
    }

    function grant(bytes32 orderId, string calldata kind) external onlyOwner returns (uint256 tokenId) {
        uint256 len = bytes(kind).length;
        if (len == 0 || len > 32) revert BadKind();
        address player = orderPlayer[orderId];
        if (player == address(0)) revert OrderNotPaid(orderId);
        if (grantedToken[orderId] != 0) revert OrderAlreadyGranted(orderId);
        tokenId = nextTokenId++;
        grantedToken[orderId] = tokenId;
        kindOf[tokenId] = kind;
        _mint(player, tokenId);   // not _safeMint: no callback into the player's code from the server's tx
        emit ItemGranted(orderId, player, tokenId, kind);
    }

    function setPrice(uint256 price_) external onlyOwner {
        if (price_ == 0) revert BadPrice();
        price = price_;
    }

    function withdraw(address payable to) external onlyOwner {
        (bool ok,) = to.call{value: address(this).balance}("");
        if (!ok) revert WithdrawFailed();
    }
}
