# Recipe: register an AI agent on Neo X with ERC-8004 (identity + reputation, viem)

**Status:** ✅ Tested end to end 2026-12-28 with `scripts/verify_neox_erc8004.sh` on an **Anvil fork of T4** against the live registries and **on live T4** with two Foundry keystore accounts (§6): agent id 128, every check passes, 0.0432 GAS in all.
**Tools:** Foundry 1.11.0 (Anvil), node 24.22.3, viem 2.58.8, tsx 4.23.15. Registries: canonical ERC-8004 **v2.0.0** (`erc-8004/erc-8004-contracts` `b9e466c`).
**Template:** `templates/neox-erc8004-agent/` (`agent.ts`).

## 1. Addresses (checked on chain 2026-12-01, `neox-core.md` §8)
| | MainNet (47763) | T4 (12227332) |
|---|---|---|
| IdentityRegistry (ERC-721 "AgentIdentity"/"AGENT") | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x8004A818BFB912233c491871b3d84c89A494BD9e` |
| ReputationRegistry | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` | `0x8004B663056A597Dffe9eCcC1965A193B7388713` |
| ValidationRegistry | `0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58` | `0x8004Cb1BF31DAf7788923b405b754f57acEB4272` |

These are the same vanity addresses as on Ethereum, Base, Arbitrum etc. (mainnet set / testnet set), ERC-1967 proxies with the same implementations on both Neo X networks. ABIs: `abis/*.json` in `erc-8004/erc-8004-contracts`. Both registries hold agents (T4: ids 0–128, 2026-12-28; MainNet: id 0 exists, 2026-12-09), so take your agent's id from the `Registered` event, never assume it (G97).

## 2. Run it locally
```bash
cp -R templates/neox-erc8004-agent /tmp/agent && cd /tmp/agent && npm install
```
```bash
anvil --hardfork osaka --fork-url https://neoxt4seed1.ngd.network --port 8546
```
```bash
npx tsx agent.ts http://127.0.0.1:8546 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```
The two addresses are Anvil's unlocked dev accounts (agent owner, client); Anvil signs, no keys in code. Or run everything with `bash scripts/verify_neox_erc8004.sh`.

## 3. What happens and what it costs (gas on the T4 fork)
| Step | Call | Gas |
|---|---|---|
| Register with a ~400-byte `data:` URI + 1 metadata entry | `register(string agentURI, (string,bytes)[] metadata)` → `Registered(agentId, agentURI, owner)` | 593,464 |
| Point the file at the on-chain id | `setAgentURI(agentId, newURI)` | 193,515 |
| First feedback from a client | `giveFeedback(agentId, int128 value, uint8 valueDecimals, tag1, tag2, endpoint, feedbackURI, bytes32 feedbackHash)` | 191,036 |
| Second feedback, same client | same | 109,204 |
| Owner reply | `appendResponse(agentId, client, feedbackIndex, responseURI, responseHash)` | 123,787 |
| Client withdraws a rating | `revokeFeedback(agentId, feedbackIndex)` | 36,232 |

