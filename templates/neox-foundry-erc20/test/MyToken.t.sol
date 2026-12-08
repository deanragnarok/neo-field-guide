// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {MyToken} from "../src/MyToken.sol";

/// Minimal cheatcode interface so tests run without forge-std (no `forge install` needed).
interface Vm {
    function prank(address) external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
}

contract MyTokenTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    event Transfer(address indexed from, address indexed to, uint256 value);

    MyToken token;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        token = new MyToken(1_000 ether); // this test contract is owner
    }

    function test_Metadata() public view {
        require(keccak256(bytes(token.symbol())) == keccak256("MYT"), "symbol");
        require(token.decimals() == 18, "decimals");
        require(token.totalSupply() == 1_000 ether, "supply");
        require(token.owner() == address(this), "owner");
    }

    function test_Transfer() public {
        vm.expectEmit(true, true, false, true);
        emit Transfer(address(this), alice, 10 ether);
        require(token.transfer(alice, 10 ether), "transfer returned false");
        require(token.balanceOf(alice) == 10 ether, "alice balance");
        require(token.balanceOf(address(this)) == 990 ether, "sender balance");
    }

    function test_RevertWhen_InsufficientBalance() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MyToken.InsufficientBalance.selector, 0, 1));
        token.transfer(bob, 1);
    }

    function test_RevertWhen_TransferToZero() public {
        vm.expectRevert(MyToken.ZeroAddress.selector);
        token.transfer(address(0), 1);
    }

    function test_ApproveAndTransferFrom() public {
        token.approve(alice, 5 ether);
        vm.prank(alice);
        token.transferFrom(address(this), bob, 3 ether);
        require(token.balanceOf(bob) == 3 ether, "bob balance");
        require(token.allowance(address(this), alice) == 2 ether, "allowance left");
    }

    function test_RevertWhen_AllowanceTooLow() public {
        token.approve(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MyToken.InsufficientAllowance.selector, 1 ether, 2 ether));
        token.transferFrom(address(this), bob, 2 ether);
    }

    function test_MintOnlyOwner() public {
        token.mint(alice, 7 ether);
        require(token.balanceOf(alice) == 7 ether, "minted");
        vm.prank(alice);
        vm.expectRevert(MyToken.NotOwner.selector);
        token.mint(alice, 1);
    }

    function testFuzz_TransferConservesSupply(uint96 amount) public {
        uint256 a = uint256(amount) % (1_000 ether + 1);
        token.transfer(alice, a);
        require(token.balanceOf(alice) + token.balanceOf(address(this)) == token.totalSupply(), "supply conserved");
    }
}
