// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {GasPunks} from "../src/GasPunks.sol";

contract Deploy is Script {
    function run() external returns (GasPunks nft) {
        string memory base = vm.envOr("BASE_URI", string("ipfs://example/"));
        uint256 maxSupply = vm.envOr("MAX_SUPPLY", uint256(1000));
        uint256 price = vm.envOr("PRICE_WEI", uint256(0.5 ether));
        vm.startBroadcast();
        nft = new GasPunks(base, maxSupply, price, msg.sender, 500);
        vm.stopBroadcast();
        console.log("GasPunks:", address(nft));
    }
}
