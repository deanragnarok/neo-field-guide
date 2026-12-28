# Recipe: register an ERC-8004 agent on Neo X T4 with Agentory CLI (listed on Agentory staging)

**Status:** ✅ Tested 2026-12-17 (macOS arm64): registration run by hand with the commands below (agentId 7 on T4, listed at `https://staging.agentory.xyz/agents/neox-t4/7`); generation, the key file, preflight, the placeholder refusal, the challenge checks (on an Anvil fork of T4) and the A2A server verified 2026-12-28 with `bash scripts/verify_agentory_t4.sh` (sends nothing on T4). Tools: Node 24.22.3, agentory-cli **1.4.3** at `a59d7e3` (built from GitHub), Foundry 1.11.0, generated project with viem 2.58.10, tsx 4.23.15, TypeScript 5.9.3, express 4.22.3, openai 4.104.0.
**Use 1.4.3 or later.** On 1.4.2 or earlier the generated key isn't saved (G170), the managed upload signs any challenge text (G171), the placeholder endpoint is registered without a warning (G173) and the A2A server misreads v0.3 messages (G174); each gotcha says what to do on an older version.
**Costs on T4:** `register()` ~109k gas and `setAgentURI` ~126k gas: about 0.0095 GAS at 20/40 gwei, plus the transfers to fund the key and sweep it back (0.011 GAS for the whole run). Transactions: `register` `0x7814e3d7ae15eaa5854cd02cf740274dce5f5ecad13396efcd0420b727f59fb7`, `setAgentURI` `0x8c17241d03553123cc962c6a6ff8ae95c5cd87e565bad01845563bebee33e862`, sweep `0x07670115147e49946c3354eeb10697a4d247a2a4affcb7d91b399d5cdaa1cf80`. Managed metadata storage is free.
**Public:** a T4 registration shows up on Agentory staging within minutes, with its name and description. MainNet registration (Agentory production) is the same flow with `chain: "neox-mainnet"` and `NEOX_MAINNET_WRITES=yes`; it wasn't run here.
**Background:** `knowledge/concepts/neox-agents.md` §3 (what it generates, comparison with `templates/neox-erc8004-agent`), `knowledge/security-review.md` §6.7, gotchas G170, G171, G173, G174, G202. AxLabs' own runbook: `docs/neox-t4-demo.md` in the CLI repo.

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

**The project folder is also what you deploy as the agent's server (§8), and `.gitignore` covers only git.** A Docker build, `rsync`/`scp`, a PaaS or NeoFS upload of the folder ships `.agent-key` with it. Once registered (§5), move the key out; the A2A server doesn't need it, and `register`/`verify` read it from wherever `PRIVATE_KEY_FILE` points:
```sh
mkdir -p ~/keys && chmod 700 ~/keys && mv .agent-key ~/keys/my-agent.key
sed -i.bak "s#^PRIVATE_KEY_FILE=.*#PRIVATE_KEY_FILE=$HOME/keys/my-agent.key#" .env && rm .env.bak
npm run preflight        # Signer: still the same address
```
Keep a backup of that file offline. If you keep it in the folder, list `.agent-key` and `.env` in `.dockerignore` and in every upload's exclude list (`python3 scripts/review.py .` flags `AGENT-KEY-IN-DEPLOY`).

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
Send what's left back to the funder from a script that reads the key file (never print it), with a legacy transaction so nothing is left: `value = balance − 21000 × gasPrice`, `gasPrice` = base fee + base fee / 8 + 20 gwei. An EIP-1559 send of `balance − 21000 × maxFeePerGas` would leave about 0.00042 GAS on the key that can never be sent (G192). Keep the key file (outside the project, §3) if you'll update the agent later: it owns the agent's NFT.