**Run 2026-12-01** (T4 fork with agents already registered, so the fork's own agent got id 2): register **576,364** (17,100 less than on an empty registry: the agent counter slot is already non-zero) and +12 on every later call (non-zero `agentId` byte in calldata). Expect these numbers.

At Neo X's minimum 40 gwei effective price (G7) the registration costs about **0.024 GAS** and a feedback about **0.004–0.008 GAS**. Anvil doesn't charge Neo X fees (G60), so these are gas units from the fork, priced by hand.

Reads: `ownerOf`, `getAgentWallet` (defaults to the registering account; changing it needs an EIP-712 signature from the new wallet, `setAgentWallet`), `getMetadata(agentId, key)`, `tokenURI` (= agentURI), `getClients`, `getLastIndex`, `readFeedback`, `readAllFeedback`, `getSummary(agentId, clients, tag1, tag2)`, `getResponseCount`.

## 4. The registration file
The agentURI must resolve to a JSON file with `"type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1"`, `name`, `description`, `image`, `services[]` (`{name, endpoint, version}`: web, A2A, MCP, OASF, ENS, DID, email), `x402Support`, `active`, `registrations[]` and `supportedTrust[]`. The spec allows `ipfs://`, `https://` or a base64 `data:application/json;base64,…` URI (fully on chain, what the template does). `registrations[]` holds `{agentId, agentRegistry: "eip155:<chainId>:<IdentityRegistry>"}`, so you only know it after `register()`: register first, then `setAgentURI` (step 3 above), or register with no URI (`register()`) and set it once.

## 5. Rules the contracts enforce (all hit in the run)
- The owner or an approved operator can't rate their own agent: `Self-feedback not allowed`.
- Unknown agent: `ERC721NonexistentToken(uint256)` (custom error from the IdentityRegistry; add it to the ABI).
- `valueDecimals` ≤ 18 (`too many decimals`), |value| ≤ 1e38.
- Feedback indexes start at 1 (`index must be > 0`); revoking twice → `Already revoked`.
- `getSummary` needs a non-empty client list (`clientAddresses required`) and **truncates to the most common `valueDecimals`** (95 + 98.75 → 96, 0 decimals). See G97.
- `agentId` starts at **0** (G97).

## 5a. Reputation events (for indexers, and for stand-ins in your own tests)
From the verified `ReputationRegistryUpgradeable` (`getVersion()` = `"2.0.0"`) behind the T4 proxy `0x8004B663…8713`, implementation `0xEe43505b156f7fbc9c0b2b60e3c3c33eafe6ea4e` on xt4scan (Solidity 0.8.24, optimizer 200, `viaIR: true`, EVM shanghai):
```solidity
event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value,
    uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint,
    string feedbackURI, bytes32 feedbackHash);
// topic0 0x6a4a61743519c9d648a14e6493f47dbe3ff1aa29e7785c96c8326a205e58febc
event FeedbackRevoked(uint256 indexed agentId, address indexed clientAddress, uint64 indexed feedbackIndex);
event ResponseAppended(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex,
    address indexed responder, string responseURI, bytes32 responseHash);
```
- `giveFeedback` emits `tag1` twice: once as `indexedTag1`, where the log holds only `keccak256(tag1)` (topic 3), and once in the data as plain text. Filter by tag with `topics[3] = keccak256(bytes(tag))`, and read the text from the data.
- `feedbackIndex` counts per (agent, client) from 1; `clientAddress` is `msg.sender`.
- **A stand-in that emits this event straight from `giveFeedback`'s arguments doesn't compile without via_ir** ("Stack too deep": eleven event fields plus eight arguments and the index). Either compile with `via_ir = true` (Foundry; the real contract does), or store the struct first and emit from a small `private` function that takes the stored struct (`Feedback storage f`) and the three remaining strings, which builds with the legacy pipeline. `scripts/probes/erc8004-newfeedback/run.sh` shows all three (fails as written, builds with `--via-ir`, builds when split) and tests that the split version's log matches the registry's topic0, indexed fields and data. Checked 2026-12-17 with Foundry 1.10.1, solc 0.8.24, forge-std 1.17.0.

## 6. On T4 for real
Needs two funded T4 accounts (owner and client: self-feedback is refused). `agent.ts` takes `keystore:<name>` in place of an address: it still simulates every call with viem, then hands the same calldata to `cast send --account <name>` (with `--password-file ~/.foundry/password-files/<name>` if that file exists, else cast prompts). The script never sees a key or a password.
```bash
npx tsx agent.ts https://neoxt4seed1.ngd.network keystore:<owner> keystore:<client>
```
Scripted: `NEOX_ACCOUNT=<owner> NEOX_ACCOUNT_2=<client> bash scripts/verify_neox_erc8004.sh` (step 5, then `resolve.ts` on live T4 must find the new agent's file).

**Real run on T4, 2026-12-03** (owner `<agent T4 account 1>`, client `<agent T4 account 2>`; fees tip 20 gwei, cap 60 gwei, paid 40 gwei):
| Step | Tx | gasUsed |
|---|---|---|
| `register` → **agentId 2** | `0x93b944b42680253d32e230b7c605e03900334bcf83df9ac86e5604c9eaca090b` | 576,364 |
| `setAgentURI` | `0xbe3817f5df8046ebcfc219dbeab63e5708bb9a17b15e3932e72f4bc371ec1e58` | 193,527 |
| client feedback 95 'starred' | `0xae0e05ada5e0a861cfbd1d900fc3332a5f27967b3bf9e9cdb45cd887d50837c4` | 191,048 |
| client feedback 98.75 'uptime' | `0x31725bdb86a5ca27b19ce2cdb9ec0a828ad12d570f41b9b7330eaa264e47cc73` | 109,216 |
| owner `appendResponse` | `0x83398df2cabc71dade08e3d715cd41a2aa49219bd22db36878954a73b99b780c` | 123,799 |
| client `revokeFeedback` #1 | `0xeb32b1b6c50fecd936f22fe4c44d430b5f875ef0e329fcb7cdd52bbc47d1b00f` | 36,244 |

Gas is identical to the fork run (reverting cases are only simulated, so they cost nothing). Owner spent **0.0357476 GAS**, client **0.01346032 GAS**. Summary on chain: 96 with 0 decimals, then 9875 / 2 after the revoke (G97, on live T4). `resolve.ts` on T4 lists `#2 … via data … registration OK`. **Gas moves with what is already stored:** the run of 2026-12-28 (agent id 128, `register` `0xefd2f0e8…62f4`) paid 444,191 gas for `register`, 175,475 for `setAgentURI`, 190,340 and 108,508 for the two feedbacks, 124,387 for the reply and 36,244 for the revoke: owner **0.02976212 GAS**, client **0.01340368 GAS**. Estimate each call before sending instead of using a figure from here. Agent 2 (`neo-price-agent`) stays registered on T4 as an example; a re-run registers a new id.

Equivalent single `cast` call for the registration:
```bash
cast send 0x8004A818BFB912233c491871b3d84c89A494BD9e "register(string)" "https://example.com/agent.json" --rpc-url https://neoxt4seed1.ngd.network --account <name> --priority-gas-price 20gwei --gas-price 40gwei
```

## 6a. Reading any agent (`resolve.ts`)
```bash
npx tsx resolve.ts https://neoxt4seed1.ngd.network
```
Walks ids 0, 1, 2… until `ownerOf` reverts (or give ids), fetches each `tokenURI` (`data:`, `https://`, `ipfs://` via ipfs.io, `neofs:` via the NeoFS REST gateways, MainNet first, G99), and checks the file: `type` is `registration-v1`, a `name`, and a `registrations[]` entry for this chain, registry and id. Output on T4, 2026-12-01:
```
#0 owner 0x7B54…dF13 | neofs:AmFH4rLw6zWGKA… via neofs rest.fs.neo.org | name "Captain Toaster (upload test)" | active true | ⚠️  agentId is a string (spec examples use a number)
#1 owner 0x0F31…F509 | neofs:AmFH4rLw6zWGKA… via neofs rest.fs.neo.org | name "Sergeant Waffle CLI upload test" | active false | registration OK
chain 12227332: 2 agent(s) resolved from 0x8004A818BFB912233c491871b3d84c89A494BD9e
```
Agents registered after 2026-12-01 add more lines. `verify_neox_erc8004.sh` step 4 runs it on the fork (the two live agents plus the script's own `data:` agent).

## 7. Reference
The ERC-8004 ABI, the registration-file format and the registry addresses are in `neox-core.md` §8; the contract rules are in §5 and G97. Real agents use `neofs:` URIs: read them through the NeoFS REST gateways (G99, `n3-services.md` §3).
