// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {Script, console} from "forge-std/Script.sol";
import {GameItems} from "../src/GameItems.sol";

// forge script script/Deploy.s.sol --rpc-url <rpc> --broadcast --priority-gas-price 20gwei --with-gas-price 40gwei (G7, G66)
// PRICE (wei) from the environment, default 0.001 GAS.
contract Deploy is Script {
    function run() external returns (GameItems items) {
        uint256 price = vm.envOr("PRICE", uint256(0.001 ether));
        vm.startBroadcast();
        items = new GameItems(price);
        vm.stopBroadcast();
        console.log("GameItems", address(items));
    }
}
