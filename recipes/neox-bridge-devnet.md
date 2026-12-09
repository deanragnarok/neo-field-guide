# Recipe: test the N3 ↔ Neo X native bridge locally (AxLabs devnet + hand relay)

**Status:** ✅ Run 2026-12-03 (`scripts/verify_bridge_devnet.sh`, all checks passed): native bridge, **token bridge (NEO) and message bridge both ways** (steps 3–4; a full run of steps 1–4 takes ≈ 6.5 min).
**Tested with:** `AxLabs/neox-bridge-devnet` `0374dec` (bridge-evm-contracts `230563c`, bridge-neo-contracts `e342a95`, go-ethereum v0.5.1, neo-cli 3.9.1 image) · Colima 0.10.3 · docker-compose 5.8.1 · docker-buildx 0.39.1 · Foundry 1.10.1 (host), 1.5.1 (in the deploy job) · neon-js 5.10.1 · viem 2.58.8 · Node 24 · NeoGo 0.124.0 (N3 test contract only).
**Why a hand relay:** the devnet starts both chains and deploys every bridge contract, but the relayer and validators (`bane-labs/bridge`) aren't public, so nothing crosses by itself (G107). `scripts/probes/bridge-relay/relay.ts` (native), `token.ts` (token bridge) and `message.ts` (message bridge) play the relayer, signing with the devnet's **public** validator wallets (test keys checked into the devnet repo, empty passwords; never use this pattern with real keys).

## 1. Clone (under `$HOME`: Colima shares only your home folder, G107)
```bash
mkdir -p ~/neo-work && cd ~/neo-work
git clone https://github.com/AxLabs/neox-bridge-devnet.git
cd neox-bridge-devnet
git -c url."https://github.com/".insteadOf=git@github.com: submodule update --init --recursive
```
The submodules use `git@github.com:` URLs; the `-c` override fetches them over HTTPS.

## 2. Docker plugins (Colima's `docker` formula has neither)
```bash
brew install docker-compose docker-buildx
mkdir -p ~/.docker/cli-plugins
ln -sfn "$(brew --prefix)/opt/docker-compose/bin/docker-compose" ~/.docker/cli-plugins/docker-compose
ln -sfn "$(brew --prefix)/opt/docker-buildx/bin/docker-buildx" ~/.docker/cli-plugins/docker-buildx
docker info >/dev/null 2>&1 || colima start --cpu 4 --memory 6
```

## 3. Generate the TypeScript contract types once
Without them the Neo X deploy job deploys the contracts and then stops at `Cannot find module '../../typechain-types'`, before it configures and unpauses the native bridge (G107).
```bash
cd ~/neo-work/neox-bridge-devnet/bridge-evm-contracts
docker run --rm -v "$PWD":/app -w /app node:20 sh -c "npm install && npx hardhat compile"
cd ..
```
(In the tested run `node_modules` had already been installed by a first, failing deploy job; `npx hardhat compile` then created `typechain-types/`.)

## 4. Start the chains and deploy (first build ≈ 5 min, later ≈ 40 s + ~2 min of deploy jobs)
```bash
docker compose -p bridgedevnet up -d --build neox-node neox-funding neox-contracts neon3-node neon3-funding neon3-contracts
```
RabbitMQ, Prometheus and Grafana are only for the (missing) relayer; skip them. Wait until both deploy jobs have exited with 0:
```bash
docker ps -a --format '{{.Names}} {{.Status}}'
```
`tools/addresses/n3-addresses.json` and `tools/addresses/neox-addresses.json` then hold the addresses. If a deploy job fails, reset and start again (below). Re-running only the Neo X job on a used chain fails on G66 inside the job.

**Don't `stop` and `start` the devnet** (`docker compose stop` / `start`): the Neo X node comes back rewound to block 2 and never seals another block (G107). Leave it running, or reset both chains. Both keep their data inside the containers (no volumes), so recreating the six services gives a fresh pair with the **same** addresses:
```bash
docker compose -p bridgedevnet up -d --force-recreate neox-node neox-funding neox-contracts neon3-node neon3-funding neon3-contracts
```
(`docker compose -p bridgedevnet down -v` and `up` does the same.)

What you get: Neo X RPC `http://127.0.0.1:8562` (chain id 2312051126, min tip 1 gwei), N3 RPC `http://127.0.0.1:40332`, native bridge on N3 = GAS (min deposit 1 GAS, fee 0.1 GAS), on Neo X fee 0.001 GAS, min 0.1 GAS; 2 validators, threshold 2.

