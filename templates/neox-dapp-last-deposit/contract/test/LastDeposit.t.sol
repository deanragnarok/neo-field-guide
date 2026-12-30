// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

import {LastDeposit} from "../src/LastDeposit.sol";

/// Minimal cheatcode interface so tests run without forge-std (no `forge install` needed).
interface Vm {
    function prank(address) external;
    function deal(address, uint256) external;
    function warp(uint256) external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
}

/// A player contract. mode 0: accept; 1: refuse; 2: burn all gas; 3: settle again; 4: deposit into the next round;
/// 5: withdraw again; 6: a wallet whose receive() writes two storage slots (about 45,000 gas).
contract Player {
    LastDeposit game;
    uint256 public mode;
    bool public reentered;
    mapping(uint256 => uint256) log;
    constructor(LastDeposit g) payable { game = g; }
    function setMode(uint256 m) external { mode = m; }
    function play(uint256 r, uint256 v) external { game.deposit{value: v}(r); }
    function take(address payable to) external { game.withdraw(to); }
    receive() external payable {
        if (mode == 1) revert("no");
        if (mode == 2) while (true) {}
        if (mode == 3) { try game.settle() { reentered = true; } catch {} }
        if (mode == 4) game.deposit{value: 0.01 ether}(game.round());
        if (mode == 5) { try game.withdraw(payable(address(this))) { reentered = true; } catch {} }
        if (mode == 6) { log[1] = msg.value; log[2] = block.timestamp; }
    }
}

