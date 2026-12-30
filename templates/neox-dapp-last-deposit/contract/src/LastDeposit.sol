// SPDX-License-Identifier: MIT
pragma solidity ^0.8.31;

/// "Last depositor wins": every deposit restarts the timer; when it runs out, anyone can pay the pot to the
/// last depositor and the next round can begin. No owner, no fee, nothing to configure after the deploy.
///
/// Keep pots small. Filling every Neo X block for a whole period keeps other deposits out and costs the same
/// for each block, because the base fee doesn't rise (G215). README, "How large may a pot get?".
contract LastDeposit {
    uint256 public immutable minDeposit; // wei
    uint256 public immutable period;     // seconds
    /// Gas the winner's own code may use when it receives the pot (an ordinary account needs none).
    uint256 public constant PAYOUT_GAS = 100_000;

    uint256 public round = 1;
    uint256 public pot;                  // this round's deposits; not address(this).balance, which can be forced up
    address public last;                 // the leader; address(0) while the round has no deposit
    uint64 public deadline;              // 0 while the round has no deposit
    mapping(address => uint256) public owed; // pots a winner's contract refused to receive

    event Deposited(uint256 indexed round, address indexed player, uint256 amount, uint256 pot, uint256 deadline);
    /// paid = false: the winner refused the transfer, the pot waits in `owed`.
    event Settled(uint256 indexed round, address indexed winner, uint256 pot, bool paid);
    event Withdrawn(address indexed winner, address indexed to, uint256 amount);

    error BadConfig();
    error DepositTooSmall(uint256 sent, uint256 min);
    error WrongRound(uint256 asked, uint256 current);
    error RoundOver(uint256 deadline, uint256 blockTime);
    error NotOver(uint256 deadline, uint256 blockTime);
    error NoDeposits();
    error NothingOwed();
    error TransferFailed();
    error ZeroAddress();

    constructor(uint256 minDeposit_, uint256 period_) {
        if (minDeposit_ == 0 || period_ < 60 || period_ > 30 days) revert BadConfig();
        minDeposit = minDeposit_;
        period = period_;
    }

    /// `round_` is the round the player saw. A deposit that arrives after that round was paid out is refused
    /// instead of opening the next round with money meant for the last one.
    function deposit(uint256 round_) external payable {
        if (round_ != round) revert WrongRound(round_, round);
        if (msg.value < minDeposit) revert DepositTooSmall(msg.value, minDeposit);
        // Closed AT the deadline: the next block may carry the same timestamp as this one (G37).
        if (last != address(0) && block.timestamp >= deadline) revert RoundOver(deadline, block.timestamp);
        pot += msg.value;
        last = msg.sender;
        deadline = uint64(block.timestamp + period);
        emit Deposited(round_, msg.sender, msg.value, pot, deadline);
    }

    /// Anyone, from the first block stamped at or after the deadline.
    function settle() external {
        address winner = last;
        if (winner == address(0)) revert NoDeposits();
        if (block.timestamp < deadline) revert NotOver(deadline, block.timestamp);
        uint256 amount = pot;
        uint256 id = round;
        // The next round is ready before the winner's code runs, so re-entering finds nothing to take twice.
        round = id + 1;
        pot = 0;
        last = address(0);
        deadline = 0;
        // Capped, so a winner's code can't burn the settler's whole gas limit. A caller who gives too little gas
        // can't turn a payout into a credit either: what is left after the failed transfer (1/64) doesn't pay for
        // the write to `owed`, so the whole call reverts. Test this again if you raise PAYOUT_GAS.
        (bool paid, ) = winner.call{value: amount, gas: PAYOUT_GAS}("");
        if (!paid) owed[winner] += amount; // a winner that refuses GAS can't block the next round
        emit Settled(id, winner, amount, paid);
    }

    /// For a winner whose contract refused the pot: send it anywhere.
    function withdraw(address payable to) external {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender] = 0;
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(msg.sender, to, amount);
    }
}
