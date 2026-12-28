#!/usr/bin/env bash
# ERC-8004 setAgentWallet on an Anvil fork of Neo X T4 (G202): keep the identity owner key off the server and name
# the server's playing wallet with setAgentWallet. Uses only Anvil's published test accounts; nothing is broadcast
# to T4. Checks:
#   1. register() from the owner: getAgentWallet = owner
#   2. the playing wallet signs EIP-712 AgentWalletSet(agentId, newWallet, owner, deadline); the owner sends
#      setAgentWallet: getAgentWallet = playing wallet, ownerOf still the owner
#   3. refused: the playing wallet sending it itself ("Not authorized"), a deadline > 5 min ahead, a signature by
#      another key ("invalid wallet sig"), a playing wallet trying setAgentURI (it isn't the owner)
#   4. transferring the NFT clears agentWallet (0x0)
# Needs Foundry (anvil, cast) and jq. Usage: set-agent-wallet-fork.sh [t4-rpc]
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/../../node_guard.sh"   # stop_pids; warns about forgotten nodes
RPC_UP="${1:-https://neoxt4seed1.ngd.network}"
REG=0x8004A818BFB912233c491871b3d84c89A494BD9e   # IdentityRegistry, T4 (bane-labs docs networks.md)
PORT="${PORT:-8619}"; RPC="http://127.0.0.1:$PORT"
# Anvil's default mnemonic accounts 0-2 (public test keys, never funded anywhere real)
OWNER_K=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
PLAY_K=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
OTHER_K=0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a
OWNER=$(cast wallet address $OWNER_K); PLAY=$(cast wallet address $PLAY_K); OTHER=$(cast wallet address $OTHER_K)
fail=0; ok() { echo "PASS $1"; }; bad() { echo "FAIL $1"; fail=1; }
reverts() { local want=$1 out; shift; out=$("$@" 2>&1); grep -q "$want" <<<"$out"; }   # no pipe: pipefail would see cast's exit

echo "anvil: $(anvil --version | head -1)"
anvil --fork-url "$RPC_UP" --port "$PORT" --silent & APID=$!
trap 'stop_pids $APID' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$RPC")" = 12227332 ] || { echo "fork not up"; exit 1; }

# 1. register
cast send $REG 'register()' --private-key $OWNER_K --rpc-url "$RPC" >/dev/null || { echo "register failed"; exit 1; }
ID=$(cast logs --rpc-url "$RPC" --from-block latest --address $REG 'Registered(uint256 indexed,string,address indexed)' --json | jq -r '.[-1].topics[1]' | cast to-dec)
echo "agentId $ID"
[ "$(cast call $REG 'getAgentWallet(uint256)(address)' $ID --rpc-url "$RPC")" = "$OWNER" ] && ok "1 agentWallet defaults to the owner" || bad "1 default agentWallet"

sig_for() {   # $1 signer key, $2 deadline
  local now json
  json=$(jq -n --arg id "$ID" --arg w "$PLAY" --arg o "$OWNER" --arg d "$2" --arg reg "$REG" '{
    types: {EIP712Domain: [{name:"name",type:"string"},{name:"version",type:"string"},{name:"chainId",type:"uint256"},{name:"verifyingContract",type:"address"}],
            AgentWalletSet: [{name:"agentId",type:"uint256"},{name:"newWallet",type:"address"},{name:"owner",type:"address"},{name:"deadline",type:"uint256"}]},
    primaryType: "AgentWalletSet",
    domain: {name:"ERC8004IdentityRegistry", version:"1", chainId:12227332, verifyingContract:$reg},
    message: {agentId:$id, newWallet:$w, owner:$o, deadline:$d}}')
  cast wallet sign --data "$json" --private-key "$1"
}
NOW=$(cast block latest -f timestamp --rpc-url "$RPC")

# 3. refusals first (the agent wallet is still the owner)
S=$(sig_for $PLAY_K $((NOW + 240)))
reverts 'Not authorized' cast send $REG 'setAgentWallet(uint256,address,uint256,bytes)' $ID $PLAY $((NOW + 240)) $S --private-key $PLAY_K --rpc-url "$RPC" && ok "3a playing wallet can't set itself" || bad "3a"
S=$(sig_for $PLAY_K $((NOW + 3600)))
reverts 'deadline too far' cast send $REG 'setAgentWallet(uint256,address,uint256,bytes)' $ID $PLAY $((NOW + 3600)) $S --private-key $OWNER_K --rpc-url "$RPC" && ok "3b deadline 1 h ahead refused" || bad "3b"
S=$(sig_for $OTHER_K $((NOW + 240)))
reverts 'invalid wallet sig' cast send $REG 'setAgentWallet(uint256,address,uint256,bytes)' $ID $PLAY $((NOW + 240)) $S --private-key $OWNER_K --rpc-url "$RPC" && ok "3c signature by another key refused" || bad "3c"

# 2. the real thing
S=$(sig_for $PLAY_K $((NOW + 240)))
cast send $REG 'setAgentWallet(uint256,address,uint256,bytes)' $ID $PLAY $((NOW + 240)) $S --private-key $OWNER_K --priority-gas-price 20gwei --gas-price 40gwei --rpc-url "$RPC" >/dev/null && ok "2 owner sends setAgentWallet with the playing wallet's signature" || bad "2 setAgentWallet"
[ "$(cast call $REG 'getAgentWallet(uint256)(address)' $ID --rpc-url "$RPC")" = "$PLAY" ] && ok "2 getAgentWallet = playing wallet" || bad "2 getAgentWallet"
[ "$(cast call $REG 'ownerOf(uint256)(address)' $ID --rpc-url "$RPC")" = "$OWNER" ] && ok "2 ownerOf still the owner" || bad "2 ownerOf"
cast send $REG 'setAgentURI(uint256,string)' $ID 'https://example.invalid/x.json' --private-key $PLAY_K --rpc-url "$RPC" >/dev/null 2>&1 && bad "3d playing wallet changed the URI" || ok "3d playing wallet can't setAgentURI"

# 4. transfer clears it
cast send $REG 'transferFrom(address,address,uint256)' $OWNER $OTHER $ID --private-key $OWNER_K --rpc-url "$RPC" >/dev/null || bad "4 transfer"
[ "$(cast call $REG 'getAgentWallet(uint256)(address)' $ID --rpc-url "$RPC")" = 0x0000000000000000000000000000000000000000 ] && ok "4 transfer clears agentWallet" || bad "4 cleared"

[ $fail = 0 ] && echo "ALL CHECKS PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
