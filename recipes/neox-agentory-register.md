# Recipe: register an ERC-8004 agent on Neo X T4 with Agentory CLI (listed on Agentory staging)

**Status:** ✅ Tested 2026-12-17 (macOS arm64): registration run by hand with the commands below (agentId 7 on T4, listed at `https://staging.agentory.xyz/agents/neox-t4/7`); generation, the key file, preflight, the placeholder refusal, the challenge checks (on an Anvil fork of T4) and the A2A server re-run with `bash scripts/verify_agentory_t4.sh` (sends nothing on T4). Tools: Node 24.22.3, agentory-cli **1.4.3** at `a59d7e3` (built from GitHub), Foundry 1.10.1, generated project with viem 2.58.10, tsx 4.23.15, TypeScript 5.9.3, express 4.22.3, openai 4.104.0.
**Use 1.4.3 or later.** On 1.4.2 or earlier the generated key isn't saved (G170), the managed upload signs any challenge text (G171), the placeholder endpoint is registered without a warning (G173) and the A2A server misreads v0.3 messages (G174); each gotcha says what to do on an older version.
**Costs on T4:** `register()` ~109k gas and `setAgentURI` ~126k gas: about 0.0095 GAS at 20/40 gwei, plus the transfers to fund the key and sweep it back (0.011 GAS for the whole run). Transactions: `register` `0x7814e3d7ae15eaa5854cd02cf740274dce5f5ecad13396efcd0420b727f59fb7`, `setAgentURI` `0x8c17241d03553123cc962c6a6ff8ae95c5cd87e565bad01845563bebee33e862`, sweep `0x07670115147e49946c3354eeb10697a4d247a2a4affcb7d91b399d5cdaa1cf80`. Managed metadata storage is free.
**Public:** a T4 registration shows up on Agentory staging within minutes, with its name and description. MainNet registration (Agentory production) is the same flow with `chain: "neox-mainnet"` and `NEOX_MAINNET_WRITES=yes`; it wasn't run here.
**Background:** `knowledge/concepts/neox-agents.md` §3 (what it generates, comparison with `templates/neox-erc8004-agent`), `knowledge/security-review.md` §6.7, gotchas G170, G171, G173, G174. AxLabs' own runbook: `docs/neox-t4-demo.md` in the CLI repo.

## 1. Build the CLI
```sh
git clone https://github.com/AxLabs/agentory-cli.git && cd agentory-cli
git checkout a59d7e3          # release 1.4.3, the tested commit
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
`features: []` gives a registration-only project. With no `agentWallet` in the config, the CLI generates a key (next section). Generating again into the same folder stops with "already exists" rather than overwrite the key.

## 3. The key file (G170, G171)
The CLI saved the new key to `.agent-key` (mode 600, listed in `.gitignore`) and wrote `.env` (mode 600) with `PRIVATE_KEY_FILE=.agent-key`. It printed the address and the file's path, never the key. **Back up `.agent-key` before funding:** it owns the agent's NFT.

Managed storage needs the Agentory origin, which has no default:
```sh
printf 'AGENTORY_API_BASE_URL=https://staging.agentory.xyz\n' >> .env     # MainNet: https://agentory.xyz
```
The managed upload signs Agentory's upload statement with this key. 1.4.3 signs it only when it names this signer, chain, registry, agent id and metadata hash, and refuses anything else with "Nothing was signed". Keep the key for this agent only, not a wallet that holds anything else.

To use your own key instead, set `PRIVATE_KEY_FILE` in `.env` to a mode-600, gitignored file (`node /path/to/scripts/probes/agentory/new-key-file.mjs .agent-key` writes one and prints only the address).

## 4. Edit what gets published (G173)
`src/agent-config.ts` is what goes into the public registration file. With A2A on it holds a placeholder:
```ts
  active: true,
  services: [{ "name": "A2A", "endpoint": "https://YOUR_PUBLIC_HOST/.well-known/agent-card.json" }],