## 5. Run the checks
```bash
# from the repo root
bash scripts/verify_bridge_devnet.sh ~/neo-work/neox-bridge-devnet
```
Expected (abridged, 2nd run):
```
  ✅ CalledByEntry signer refused in test run: Fee transfer failed (G42)
  ✅ two deposits HALT with CustomContracts [GAS, bridge]: … gas 139151, …
      sent depositNative … status 0x1 gasUsed 178355
  ✅ Neo X accepted the N3 root bytes as they are; recipient = event bytes reversed (display order)
  ✅ EOA credited exactly 1 GAS (100000000 × 10^10 wei)
  ✅ contract recipient not paid (claimable, G43)
  ✅ claimNative(6) on Neo X by another account → contract got 1.5 GAS
      sent withdrawNative: … HALT gas 170288
  ✅ N3 accepted the Neo X withdrawal root bytes as they are (secp256r1 sigs over network ‖ linkedChainId ‖ root)
  ✅ display-order _to: NeNDns76hY9CnB8HmmcYAbbd7rncrjDJEf credited exactly 0.4 GAS (G73 N3 side)
  ✅ byte-reversed _to: 0.2 GAS went to 0xca69…0ca6, not to NeNDns76… (G73 failure mode, no revert anywhere)
  ✅ N3 contract recipient (MessageBridge) not paid: NativeClaimable nonce 8
  ✅ claimNative(8) on N3 by another account → contract got 0.3 GAS (gas 51075)
  ✅ second claimNative(8) refused: No claim found
RESULT: ALL CHECKS PASSED
```
Steps 3–4 (token and message bridges), abridged:
```
== 3. Token bridge: NEO (N3, 0 decimals) <-> NEO ERC-20 (Neo X, 18 decimals)
  ✅ depositToken: CalledByEntry → Fee transfer failed; CustomContracts [GAS, bridge] → Token transfer failed (G42 for tokens)
  ✅ depositToken with CustomContracts [GAS, NEO] HALT (gas 133146): …
  ✅ Neo X depositToken accepted the N3 token depositRoot as is (recipients display order, amounts × 10^18)
  ✅ EOA got exactly 2 NEO ERC-20 (2 × 10^18)
  ✅ Neo X contract recipient paid directly (no TokenClaimable, unlike native GAS: G43 is native-only on Neo X)
  ✅ withdrawToken 1.5 NEO reverts InvalidAmount (0x2c5211c6: not a multiple of 10^18)
  ✅ withdrawToken 0.5 NEO reverts AmountBelowMinAmount (0xf6a1af31)
  ✅ N3 withdrawToken accepted the Neo X token withdrawalRoot as is (gas 231324)
  ✅ display-order _to credited 1 NEO; byte-reversed _to credited the reversed hash instead (G73, tokens too)
  ✅ claimable … to the N3 MessageBridge can't be claimed: its onNEP17Payment refuses NEO (stuck for good; …)
  ✅ N3 contract recipient: TokenClaimable …, claimToken by another account → contract got the NEO (gas 51072)
  ✅ second claimToken(…) refused: No claim found
  ✅ withdrawal of 1 NEO with 0 in the N3 bridge → TokenClaimable … for an ordinary account; claim fails (Claim transfer failed)
  ✅ after a 1 NEO deposit refilled the bridge, claimToken(…) paid out
== 4. Message bridge, both directions
  ✅ N3 sendExecutableMessage with CalledByEntry → Fee transfer failed (fee payer needs CustomContracts [GAS])
  ✅ N3 message metadata sender = hash160 of the tx script (the entry script), not the signing account
  ✅ N3 → Neo X: metadata translated StdLib → ABI; keccak(encodePacked) == N3 messageHash ×4; storeMessages accepted the N3 root as is
  ✅ executeMessage(…): view call → (true, balance); result stored
  ✅ executeMessage(…) allowFailure=true: target reverted → tx succeeds, result (false, ERC20InsufficientBalance), marked executed
  ✅ executeMessage(…) allowFailure=false: reverts ExecutionFailed (0x15fcd675); stays executable
  ✅ store-only …: text readable with getEvmMessage, executeMessage reverts UnsupportedMessageType (0x8309d873)
  ✅ Neo X → N3: metadata translated ABI → StdLib (serializeMetadata* helpers); storeMessages accepted the Neo X root as is
  ✅ executeMessage(…) on N3: target ran; its caller is the ExecutionManager (a4cda6c7…a050), not the Neo X sender
  ✅ message … with callFlags ReadOnly on a writing method FAULTs: can never run (flags are part of the message)
  ✅ message … whose call throws FAULTs the whole executeMessage tx (no allowFailure on N3); still unexecuted
  ✅ Neo X result of message … delivered to N3 (getEvmExecutionResult = ABI (true, balance))
  ✅ N3 result of message … delivered to Neo X: getNeoExecutionResult = StdLib bytes 0x21010d (Integer 13)
RESULT: ALL CHECKS PASSED
```
Nonces grow with every run; the script reads them from the chains. Run one part with `STEPS="3 4" bash scripts/verify_bridge_devnet.sh`. Steps 1–4 take ≈ 8 min. Each run of step 3 uses ≈ 3 NEO of the N3 deployer's; the script tops it up (`token.ts fund-n3`) below 10.