## 8. The generated A2A server (G174)
```sh
PORT=8080 PUBLIC_URL=https://<your host> npm run start:a2a      # card at /.well-known/agent-card.json, JSON-RPC at /a2a
```
It speaks A2A v0.3 (`message/send`, `tasks/get`, `tasks/cancel`) and its card declares `protocolVersion: "0.3.0"` with `PUBLIC_URL` + `/a2a` as its url. Without `OPENAI_API_KEY` it answers "LLM not configured … You said: …"; with one, `src/agent.ts` calls OpenAI `gpt-4o-mini`. Put your own logic in `generateResponse`. The endpoint has no auth or rate limit, so add one before publishing it with an LLM key set. The server never reads the signing key: deploy it without `.agent-key` (§3), and give `OPENAI_API_KEY` to the host as a secret rather than shipping `.env`. `scripts/probes/agentory/a2a-check.mjs` sends v0.3 and older messages to a running server.

## 9. Run the no-spend checks
```sh
AGENTORY_CLI=/path/to/built/agentory-cli bash scripts/verify_agentory_t4.sh
```
Without `AGENTORY_CLI` it clones and builds `a59d7e3` itself. It generates a project and checks the key file, runs preflight on T4, moves the key out of the project and checks preflight still signs as the same address, then on an Anvil fork of T4 (needs Foundry) checks that `register` refuses the placeholder and that the managed upload refuses four wrong challenges from a local stand-in for Agentory's API (`scripts/probes/agentory/fake-agentory-api.mjs`) and signs the right one. Last, the A2A server, with no signing key reachable. It never sends a transaction on T4.

## 10. Problems seen
- `cast send` to fund the key needs `--priority-gas-price 20gwei` (G7).
- `register` fails before minting when `AGENTORY_API_BASE_URL` is missing from `.env`: the CLI-written `.env` holds only `PRIVATE_KEY_FILE`.

## 11. Your own registration file (`metadataStorage: "uri"`, G202)
Use this when the file needs fields the CLI's document doesn't have (it writes only name, description, image, services, `active`, `x402Support`, `supportedTrust` and `registrations[]`), for example an N3 address, or when you host the file yourself. Otherwise stay with `managed` (§2).

**What the CLI does in `uri` mode (1.4.3, from source):** it checks the URI's syntax only (`https://`, `ipfs://` or `neofs:`, at most 2,048 characters; `data:` is refused) and never uploads, fetches or reads the file. `npm run register` sends `register()` and then `setAgentURI(agentId, metadataUri)` straight away; `npm run verify` only compares the `tokenURI` string. **Agentory reads the file once, when it indexes that `setAgentURI`, and doesn't retry a miss.** The file must list the new `agentId`, which only exists after `register()`, so it can't be in place for the CLI's `setAgentURI`. Plan for a second `setAgentURI` of your own:

1. Config: add `"metadataStorage": "uri"` and `"metadataUri": "https://<your host>/<agent>.json"` to `agent.config.json`. To register from a key you already have, set `"agentWallet": "0x…"`; the CLI then generates no key and writes no `.env`, so create `.env` with `PRIVATE_KEY_FILE=<mode-600 key file outside the project>` and `AGENTORY_API_BASE_URL`. The CLI doesn't compare that key with `agentWallet`: `ownerOf` and `getAgentWallet` are whatever key signs. **Use an owner key that stays off the server**, not the agent's playing wallet: the registrant owns the NFT and can repoint the URI, and a playing wallet has to live on the server. Name the playing wallet afterwards with step 2b.
2. `npm run preflight`, fund, `npm run register` as in §5. Note the `agentId`.
   2b. *(Optional)* make `getAgentWallet` the agent's playing wallet without putting the owner key on the server. On the server, the playing wallet signs (Foundry keystore `play`; the deadline may be at most 5 minutes ahead):
   ```sh
   REG=0x8004A818BFB912233c491871b3d84c89A494BD9e; ID=42; OWNER=0x…owner; PLAY=0x…playing
   DEADLINE=$(( $(cast block latest -f timestamp --rpc-url https://neoxt4seed1.ngd.network) + 240 ))
   cast wallet sign --account play --data "$(jq -n --arg id $ID --arg w $PLAY --arg o $OWNER --arg d $DEADLINE --arg reg $REG '{
     types: {EIP712Domain: [{name:"name",type:"string"},{name:"version",type:"string"},{name:"chainId",type:"uint256"},{name:"verifyingContract",type:"address"}],
             AgentWalletSet: [{name:"agentId",type:"uint256"},{name:"newWallet",type:"address"},{name:"owner",type:"address"},{name:"deadline",type:"uint256"}]},
     primaryType: "AgentWalletSet",
     domain: {name:"ERC8004IdentityRegistry", version:"1", chainId:12227332, verifyingContract:$reg},
     message: {agentId:$id, newWallet:$w, owner:$o, deadline:$d}}')"
   ```
   On the owner's machine, the owner key from step 1 has to be in a Foundry keystore first: `cast wallet import owner --interactive` (it prompts for the key, so it stays out of the shell history). Do this before signing. Without the two fee flags T4 can refuse the transaction (G7) while the 5 minutes run out.

   Copy the printed signature (not the key) to the owner's machine and send it from there before the deadline:
   ```sh
   cast send $REG 'setAgentWallet(uint256,address,uint256,bytes)' $ID $PLAY $DEADLINE <signature> --account owner --priority-gas-price 20gwei --gas-price 40gwei --rpc-url https://neoxt4seed1.ngd.network
   cast call $REG 'getAgentWallet(uint256)(address)' $ID --rpc-url https://neoxt4seed1.ngd.network   # → the playing wallet
   ```
   MainNet: chain ID 47763 and the MainNet registry. Transferring the NFT clears the agent wallet; repeat this after a transfer. Checked on an Anvil fork of T4 with `scripts/probes/agentory/set-agent-wallet-fork.sh` (2026-12-19), which also shows the refusals (sender not the owner, deadline too far, wrong signer).