```
Preflight warns about it and `npm run register` refuses while it's there ("Registration refused; nothing was sent"), but any other endpoint, `localhost` included, is published as written. Put your agent's public card URL there, or for an agent that isn't served yet:
```ts
  active: false,
  services: [],
```

## 5. Preflight, fund, register, verify
```sh
npm run preflight      # read-only: signer, chain 12227332, registry AgentIdentity 2.0.0, balance, gas estimate (~0.0044 GAS), placeholder warning
cast send --rpc-url https://neoxt4seed1.ngd.network --account <funder keystore> \
  --priority-gas-price 20gwei --value 0.03ether <signer address from preflight>
npm run register       # mint → sign Agentory's challenge → upload to NeoFS → setAgentURI → verify
npm run verify
```
Check that preflight's `Signer` is the address the CLI printed before you fund it. `register` prints `Minted agent ID <n>`, `Published metadata using managed: neofs:<containerId>/<objectId>`, both transaction links and `Verified agentId <n>`. Running `npm run register` again prints `Registration already complete for agentId <n>. Refusing to mint another identity.` `registration-result.json` and `.registration-state.json` hold no key.

## 6. Check it from outside
```sh
curl -fsS -H 'Accept: application/json' "https://rest.fs.neo.org/v1/objects/<containerId>/by_id/<objectId>"
```
For a T4 agent the managed object is on **NeoFS MainNet** (`rest.fs.neo.org`); the testnet gateway returns 404. The JSON has `"registrations":[{"agentId":<n>,"agentRegistry":"eip155:12227332:0x8004A818BFB912233c491871b3d84c89A494BD9e"}]`.

Then open `https://staging.agentory.xyz/agents/neox-t4/<agentId>`, or search staging by name. It was listed within minutes, with `active: false` and no services too.

## 7. Sweep the key, keep the file
Send what's left back to the funder from a script that reads the key file (never print it), with a legacy transaction so nothing is left: `value = balance − 21000 × gasPrice`, `gasPrice` = base fee + base fee / 8 + 20 gwei. An EIP-1559 send of `balance − 21000 × maxFeePerGas` would leave about 0.00042 GAS on the key that can never be sent (G192). Keep `.agent-key` if you'll update the agent later: it owns the agent's NFT.

## 8. The generated A2A server (G174)
```sh
PORT=8080 PUBLIC_URL=https://<your host> npm run start:a2a      # card at /.well-known/agent-card.json, JSON-RPC at /a2a
```
It speaks A2A v0.3 (`message/send`, `tasks/get`, `tasks/cancel`) and its card declares `protocolVersion: "0.3.0"` with `PUBLIC_URL` + `/a2a` as its url. Without `OPENAI_API_KEY` it answers "LLM not configured … You said: …"; with one, `src/agent.ts` calls OpenAI `gpt-4o-mini`. Put your own logic in `generateResponse`. The endpoint has no auth or rate limit, so add one before publishing it with an LLM key set. `scripts/probes/agentory/a2a-check.mjs` sends v0.3 and older messages to a running server.

## 9. Run the no-spend checks
```sh
AGENTORY_CLI=/path/to/built/agentory-cli bash scripts/verify_agentory_t4.sh
```
Without `AGENTORY_CLI` it clones and builds `a59d7e3` itself. It generates a project and checks the key file, runs preflight on T4, then on an Anvil fork of T4 (needs Foundry) checks that `register` refuses the placeholder and that the managed upload refuses four wrong challenges from a local stand-in for Agentory's API (`scripts/probes/agentory/fake-agentory-api.mjs`) and signs the right one. Last, the A2A server. It never sends a transaction on T4.

## 10. Problems seen
- `cast send` to fund the key needs `--priority-gas-price 20gwei` (G7).
- `register` fails before minting when `AGENTORY_API_BASE_URL` is missing from `.env`: the CLI-written `.env` holds only `PRIVATE_KEY_FILE`.