## 6. Use the relay probe in your own tests
```bash
# from the repo root
cd scripts/probes/bridge-relay && npm install
npx tsx relay.ts ~/neo-work/neox-bridge-devnet state
npx tsx relay.ts ~/neo-work/neox-bridge-devnet deposit-n3 0x<evm address> 100000000
npx tsx relay.ts ~/neo-work/neox-bridge-devnet deposits 0x<n3 deposit tx> [more txs]
npx tsx relay.ts ~/neo-work/neox-bridge-devnet withdraw-neox <N3 address> 0.4
npx tsx relay.ts ~/neo-work/neox-bridge-devnet withdrawals
npx tsx relay.ts ~/neo-work/neox-bridge-devnet claim-n3 <nonce>
npx tsx relay.ts ~/neo-work/neox-bridge-devnet claim-neox <nonce>
```
Token and message bridges:
```bash
npx tsx token.ts ~/neo-work/neox-bridge-devnet state
npx tsx token.ts ~/neo-work/neox-bridge-devnet deposit-n3 0x<evm address> 2
npx tsx token.ts ~/neo-work/neox-bridge-devnet deposits 0x<n3 depositToken tx>
npx tsx token.ts ~/neo-work/neox-bridge-devnet withdraw-neox <N3 address> 1000000000000000000
npx tsx token.ts ~/neo-work/neox-bridge-devnet withdrawals
npx tsx token.ts ~/neo-work/neox-bridge-devnet claim-n3 <nonce>
npx tsx message.ts ~/neo-work/neox-bridge-devnet send-n3 exec 0x<evm target> 0x<calldata> true false
npx tsx message.ts ~/neo-work/neox-bridge-devnet to-neox
npx tsx message.ts ~/neo-work/neox-bridge-devnet exec-neox <nonce>
npx tsx message.ts ~/neo-work/neox-bridge-devnet send-neox exec 0x<n3 contract> <method> 15 '[{"type":"String","value":"hi"}]' true
npx tsx message.ts ~/neo-work/neox-bridge-devnet to-n3
npx tsx message.ts ~/neo-work/neox-bridge-devnet exec-n3 <nonce>
```
Your own app sends the user-side transactions (a dApp's `depositNative` on N3, `withdrawNative` on Neo X, e.g. `templates/neox-bridge-withdraw-cli` with `--rpc http://127.0.0.1:8562` after pointing `TOKEN_BRIDGE` at the devnet bridge: not run); the probe then does what the real relayer would. How it signs: `knowledge/concepts/bridge.md` §9.

## 7. Clean up
```bash
cd ~/neo-work/neox-bridge-devnet && docker compose -p bridgedevnet down -v
```

## What the knowledge base was missing (found by this run)
- The devnet has no relayer; the hand relay and both signature formats (`bridge.md` §9).
- Root bytes are identical on both chains; the N3 `NativeDeposit` recipient is stored order (`bridge.md` §4a).
- Devnet setup traps (G107) and Foundry 1.10's JSON envelope (G104).
- How the token and message bridges really behave end to end: scopes, scaling, contract recipients, stuck claimables, failed calls, the metadata sender, limits and result formats (G42, G43 corrected, G113–G117; `bridge.md` §5, §6, §9). The docs' message-bridge event/getter names don't match the contract sources.
- `stop`/`start` breaks the devnet's Neo X chain (G107 point 5).
