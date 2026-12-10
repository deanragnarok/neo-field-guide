# The user side: wallets people use, holder actions, what a dApp must explain

**Checked:** 2026-12-07. **Sources:** wallet source repos at the commits below; NEO/GAS behaviour from `nspcc-dev/neo-go` v0.124.0 `pkg/core/native/native_neo.go` and runs. **Run-verified:** holder actions ✅ on a NeoGo v0.124.0 privnet with real transactions (`scripts/verify_holder_actions.sh`); TestNet/MainNet values read live (`knowledge/reference/n3-native-contracts.md`). **Click-throughs with real wallets:** not done yet. **Gotchas:** G150, G151 (`gotchas/n3-protocol.md`), plus the dApp ones in `gotchas/dapp-wallets.md`.

## 1. Wallets
| Wallet | Form | Chains (from source) | How a dApp connects | Version / source checked |
|---|---|---|---|---|
| **NeoLine** | Chrome extension | N3 MainNet + **TestNet**, **Neo X MainNet (47763) + T4 (12227332)** | NEP-21 dAPI (injected, `n3-dapp-wallets.md` §1), legacy `NEOLineN3`; on Neo X an EIP-1193 provider | tag **v5.9.10** (latest GitHub *release* v5.9.2, 2026-08-03), `NeoNextClub/neoline` `609071d` (2026-11-25) |
| **Neon Wallet** (desktop) | Electron app (Win/macOS/Linux) | multichain: N3 (`bs-neo3`), **Neo X** (`bs-neox`), Neo Legacy, Ethereum, Bitcoin, Solana, Stellar | **WalletConnect** (Reown `@reown/walletkit`), `n3-dapp-wallets.md` §4 | **v3.12.0**, `CityOfZion/neon-wallet-desktop` `f84a757` (2026-12-04). The old `neon-wallet` (v2.25.1, 2025-05) is superseded |
| **OneGate** | App (iOS, Android, Mac Catalyst, Windows) with an in-app dApp browser | **N3 MainNet only**: the source has only network magic 860833102, no TestNet | dApps open inside the app, which injects the dAPI (`LaunchDAppPage`); NEP-21-style `authenticate` (§2 of `n3-dapp-wallets.md`) | **2.1.0** (2026-07-18), `neoorder/OneGateApp` `a03c17e` (2026-11-08) |
| **MetaMask** (and any EVM wallet) | Extension / mobile | Neo X after adding the network | EIP-1193 / EIP-6963, WalletConnect on mobile (`neox-core.md`) | Neo X chain IDs checked live 2026-12-07: `0xba93` = 47763, `0xba9304` = 12227332 |

**Consequences for a dApp:** a TestNet demo can't be tried with OneGate; tell testers to use NeoLine or Neon. Phone users of an N3 page need WalletConnect (Neon) or OneGate's browser (MainNet). Neo X pages must offer `wallet_addEthereumChain` with the chain ID, RPC, explorer and **GAS, 18 decimals**, and fees above the minimums (G7). Native GAS on Neo X has 18 decimals; on N3 it has 8 (bridge rounding, G44).

## 2. Holder actions (N3)
Live values (2026-12-07, `refmap.py`): **GAS per block 1 GAS** on MainNet and TestNet; **register price 750 GAS on MainNet, 1000 GAS on TestNet**; committee of 21. NEO is indivisible (0 decimals).

| Action | What really happens (run on a privnet unless noted) |
|---|---|
| **Earn GAS by holding** | Unclaimed GAS grows every block by the **holder share**: 10% of GAS/block × (your NEO / total NEO). Measured: 1% of NEO → exactly 500,000 datoshi/block at 5 GAS/block. Read it with `NeoToken.unclaimedGas(account, height)` or RPC `getunclaimedgas`. |
| **Claim** | There is no claim method: **any NEO transfer from the account pays out its unclaimed GAS**, including 0 NEO to yourself. `neo-go wallet claim` sends exactly that (`NEO.transfer(me, me, 0)`); the app log shows NEO `Transfer` + a GAS `Transfer` **from null** (a mint) of the unclaimed amount, and unclaimed restarts from that block. Receiving NEO also settles the receiver's GAS (from source: NEO's balance-change hook runs for both sides; not run). Fees: a normal tx (≈ 0.0x GAS). |
| **Vote** | `NeoToken.vote(account, candidatePubKey)`, signed by the account (CalledByEntry). NEO stays in the wallet and stays spendable; the candidate's votes = the account's whole NEO balance, and **follow the balance** when NEO moves (sent 40% away → votes dropped to 60%, no re-vote). One candidate per account. **Unvote:** `vote(account, null)`. **Change vote:** vote again. |
| **Voter reward** | Voters of committee members share **80% of GAS per block** (the committee share 10% goes to the members). Measured on a one-member privnet: unclaimed grew **801×** faster after voting (400,500,000 vs 500,000 datoshi/block). Claimed the same way as holder GAS. A vote for a candidate outside the committee earns no voter reward. |
| **Become a candidate** | Since Echidna: send **exactly the register price in GAS to the NEO contract with your public key as `data`**, signed by the key's own account (`neo-go wallet candidate register` does this). The NEO contract burns it: app log = GAS `Transfer(you → NEO)`, `CandidateStateChanged`, GAS `Transfer(NEO → null)`; system fee only ≈ 0.1 GAS. The older `registerCandidate(pubkey)` method still exists and charges the price as gas consumed instead (G150). |
| **Things that fail quietly** | `vote` returns **`false` with HALT** (no FAULT) for a key that isn't a candidate, without the account's witness, or from an account that never held NEO (G151): check the result, use `abortOnFail` from a page. |

## 3. Bridging (user side)
Details in `bridge.md`. What a user needs to hear: the bridge fee (read it from the bridge contract, `withdraw.ts` prints it), the minimum/maximum, that **amounts are rounded down to 8 decimals** when going to N3 (G44), roughly how long until funds arrive (relayer, minutes), that **a contract recipient on N3 must claim** (G43), and that the destination address byte order is checked by the page (G73). Send only to an address you control on the other chain.

## 4. What a dApp page must explain (checklist)
1. Which wallets work on this network (OneGate: MainNet only; Neo X: add the network first).
2. Network mismatch: name the network the page expects and what the wallet is on.
3. Before signing: what the transaction does, the amount, the recipient (address and, for names, both), and fees (system + network on N3; tip/fee cap on Neo X).
4. After signing: "sent, waiting for a block", then the result **from the app log/receipt** (not the wallet's reply), and anything that happens later off-chain (bridge relay, oracle callback).
5. Holder actions: claiming happens on any NEO move; voting keeps NEO spendable; rewards only for committee members' voters; registering burns the price.
6. Where the page lives: a page with a wallet connection is served from its own domain, not a shared NeoFS gateway origin, where wallet approvals and sessions would be shared with every other site there (G177). A TestNet demo on the gateway says so in a banner asking for an account that holds no funds on any network (security review §8.5).
7. Failures in plain words: cancelled in the wallet (quiet), not enough GAS for fees, `false` results (G30, G151).