3. Write the file with that id and publish it:
   ```json
   {
     "type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
     "name": "My Neo X agent",
     "description": "What it does, in one sentence.",
     "services": [],
     "active": false,
     "registrations": [{ "agentId": 42, "agentRegistry": "eip155:12227332:0x8004A818BFB912233c491871b3d84c89A494BD9e" }],
     "neoN3": { "chain": "neo3:testnet", "address": "N…" }
   }
   ```
   Fetch it once yourself: it must answer 200 with `application/json`.
4. Point the agent at it again, from the project folder (uses the project's viem and `PRIVATE_KEY_FILE`; checks ownership, the content type and the `registrations[]` entry, then simulates):
   ```sh
   PRIVATE_KEY_FILE=~/keys/my-agent.key node /path/to/scripts/probes/agentory/set-agent-uri.mjs https://neoxt4seed1.ngd.network 42 https://<your host>/<agent>.json
   # same command + --send to send it; + --data to store the file on chain as a data: URI instead
   ```
5. Check `https://staging.agentory.xyz/api/agents/neox-t4/<agentId>` after a few minutes: `metadataStatus` should be `decoded` and `registrationJson` should hold your fields.

**Where to host it on T4:** not on the NeoFS **TestNet** gateway (`rest.t5.fs.neo.org`). A T4 agent's file there wasn't read even when it loaded fine (observed 2026-12-17 by an outside project; the cause isn't confirmed from Agentory's code). That rules out keeping a T4 agent's file on NeoFS TestNet. Use an https host Agentory can read, a NeoFS MainNet object, or `--data`.

**`data:` URIs** (`--data`): Agentory decodes them and keeps your extra fields. They are stored on chain: about 690 gas a byte on top of a short URI (a 1,397-character URI used 963,353 gas, 0.0385 GAS at 40 gwei; a URL update about 50,000 gas), much less when it overwrites an earlier long URI. The script minifies the JSON. **Everything in a `data:` URI is public for good:** changing the URI later doesn't remove it from history, so put nothing in it you wouldn't publish (no keys, tokens, emails or private endpoints).

Checked 2026-12-17: the CLI from source (1.4.3, `a59d7e3`); `set-agent-uri.mjs` on an Anvil fork of T4 (Foundry 1.10.1, viem 2.58.8: refuses a non-owner key, a file listing another id and a 404; sends a URL and a `data:` URI and checks `tokenURI`); Agentory staging's API read-only for agents registered this way (`decoded`, custom field kept). The full `register` → publish → `setAgentURI` sequence on T4 was run by that outside project with its own script, not with this one.

