# N3 governance and consensus: committee, validators, voting, dBFT

**Checked:** 2026-12-07. **Sources:** `nspcc-dev/neo-go` v0.124.0 `pkg/core/native/native_neo.go` (`computeCommitteeMembers`, reward ratios), `pkg/smartcontract/contract.go` (`GetDefaultHonestNodeCount`, `GetMajorityHonestNodeCount`); live `getcommittee` / `getnextblockvalidators` / `getcandidates` / `getversion` on `seed1t5.neo.org` (Neo 3.11.3) and `seed1.neo.org` (Neo 3.10.2). **Run-verified:** ✅ 4-node NeoGo v0.124.0 consensus privnet, `scripts/verify_consensus4.sh` (real transactions, all local). Holder side (claiming, voting, voter rewards, registering): `user-side.md` §2. **Gotchas:** G150, G151 (`gotchas/n3-protocol.md`), G152 (`gotchas/n3-nodes-rpc.md`).

## 1. Who is who
| Role | How many (MainNet/TestNet) | How chosen | What they do |
|---|---|---|---|
| **Candidates** | 39 / 35 (2026-12-07) | anyone who registers a key (pays the register price, 750 / 1000 GAS, G150) | nothing until elected |
| **Committee** | 21 | the top 21 candidates by votes, **if** at least 21 candidates exist **and** at least 20% of all NEO has voted; otherwise the **standby committee** from the genesis config | governance: every `checkCommittee` method (Policy fees and limits, `setGasPerBlock`, `setRegisterPrice`, `RoleManagement.designateAsRole` for oracles/state validators/NeoFS/Notary, hardfork activation on TestNet). Acts through the committee multisig, which needs **`n − (n−1)/2` = 11 of 21** signatures. Each block the member at `block index % 21` gets the committee share of GAS (minted to its standard account, `PostPersist`) |
| **Validators** (consensus nodes) | 7 | the first 7 committee members by votes (`getnextblockvalidators`; C# `getcandidates` marks them `active`) | run dBFT and sign blocks with their key; need **`n − (n−1)/3` = 5 of 7** online and honest |

Both sets are **recomputed every `CommitteeSize` blocks** (21 on MainNet/TestNet; 4 on the 4-node privnet): votes cast now take effect at the next multiple. Block time 3 s on both networks (`msperblock` 3000). Votes cast on 2026-12-07: **TestNet 20.5M NEO = 20.5%** of supply (just above the 20% line below which the standby committee takes over), MainNet 29.1M = 29%; top candidates hold 3.0M / 3.1M votes.

## 2. Watched on a 4-node privnet (`verify_consensus4.sh`)
1. Four NeoGo nodes (NeoGo's `docker.one`…`four` configs pointed at 127.0.0.1): standby committee = validators = keys A, B, C, D; no candidates.
2. **Multisig transfer:** the genesis NEO/GAS sit in the validators' 3-of-4 multisig. `neo-go wallet nep17 multitransfer --out tx.json` (wallet 1) → `wallet sign --in tx.json` (wallet 2) → `wallet sign … -r <rpc> --await` (wallet 3 sends once there are 3 signatures): one tx, 10M NEO to A, B, C and GAS to A, B, C and E.
3. Candidates A, B, C and a fifth key E register; A and B vote E (20M), C votes A (10M): 30% turnout.
4. At the next multiple of 4 blocks: **committee = {A, B, C, E}** (all four candidates, even those with 0 votes, because 4 seats need 4 candidates) and **next validators include E, not D** (D, never a candidate, drops out of both).
5. Blocks keep coming with A, B, C online (E has no node yet): 3 of 4 = M.
6. Stop B: 2 of 4 online → **no new blocks** (15 s, at 1 s block time).
7. Start a node with E's key → 3 of 4 → blocks resume; E's node logs dBFT messages.

## 3. What this means for apps and node operators
- **A validator that goes offline costs nothing at once, but more than `(n−1)/3` offline stops the chain** (2 of 7 on MainNet). Votes can move a key into the validator set whose node isn't running; the network then runs one short.
- **Governance changes happen through the committee multisig** in one transaction signed by 11 members, so read fees and limits live (Policy) instead of hard-coding them (SKILL.md rule).
- **Voters are paid** only for votes on committee members (`user-side.md` §2): GAS per block splits 10% holders, 10% committee, 80% voters of committee members.
- **TestNet's committee is close to the 20% line.** If voted NEO drops below 20% of supply, the standby committee takes over at the next refresh.
- **NeoGo's 4-node docker privnet uses dynamic block time** (`MaxTimePerBlock: 20s`): with an empty mempool a block can take 20 s, so scripts that wait for "N more blocks" crawl or time out (G152).
