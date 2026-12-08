// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC2981} from "@openzeppelin/contracts/token/common/ERC2981.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// Neo X ERC-721: public paid mint in GAS (msg.value), capped supply, owner withdraw, ERC-2981 royalties.
contract GasPunks is ERC721, ERC2981, Ownable {
    uint256 public immutable maxSupply;
    uint256 public immutable price;           // wei of GAS per token
    uint256 public constant MAX_PER_TX = 10;
    uint256 public totalSupply;
    string private _base;

    error SoldOut();
    error BadQuantity();
    error WrongPayment(uint256 expected, uint256 sent);
    error WithdrawFailed();

    constructor(string memory base_, uint256 maxSupply_, uint256 price_, address royaltyReceiver, uint96 royaltyBps)
        ERC721("GasPunks", "GPUNK") Ownable(msg.sender)
    {
        _base = base_;
        maxSupply = maxSupply_;
        price = price_;
        _setDefaultRoyalty(royaltyReceiver, royaltyBps);
    }

    function mint(uint256 quantity) external payable {
        if (quantity == 0 || quantity > MAX_PER_TX) revert BadQuantity();
        uint256 first = totalSupply;
        if (first + quantity > maxSupply) revert SoldOut();
        if (msg.value != price * quantity) revert WrongPayment(price * quantity, msg.value);
        totalSupply = first + quantity;
        for (uint256 i = 0; i < quantity; ++i) {
            _safeMint(msg.sender, first + i + 1); // token ids start at 1
        }
    }

    function setBaseURI(string calldata base_) external onlyOwner { _base = base_; }

    function withdraw(address payable to) external onlyOwner {
        if (to == address(0)) revert WithdrawFailed();
        (bool ok,) = to.call{value: address(this).balance}("");
        if (!ok) revert WithdrawFailed();
    }

    function _baseURI() internal view override returns (string memory) { return _base; }

    function supportsInterface(bytes4 id) public view override(ERC721, ERC2981) returns (bool) {
        return super.supportsInterface(id);
    }
}
