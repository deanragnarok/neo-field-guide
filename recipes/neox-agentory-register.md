# Recipe: register an ERC-8004 agent on Neo X T4 with Agentory CLI (listed on Agentory staging)

**Status:** ✅ Tested 2026-12-09 (macOS arm64): registration run by hand with the commands below (agentId 4 on T4, listed at `https://staging.agentory.xyz/agents/neox-t4/4`); generation, key file, preflight and the A2A server re-run with `bash scripts/verify_agentory_t4.sh` (sends nothing). Tools: Node 24.22.3, agentory-cli **1.4.2** at `717f7d8` (built from GitHub), generated project with viem 2.58.10, tsx 4.23.15, TypeScript 5.9.3, express 4.22.3, openai 4.104.0.
**Costs on T4:** `register()` ~109k gas and `setAgentURI` ~126k gas: about 0.0095 GAS at 20/40 gwei, plus the transfers to fund the key and sweep it back. Transactions: `register` `0x458581f28db97154460914e0c475fa91c2f206a0082563f99bdf1b3ed3ea008b`, `setAgentURI` `0x5063207f5510eb5da9a5bbb220b2b6140573551adfe1e00eb685743e40828c27`. Managed metadata storage is free.
**Public:** a T4 registration shows up on Agentory staging within minutes, with its name and description. MainNet registration (Agentory production) is the same flow with `chain: "neox-mainnet"` and `NEOX_MAINNET_WRITES=yes`; it wasn't run here.
**Background:** `knowledge/concepts/neox-agents.md` §3 (what it generates, comparison with `templates/neox-erc8004-agent`), `knowledge/security-review.md` §6.7, gotchas G170, G171, G173, G174. AxLabs' own runbook: `docs/neox-t4-demo.md` in the CLI repo.

## 1. Build the CLI
```sh
git clone https://github.com/AxLabs/agentory-cli.git && cd agentory-cli
git checkout 717f7d8          # the tested commit
npm ci && npm run build
```

## 2. Generate the project (non-interactive)
`agent.config.json`, outside any repo or secret-free:
```json
{
  "projectDir": "./my-agent",
  "agentName": "My Neo X agent",
  "agentDescription": "What it does, in one sentence.",
  "chain": "neox-t4",
  "features": ["a2a"],
  "metadataStorage": "managed",
  "skipInstall": true
}
```
```sh
node /path/to/agentory-cli/dist/index.js --config ./agent.config.json --skip-install
cd my-agent && npm install
```
`features: []` gives a registration-only project. The Neo X project gets `.env.example` only; no key is generated (G170).

## 3. Edit what gets published (G173)
`src/agent-config.ts` is what goes into the public registration file. With A2A on it holds a placeholder:
```ts
  active: true,
  services: [{ "name": "A2A", "endpoint": "https://YOUR_PUBLIC_HOST/.well-known/agent-card.json" }],
```
Neither preflight nor register checks it. Put your agent's public card URL there, or for an agent that isn't served yet:
```ts
  active: false,
  services: [],
```

## 4. A throwaway key in a file
Use a key that signs nothing else (the managed upload signs text from the Agentory API with it: G171):
```sh
node /path/to/scripts/probes/agentory/new-key-file.mjs .agent-key   # prints only the address; mode 600; won't overwrite
echo .agent-key >> .gitignore
printf 'PRIVATE_KEY_FILE=%s/.agent-key\nAGENTORY_API_BASE_URL=https://staging.agentory.xyz\n' "$PWD" > .env && chmod 600 .env
```
`AGENTORY_API_BASE_URL` has no default; T4 goes with `https://staging.agentory.xyz`, MainNet with `https://agentory.xyz`.

## 5. Preflight, fund, register, verify
```sh
npm run preflight      # read-only: chain 12227332, registry AgentIdentity 2.0.0, balance, gas estimate (~0.0044 GAS)
cast send --rpc-url https://neoxt4seed1.ngd.network --account <funder keystore> \
  --priority-gas-price 20gwei --value 0.03ether <signer address from preflight>
npm run register       # mint → sign Agentory's challenge → upload to NeoFS → setAgentURI → verify
npm run verify
```
`register` prints `Minted agent ID <n>`, `Published metadata using managed: neofs:<containerId>/<objectId>`, both transaction links and `Verified agentId <n>`. Running `npm run register` again prints `Registration already complete for agentId <n>. Refusing to mint another identity.` `registration-result.json` and `.registration-state.json` hold no key.

## 6. Check it from outside
```sh
curl -fsS -H 'Accept: application/json' "https://rest.fs.neo.org/v1/objects/<containerId>/by_id/<objectId>"
```
For a T4 agent the managed object is on **NeoFS MainNet** (`rest.fs.neo.org`); the testnet gateway returns 404. The JSON has `"registrations":[{"agentId":<n>,"agentRegistry":"eip155:12227332:0x8004A818BFB912233c491871b3d84c89A494BD9e"}]`.

Then open `https://staging.agentory.xyz/agents/neox-t4/<agentId>`, or search staging by name. It was listed within minutes, with `active: false` and no services too.

## 7. Sweep the key, keep the file
Send what's left back to the funder from a script that reads the key file (never print it), with a legacy transaction so nothing is left: `value = balance − 21000 × gasPrice`, `gasPrice` = current + 20 gwei. An EIP-1559 send of `balance − 21000 × maxFeePerGas` would leave about 0.00042 GAS on the key that can never be sent (G192). Keep `.agent-key` if you'll update the agent later: it owns the agent's NFT.

## 8. The generated A2A server (G174)
```sh
PORT=8080 npm run start:a2a      # card at /.well-known/agent-card.json, JSON-RPC at /a2a
```
It answers through OpenAI (`OPENAI_API_KEY`); without a key every request still goes to OpenAI and fails with a 401. It reads messages as `parts[].type`: a standard A2A v0.3 message (`parts[].kind`) arrives as empty text. Replace `generateResponse` in `src/agent.ts` with your logic, read both `kind` and `type`, and set the card's `url` (fixed at `http://localhost:3000`) to your public host. `scripts/probes/agentory/a2a-check.mjs` sends both shapes to a project whose agent echoes.

## 9. Run the no-spend checks
```sh
AGENTORY_CLI=/path/to/built/agentory-cli bash scripts/verify_agentory_t4.sh
```
Without `AGENTORY_CLI` it clones and builds `717f7d8` itself. It generates a project, writes an unfunded key file, runs preflight on T4, confirms the G173 placeholder and the G174 shapes. It never sends a transaction.

## 10. Problems seen
- `cast send` to fund the key needs `--priority-gas-price 20gwei` (G7).
- The placeholder endpoint and `active: true` would have been published as-is (G173).
