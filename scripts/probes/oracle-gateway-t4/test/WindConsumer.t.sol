// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {WindConsumer, IOracleGateway, ITokenBridge} from "../src/WindConsumer.sol";

/// Runs on a fork of Neo X T4 (FORK_URL). Nothing is broadcast.
contract WindConsumerForkTest is Test {
    WindConsumer c;
    string url;
    string filter;

    function setUp() public {
        vm.createSelectFork(vm.envString("FORK_URL"));
        url = vm.envString("GW_URL");
        filter = vm.envString("GW_FILTER");
        c = new WindConsumer();
        vm.deal(address(this), 10 ether);
    }

    /// The on-chain serializer gives the same bytes as the N3 ExecutionManager's serializeCall.
    function test_buildCallMatchesN3() public view {
        assertEq(c.buildCall(url, filter), vm.envBytes("N3_SERIALIZED"));
    }

    function test_requestExactValue() public {
        (uint256 total, uint256 bridgeFee, uint256 messageFee) = c.quote();
        console.log("quote total", total);
        console.log("bridge fee ", bridgeFee);
        console.log("message fee", messageFee);
        (, , ITokenBridge.State memory w, ) = c.BRIDGE().nativeBridge();
        uint256 id = c.requestWind{value: total}(url, filter);
        (, , ITokenBridge.State memory w2, ) = c.BRIDGE().nativeBridge();
        assertEq(w2.nonce, w.nonce + 1, "one native withdrawal to the N3 Gateway");
        assertTrue(c.pending());
        assertEq(c.pendingId(), id);
        console.log("request id", id);
        vm.expectRevert(abi.encodeWithSelector(WindConsumer.StillPending.selector, id, block.timestamp + 1 hours));
        c.requestWind{value: total}(url, filter);
        vm.expectRevert(abi.encodeWithSelector(WindConsumer.NoAnswerYet.selector, id));
        c.settle();
    }

    function test_wrongValueRefused() public {
        (uint256 total, , ) = c.quote();
        vm.expectRevert(abi.encodeWithSelector(WindConsumer.WrongValue.selector, total, total + 0.1 ether));
        c.requestWind{value: total + 0.1 ether}(url, filter);
    }

    /// The Gateway is a contract, so the MessageBridge wants maxMessageFee == sendingFee exactly.
    function test_overpaidMessageFeeReverts() public {
        (, uint256 bridgeFee, uint256 messageFee) = c.quote();
        bytes memory call_ = c.buildCall(url, filter);
        uint256 over = 0.1 ether;
        uint256 value = 0.5 ether + 0.5 ether + bridgeFee + over;
        IOracleGateway gw = c.GATEWAY();
        (bool ok, bytes memory ret) = address(gw).call{value: value}(abi.encodeCall(
            IOracleGateway.initiateOracleCall, (bridgeFee, call_, 0.2 ether, 0.5 ether, 0.5 ether, over, false)));
        assertFalse(ok, "maxMessageFee above sendingFee should revert");
        console.log("message fee", messageFee);
        console.logBytes(ret);
        // ExactFeeRequired(uint256,uint256)
        assertEq(bytes4(ret), bytes4(keccak256("ExactFeeRequired(uint256,uint256)")));
    }
}