contract LastDepositTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    event Deposited(uint256 indexed round, address indexed player, uint256 amount, uint256 pot, uint256 deadline);
    event Settled(uint256 indexed round, address indexed winner, uint256 pot, bool paid);

    LastDeposit game;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address keeper = address(0xCAFE);
    uint256 constant MIN = 0.01 ether;
    uint256 constant T0 = 1_800_000_000;
    uint256 constant P = 600;

    function setUp() public {
        vm.warp(T0);
        game = new LastDeposit(MIN, P);
        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
    }

    function dep(address who, uint256 v) internal {
        uint256 r = game.round();
        vm.prank(who);
        game.deposit{value: v}(r);
    }

    function testBadConfig() public {
        vm.expectRevert(LastDeposit.BadConfig.selector); new LastDeposit(0, P);
        vm.expectRevert(LastDeposit.BadConfig.selector); new LastDeposit(MIN, 59);
        vm.expectRevert(LastDeposit.BadConfig.selector); new LastDeposit(MIN, 30 days + 1);
    }

    function testDepositRestartsTimer() public {
        vm.expectEmit(true, true, false, true);
        emit Deposited(1, alice, MIN, MIN, T0 + P);
        dep(alice, MIN);
        vm.warp(T0 + 100);
        dep(bob, 1 ether);
        require(game.last() == bob && game.pot() == MIN + 1 ether && game.deadline() == T0 + 100 + P, "state");
    }

    function testTooSmall() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LastDeposit.DepositTooSmall.selector, MIN - 1, MIN));
        game.deposit{value: MIN - 1}(1);
    }

    function testOneSecondBeforeTheDeadline() public {
        dep(alice, MIN);
        vm.warp(T0 + P - 1);
        vm.expectRevert(abi.encodeWithSelector(LastDeposit.NotOver.selector, T0 + P, T0 + P - 1));
        game.settle();
        dep(bob, MIN);
        require(game.deadline() == T0 + P - 1 + P && game.last() == bob, "restarted");
    }

    /// Two blocks stamped exactly at the deadline (allowed on Neo X, G37): no deposit fits between them.
    function testAtTheDeadlineClosedInBothBlocks() public {
        dep(alice, MIN);
        vm.warp(T0 + P);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(LastDeposit.RoundOver.selector, T0 + P, T0 + P));
        game.deposit{value: MIN}(1);
        uint256 before = alice.balance;
        vm.prank(keeper);
        vm.expectEmit(true, true, false, true);
        emit Settled(1, alice, MIN, true);
        game.settle();
        require(alice.balance == before + MIN && game.round() == 2, "paid to the leader, not the caller");
    }

    function testAfterTheDeadline() public {
        dep(alice, MIN);
        vm.warp(T0 + P + 1);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(LastDeposit.RoundOver.selector, T0 + P, T0 + P + 1));
        game.deposit{value: MIN}(1);
        game.settle();
        require(address(game).balance == 0, "empty");
    }

    /// Two blocks in the same second: elapsed time 0 is an ordinary case.
    function testSameSecondTwice() public {
        dep(alice, MIN);
        dep(bob, MIN);
        dep(bob, MIN);
        require(game.deadline() == T0 + P && game.last() == bob && game.pot() == 3 * MIN, "same second");
    }

    /// Signed for round 1, mined after round 1 was paid out: refused, the money stays with the player.
    function testLateDepositDoesNotOpenTheNextRound() public {
        dep(alice, MIN);
        vm.warp(T0 + P);
        game.settle();
        uint256 before = bob.balance;
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(LastDeposit.WrongRound.selector, 1, 2));
        game.deposit{value: MIN}(1);
        require(bob.balance == before && game.last() == address(0), "untouched");
        dep(bob, MIN);
        require(game.deadline() == T0 + P + P, "round 2 runs its own timer");
    }

    function testSettleNeedsADeposit() public {
        vm.expectRevert(LastDeposit.NoDeposits.selector);
        game.settle();
        dep(alice, MIN);
        vm.warp(T0 + P);
        game.settle();
        vm.expectRevert(LastDeposit.NoDeposits.selector);
        game.settle();
    }

    function win(uint256 mode) internal returns (Player p) {
        p = new Player(game);
        vm.deal(address(p), 1 ether);
        p.setMode(mode);
        dep(alice, 1 ether);
        p.play(game.round(), MIN);
        vm.warp(block.timestamp + P);
    }

    function testRefusingWinnerIsCreditedAndTheGameGoesOn() public {
        for (uint256 mode = 1; mode <= 2; mode++) {
            Player p = win(mode);
            uint256 r = game.round();
            vm.expectEmit(true, true, false, true);
            emit Settled(r, address(p), 1 ether + MIN, false);
            game.settle();
            require(game.owed(address(p)) == 1 ether + MIN, "owed");
            dep(bob, MIN);                                    // the next round isn't blocked
            uint256 before = keeper.balance;
            p.take(payable(keeper));
            require(keeper.balance == before + 1 ether + MIN && address(game).balance == MIN, "withdrawn");
            vm.expectRevert(LastDeposit.NothingOwed.selector);
            p.take(payable(keeper));
            vm.warp(block.timestamp + P);
            game.settle();
        }
    }

    function testReentryTakesNothingTwice() public {
        Player p = win(3);
        dep_extra();
        game.settle();
        require(!p.reentered() && address(p).balance == 1 ether - MIN + 1 ether + MIN, "settle once");
    }

    function dep_extra() internal {
        (bool ok, ) = address(new Forcer{value: 5 ether}(address(game))).call("");  // GAS forced in: never part of a pot
        ok;
    }

    function testWinnerMayPlayAgainFromReceive() public {
        Player p = win(4);
        game.settle();
        require(game.round() == 2 && game.last() == address(p) && game.pot() == MIN, "round 2 opened by the winner");
        require(address(game).balance == MIN, "balance = pot");
    }

    function testWithdrawReentry() public {
        Player p = win(1);
        game.settle();
        dep(bob, 3 ether);
        p.setMode(5);
        p.take(payable(address(p)));
        require(!p.reentered() && address(game).balance == 3 ether, "others' money stays");
    }

    function testWithdrawChecks() public {
        vm.expectRevert(LastDeposit.ZeroAddress.selector);
        game.withdraw(payable(address(0)));
        Player p = win(1);
        game.settle();
        vm.expectRevert(LastDeposit.TransferFailed.selector);
        p.take(payable(address(p)));
        require(game.owed(address(p)) == 1 ether + MIN, "still owed");
    }

    /// No gas limit makes a payout fail that would work with enough gas: it pays, or the whole call reverts.
    function testLowGasNeverTurnsAPayoutIntoACredit() public {
        Player p = win(6);
        uint256 reverted;
        for (uint256 g = 30_000; g <= 260_000; g += 2_000) {
            (bool ok, ) = address(game).call{gas: g}(abi.encodeCall(LastDeposit.settle, ()));
            require(game.owed(address(p)) == 0, "credited for lack of gas");
            if (ok) break;
            reverted++;
        }
        require(reverted > 0 && game.round() == 2 && address(p).balance == 1 ether - MIN + 1 ether + MIN, "paid");
    }

    /// A winner that burns everything it gets costs the settler at most PAYOUT_GAS.
    function testGasBurningWinnerCostsABoundedAmount() public {
        Player p = win(2);
        (bool ok, ) = address(game).call{gas: 250_000}(abi.encodeCall(LastDeposit.settle, ()));
        require(ok && game.owed(address(p)) == 1 ether + MIN, "settled within 250k gas");
    }

    function testPlainTransferRefused() public {
        vm.prank(alice);
        (bool ok, ) = address(game).call{value: 1 ether}("");
        require(!ok, "use deposit(round)");
    }

    function testFuzzPotIsConserved(uint64 a, uint64 b, uint16 wait_) public {
        uint256 x = MIN + a; uint256 y = MIN + b; uint256 w = uint256(wait_) % P;
        vm.deal(alice, x); vm.deal(bob, y);
        dep(alice, x);
        vm.warp(T0 + w);
        dep(bob, y);
        vm.warp(T0 + w + P);
        game.settle();
        require(bob.balance == x + y && address(game).balance == 0, "whole pot to the last");
    }

    receive() external payable {}
}

/// Forces GAS into a contract that has no receive() (selfdestruct in the creating transaction still works).
contract Forcer {
    constructor(address to) payable { selfdestruct(payable(to)); }
}
