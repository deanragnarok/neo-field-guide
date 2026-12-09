# Neo X ERC-8004 agent client (viem)

Registers an AI agent in Neo X's **ERC-8004 IdentityRegistry**, gives it feedback in the **ReputationRegistry**, and reads both back. Uses the canonical ERC-8004 v2.0.0 deployment (same addresses as Ethereum/Base, `knowledge/concepts/neox-core.md` §8).

What `agent.ts` does, in order:
1. `register(agentURI, metadata)`: the agentURI is the spec's registration file (`registration-v1`) as a base64 `data:` URI, plus one metadata entry. Reads the `agentId` from the `Registered` event.
2. Reads `ownerOf`, `getAgentWallet` (set to the registering account), `getMetadata`, `tokenURI`.
3. `setAgentURI` with `registrations[]` filled in (`eip155:<chainId>:<IdentityRegistry>` + `agentId`).
4. Feedback: checks the reverts (owner rating own agent, unknown agent, `valueDecimals` > 18), then a second account gives two ratings with different decimals.
5. `getClients`, `getSummary` (all tags and one tag), the "clientAddresses required" revert.
6. Owner `appendResponse`, client `revokeFeedback`, summary after revoke, revoke-twice revert.

`resolve.ts` (read-only) lists every agent on a network and resolves its agentURI (`data:`, `https:`, `ipfs:`, and `neofs:` through the NeoFS REST gateways, MainNet first: the live T4 agents' files are on NeoFS MainNet, G99), then checks the registration file against the chain: `npx tsx resolve.ts https://neoxt4seed1.ngd.network`.

```bash
npm install
anvil --hardfork osaka --fork-url https://neoxt4seed1.ngd.network --port 8546
npx tsx agent.ts http://127.0.0.1:8546 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

The two addresses are Anvil's unlocked dev accounts (owner, client); the node signs, no keys in the code.

**What gets published.** The registration file is public and stays in the agent's history. On a local node (RPC on 127.0.0.1/localhost) the script registers example URLs (`agent.example`) with `active: true` to exercise the full shape. On any other RPC it registers `services: []` and `active: false` unless you pass the agent's real public endpoint: `AGENT_MCP_ENDPOINT=https://<your host>/mcp` (and optionally `AGENT_IMAGE=https://…`); placeholder or example domains are refused. `scripts/review.py` flags placeholder URLs in a registration (rule `AGENT-PLACEHOLDER-ENDPOINT`). Before a live registration read the agent gotchas in `knowledge/gotchas/neox.md`: G170 (Agentory's generated key isn't saved), G171 (managed metadata upload signs the API's challenge with the registration key), G173 (a placeholder endpoint published with `active: true`), G174 (the generated A2A server is a starting point, not a working agent).

On T4 itself pass `keystore:<name>` for each account (Foundry keystores; `cast send` signs, with `--password-file ~/.foundry/password-files/<name>` if present), and both need T4 GAS: `npx tsx agent.ts https://neoxt4seed1.ngd.network keystore:<owner> keystore:<client>` (run on T4 2026-12-03, agent id 2, ~0.05 GAS). Fees: tip 20 gwei, cap 2 × base + tip (G7). Traps: G97. Tested: `scripts/verify_neox_erc8004.sh`, recipe `recipes/neox-erc8004-agent.md`.
