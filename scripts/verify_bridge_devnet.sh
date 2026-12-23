#!/usr/bin/env bash
# N3 <-> Neo X native bridge, end to end on AxLabs/neox-bridge-devnet (local Docker; no real funds).
# The devnet has no relayer (bane-labs/bridge is private), so scripts/probes/bridge-relay/relay.ts relays by hand,
# signing roots with the devnet's public validator wallets. Steps:
#   1. N3 -> Neo X deposits: CalledByEntry is refused (G42), CustomContracts [GAS, bridge] works; to an EOA and to a
#      contract; relay; EOA credited exactly (×10^10), contract gets NativeClaimable; claimNative by another account.
#   2. Neo X -> N3 withdrawals: _to in display order (credited), _to byte-reversed (G73: credited to the WRONG account),
#      to an N3 contract (NativeClaimable, claimNative by another account, second claim refused).
#   3. Token bridge (NEO NEP-17 <-> NEO ERC-20, scaling 0 on N3 / 18 on Neo X): signer scopes, deposits to an EOA and a
#      contract (paid directly, no claim), Neo X amount checks, withdrawals display/reversed/contract (claimToken),
#      a contract that refuses NEO (claimable stuck), a withdrawal larger than the N3 bridge's NEO (claimable until refilled).
#   4. Message bridge both ways: executable (stored result, allowFailure true/false), store-only, result messages; the
#      relayer translates metadata (N3 StdLib struct <-> ABI); N3 sender = entry script hash; N3 has no allowFailure.
# Setup (once, ~6 min; Colima only shares $HOME, so clone under $HOME, not /tmp):
#   git clone https://github.com/AxLabs/neox-bridge-devnet.git ~/neo-work/neox-bridge-devnet
#   cd ~/neo-work/neox-bridge-devnet && git -c url."https://github.com/".insteadOf=git@github.com: submodule update --init --recursive
#   docker run --rm -v "$PWD/bridge-evm-contracts":/app -w /app node:20 sh -c "npm install && npx hardhat compile"   # typechain-types, else the Neo X deploy fails
#   docker compose -p bridgedevnet up -d neox-node neox-funding neox-contracts neon3-node neon3-funding neon3-contracts
# Usage: [STEPS="1 2 3 4"] bash scripts/verify_bridge_devnet.sh [devnetDir]     (default ~/neo-work/neox-bridge-devnet)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEV="${1:-$HOME/neo-work/neox-bridge-devnet}"
N3=http://127.0.0.1:40332; NX=http://127.0.0.1:8562
P="$REPO/scripts/probes/bridge-relay"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
R() { (cd "$P" && npx tsx relay.ts "$DEV" "$@" 2>&1); }
TK() { (cd "$P" && npx tsx token.ts "$DEV" "$@" 2>&1); }
MS() { (cd "$P" && npx tsx message.ts "$DEV" "$@" 2>&1); }
want() { [[ " ${STEPS:-1 2 3 4} " == *" $1 "* ]]; }
n3bal() { curl -s -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"invokefunction\",\"params\":[\"0xd2a4cff31913016155e38e474a2c06d08be276cf\",\"balanceOf\",[{\"type\":\"Hash160\",\"value\":\"$1\"}]]}" $N3 | python3 -c "import sys,json;print(json.load(sys.stdin)['result']['stack'][0]['value'])"; }
rev() { python3 -c "import sys;print('0x'+bytes.fromhex(sys.argv[1][2:])[::-1].hex())" "$1"; }

echo "== 0. Devnet + probe"
[ -f "$DEV/tools/addresses/n3-addresses.json" ] && [ -f "$DEV/tools/addresses/neox-addresses.json" ] || { echo "  ❌ devnet not deployed at $DEV (see Setup)"; exit 1; }
cast chain-id --rpc-url $NX >/dev/null 2>&1 && curl -s $N3 -d '{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}' >/dev/null || { echo "  ❌ devnet RPCs not answering"; exit 1; }
(cd "$P" && npm install --no-audit --no-fund >/dev/null 2>&1) && pass "probe deps (neon-js $(node -p "require('$P/node_modules/@cityofzion/neon-js/package.json').version"), viem $(node -p "require('$P/node_modules/viem/package.json').version"), $(cast --version | head -1))"
N3B=0x$(python3 -c "import json;print(json.load(open('$DEV/tools/addresses/n3-addresses.json'))['bridge'])")
MB=0x$(python3 -c "import json;print(json.load(open('$DEV/tools/addresses/n3-addresses.json'))['messageBridge'])")
R state | sed 's/^/    /'

if want 1; then
echo "== 1. N3 -> Neo X deposits"
EOA=0x$(openssl rand -hex 20)
SINK=$(R deploy-sink | tail -1); echo "    EVM recipients: EOA $EOA, contract $SINK (1-byte, accepts value)"
OUT=$(R deposit-n3 "$EOA" 100000000 entry)
grep -q "FAULT.*Fee transfer failed" <<<"$OUT" && pass "CalledByEntry signer refused in test run: Fee transfer failed (G42)" || { fail "G42 check"; tail -2 <<<"$OUT"; }
D1=$(R deposit-n3 "$EOA" 100000000); D2=$(R deposit-n3 "$SINK" 150000000)
H1=$(grep -oE "sent depositNative: 0x[0-9a-f]{64} HALT" <<<"$D1" | awk '{print $3}'); H2=$(grep -oE "sent depositNative: 0x[0-9a-f]{64} HALT" <<<"$D2" | awk '{print $3}')
[ -n "$H1" ] && [ -n "$H2" ] && pass "two deposits HALT with CustomContracts [GAS, bridge]: $H1 $(grep -o 'gas [0-9]*' <<<"$D1" | tail -1), $H2" || { fail "deposits"; tail -3 <<<"$D1$D2"; }
OUT=$(R deposits $H1 $H2); grep -E "root|sent" <<<"$OUT" | sed 's/^/    /'
grep -q "root as on N3, to reversed: simulate OK" <<<"$OUT" && pass "Neo X accepted the N3 root bytes as they are; recipient = event bytes reversed (display order)" || fail "deposit relay"
[ "$(cast balance "$EOA" --rpc-url $NX)" = 1000000000000000000 ] && pass "EOA credited exactly 1 GAS (100000000 × 10^10 wei)" || fail "EOA balance $(cast balance "$EOA" --rpc-url $NX)"
[ "$(cast balance "$SINK" --rpc-url $NX)" = 0 ] && pass "contract recipient not paid (claimable, G43)" || fail "contract was paid directly"
NONCE2=$(grep -oE 'N3 NativeDeposit \[\{"type":"Integer","value":"[0-9]+"' <<<"$OUT" | tail -1 | grep -oE '[0-9]+"$' | tr -d '"')
OUT=$(R claim-neox "$NONCE2"); grep -q "status 0x1" <<<"$OUT" && [ "$(cast balance "$SINK" --rpc-url $NX)" = 1500000000000000000 ] \
  && pass "claimNative($NONCE2) on Neo X by another account → contract got 1.5 GAS" || { fail "claim on Neo X"; tail -2 <<<"$OUT"; }

fi

if want 2; then
echo "== 2. Neo X -> N3 withdrawals"
HASH=0x$(openssl rand -hex 20); WRONG=$(rev "$HASH")
ADDR=$(cd "$P" && node --input-type=module -e "import {wallet} from '@cityofzion/neon-js'; console.log(wallet.getAddressFromScriptHash('${HASH#0x}'))")
echo "    N3 recipient $ADDR ($HASH: a random script hash, no key exists), reversed $WRONG"
B0=$(n3bal $HASH); W0=$(n3bal $WRONG); M0=$(n3bal $MB)
R withdraw-neox "$ADDR" 0.4 | tail -1 | sed 's/^/    /'
R withdraw-neox "$WRONG" 0.2 | tail -1 | sed 's/^/    /'
R withdraw-neox "$MB" 0.3 | tail -1 | sed 's/^/    /'
OUT=$(R withdrawals); grep -E "root|sent|NativeClaimable" <<<"$OUT" | cut -c1-160 | sed 's/^/    /'
grep -q "sent withdrawNative: 0x[0-9a-f]* HALT" <<<"$OUT" && grep -q "^root as on Neo X" <<<"$OUT" && ! grep -q "^root byte-reversed" <<<"$OUT" \
  && pass "N3 accepted the Neo X withdrawal root bytes as they are (secp256r1 sigs over network ‖ linkedChainId ‖ root)" || fail "withdrawal relay"
[ "$(( $(n3bal $HASH) - B0 ))" = 40000000 ] && pass "display-order _to: $ADDR credited exactly 0.4 GAS (G73 N3 side)" || fail "display-order recipient: $(( $(n3bal $HASH) - B0 ))"
[ "$(( $(n3bal $WRONG) - W0 ))" = 20000000 ] && pass "byte-reversed _to: 0.2 GAS went to $WRONG, not to $ADDR (G73 failure mode, no revert anywhere)" || fail "reversed recipient"
CN=$(grep -oE 'NativeClaimable \[\{"type":"Integer","value":"[0-9]+"' <<<"$OUT" | grep -oE '[0-9]+"$' | tr -d '"')
[ -n "$CN" ] && [ "$(n3bal $MB)" = "$M0" ] && pass "N3 contract recipient (MessageBridge) not paid: NativeClaimable nonce $CN" || fail "N3 claimable"
OUT=$(R claim-n3 "$CN"); grep -q "sent claimNative: 0x[0-9a-f]* HALT" <<<"$OUT" && [ "$(( $(n3bal $MB) - M0 ))" = 30000000 ] \
  && pass "claimNative($CN) on N3 by another account → contract got 0.3 GAS ($(grep -o 'gas [0-9]*' <<<"$OUT" | tail -1))" || { fail "claim on N3"; tail -2 <<<"$OUT"; }
grep -q "No claim found" <<<"$(R claim-n3 "$CN")" && pass "second claimNative($CN) refused: No claim found" || fail "double claim"
R state | sed 's/^/    /'
fi

if want 3; then
echo "== 3. Token bridge: NEO (N3, 0 decimals) <-> NEO ERC-20 (Neo X, 18 decimals)"
DEPLOYER_N3=$(python3 -c "import json;print(json.load(open('$DEV/tools/neon3-funding/neon3-wallets/deployer.json'))['accounts'][0]['address'])")
NEO=0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5
NEOBAL=$(TK balance-n3 "$DEPLOYER_N3"); [ "$NEOBAL" -ge 10 ] || { TK fund-n3 20 | tail -1 | sed 's/^/    /'; }
TK state | sed 's/^/    /'
S3=$(TK n3-sink | tail -1); XS=$(R deploy-sink | tail -1); EOA=0x$(openssl rand -hex 20)
echo "    N3 test contract $S3 (accepts any NEP-17), Neo X contract $XS, Neo X EOA $EOA"
grep -q "Fee transfer failed" <<<"$(TK deposit-n3 "$EOA" 2 entry)" && grep -q "Token transfer failed" <<<"$(TK deposit-n3 "$EOA" 2 gas-bridge)" \
  && pass "depositToken: CalledByEntry → Fee transfer failed; CustomContracts [GAS, bridge] → Token transfer failed (G42 for tokens)" || fail "token scope checks"
D1=$(TK deposit-n3 "$EOA" 2); D2=$(TK deposit-n3 "$XS" 1)
H1=$(grep -oE "sent depositToken: 0x[0-9a-f]{64} HALT" <<<"$D1" | awk '{print $3}'); H2=$(grep -oE "sent depositToken: 0x[0-9a-f]{64} HALT" <<<"$D2" | awk '{print $3}')
[ -n "$H1" ] && [ -n "$H2" ] && pass "depositToken with CustomContracts [GAS, NEO] HALT ($(grep -o 'gas [0-9]*' <<<"$D1" | tail -1)): $H1, $H2" || { fail "token deposits"; tail -3 <<<"$D1$D2"; }
OUT=$(TK deposits $H1 $H2); grep -E "simulate|sent" <<<"$OUT" | sed 's/^/    /'
grep -q "simulate OK" <<<"$OUT" && grep -q "status 0x1" <<<"$OUT" && pass "Neo X depositToken accepted the N3 token depositRoot as is (recipients display order, amounts × 10^18)" || fail "token deposit relay"
[ "$(TK balance-neox "$EOA")" = 2000000000000000000 ] && pass "EOA got exactly 2 NEO ERC-20 (2 × 10^18)" || fail "EOA token balance $(TK balance-neox "$EOA")"
[ "$(TK balance-neox "$XS")" = 1000000000000000000 ] && pass "Neo X contract recipient paid directly (no TokenClaimable, unlike native GAS: G43 is native-only on Neo X)" || fail "contract token balance"
OUT=$(TK simulate-withdraw "$DEPLOYER_N3" 1500000000000000000); grep -q 0x2c5211c6 <<<"$OUT" && pass "withdrawToken 1.5 NEO reverts InvalidAmount (0x2c5211c6: not a multiple of 10^18)" || { fail "InvalidAmount"; tail -1 <<<"$OUT"; }
OUT=$(TK simulate-withdraw "$DEPLOYER_N3" 500000000000000000); grep -q 0xf6a1af31 <<<"$OUT" && pass "withdrawToken 0.5 NEO reverts AmountBelowMinAmount (0xf6a1af31)" || { fail "AmountBelowMinAmount"; tail -1 <<<"$OUT"; }
HASH=0x$(openssl rand -hex 20); WRONG=$(rev "$HASH"); MBN3=0x$(python3 -c "import json;print(json.load(open('$DEV/tools/addresses/n3-addresses.json'))['messageBridge'])")
for a in "$HASH" "$WRONG" "$S3" "$MBN3"; do TK withdraw-neox "$a" 1000000000000000000 | tail -1 | sed 's/^/    /'; done
OUT=$(TK withdrawals); grep -E "withdrawal nonce|sent" <<<"$OUT" | cut -c1-160 | sed 's/^/    /'
grep -q "sent withdrawToken: 0x[0-9a-f]* HALT" <<<"$OUT" && pass "N3 withdrawToken accepted the Neo X token withdrawalRoot as is ($(grep -o 'gas [0-9]*' <<<"$OUT" | tail -1))" || fail "token withdrawal relay"
[ "$(TK balance-n3 "$HASH")" = 1 ] && [ "$(TK balance-n3 "$WRONG")" = 1 ] && pass "display-order _to credited 1 NEO; byte-reversed _to credited the reversed hash instead (G73, tokens too)" || fail "token G73 check"
CN=$(grep -oE 'TokenClaimable \[[^]]*' <<<"$OUT" | grep -oE '"Integer","value":"[0-9]+"' | sed -n '1p' | grep -oE '[0-9]+')
CM=$(grep -oE 'TokenClaimable \[[^]]*' <<<"$OUT" | grep -oE '"Integer","value":"[0-9]+"' | sed -n '3p' | grep -oE '[0-9]+')
grep -q "Only GasToken payments are accepted" <<<"$(TK claim-n3 "$CM")" && pass "claimable $CM to the N3 MessageBridge can't be claimed: its onNEP17Payment refuses NEO (stuck for good; tried while the bridge still holds NEO)" || fail "refusing contract check"
OUT=$(TK claim-n3 "$CN"); grep -q "sent claimToken: 0x[0-9a-f]* HALT" <<<"$OUT" && [ "$(TK balance-n3 "$S3")" -ge 1 ] && pass "N3 contract recipient: TokenClaimable $CN, claimToken by another account → contract got the NEO ($(grep -o 'gas [0-9]*' <<<"$OUT" | tail -1))" || { fail "token claim"; tail -1 <<<"$OUT"; }
grep -q "No claim found" <<<"$(TK claim-n3 "$CN")" && pass "second claimToken($CN) refused: No claim found" || fail "token double claim"
B=$(TK balance-n3 "0x$(python3 -c "import json;print(json.load(open('$DEV/tools/addresses/n3-addresses.json'))['bridge'])")"); BIG=$((B + 1))
TK withdraw-neox "$DEPLOYER_N3" "${BIG}000000000000000000" | tail -1 | sed 's/^/    /'
OUT=$(TK withdrawals); CB=$(grep -oE 'TokenClaimable \[[^]]*' <<<"$OUT" | grep -oE '"Integer","value":"[0-9]+"' | sed -n '1p' | grep -oE '[0-9]+')
[ -n "$CB" ] && grep -q "Claim transfer failed" <<<"$(TK claim-n3 "$CB")" && pass "withdrawal of $BIG NEO with $B in the N3 bridge → TokenClaimable $CB for an ordinary account; claim fails (Claim transfer failed)" || fail "over-balance withdrawal"
D3=$(TK deposit-n3 "$EOA" 1); H3=$(grep -oE "sent depositToken: 0x[0-9a-f]{64} HALT" <<<"$D3" | awk '{print $3}')
OUT=$(TK claim-n3 "$CB"); grep -q "sent claimToken: 0x[0-9a-f]* HALT" <<<"$OUT" && pass "after a 1 NEO deposit refilled the bridge, claimToken($CB) paid out" || { fail "claim after refill"; tail -1 <<<"$OUT"; }
TK deposits "$H3" | grep -q "status 0x1" && pass "pending deposit relayed (state in sync)" || fail "last deposit relay"
TK state | sed 's/^/    /'
fi

if want 4; then
echo "== 4. Message bridge, both directions"
NXT=$(python3 -c "import json;print(json.load(open('$DEV/tools/addresses/neox-addresses.json'))['neoToken'])"); NXB=$(python3 -c "import json;print(json.load(open('$DEV/tools/addresses/neox-addresses.json'))['bridge'])")
EM=$(python3 -c "import json;print(json.load(open('$DEV/tools/addresses/n3-addresses.json'))['executionManager'])")
S3=$(TK n3-sink | tail -1)
nonce() { MS nonces | grep -oE "$1=[0-9]+" | cut -d= -f2; }
BAL=$(cast calldata "balanceOf(address)" "$NXB"); XFER=$(cast calldata "transfer(address,uint256)" 0x1111111111111111111111111111111111111111 1)
grep -q "Fee transfer failed" <<<"$(MS send-n3 exec "$NXT" "$BAL" true false entry)" && pass "N3 sendExecutableMessage with CalledByEntry → Fee transfer failed (fee payer needs CustomContracts [GAS])" || fail "message scope"
A=$(nonce n3ToNeox)
OUT=$(MS send-n3 exec "$NXT" "$BAL" true false); grep -q "sent sendExecutableMessage: 0x[0-9a-f]* HALT" <<<"$OUT" || fail "N3 send"
grep -q "tx sender is NOT the metadata sender; metadata sender == hash160(tx script)" <<<"$OUT" && pass "N3 message metadata sender = hash160 of the tx script (the entry script), not the signing account" || { fail "sender check"; grep metadata <<<"$OUT"; }
MS send-n3 exec "$NXT" "$XFER" true true | grep -q HALT; MS send-n3 exec "$NXT" "$XFER" true false | grep -q HALT; TXT="hello $RANDOM"; MS send-n3 store "$TXT" | grep -q HALT
OUT=$(MS to-neox); grep -E "MessageSend|simulate|sent" <<<"$OUT" | cut -c1-150 | sed 's/^/    /'
[ "$(grep -c "==" <<<"$OUT")" = 4 ] && ! grep -q "!=" <<<"$OUT" && grep -q "status 0x1" <<<"$OUT" \
  && pass "N3 → Neo X: metadata translated StdLib → ABI; keccak(encodePacked) == N3 messageHash ×4; storeMessages accepted the N3 root as is" || fail "message relay to Neo X"
OUT=$(MS exec-neox $((A+1))); grep -q "OK (true, 0x" <<<"$OUT" && pass "executeMessage($((A+1))): view call → (true, balance); result stored" || { fail "exec 1"; tail -1 <<<"$OUT"; }
OUT=$(MS exec-neox $((A+2))); grep -q "OK (false, 0xe450d38c" <<<"$OUT" && pass "executeMessage($((A+2))) allowFailure=true: target reverted → tx succeeds, result (false, ERC20InsufficientBalance), marked executed" || { fail "exec 2"; tail -1 <<<"$OUT"; }
OUT=$(MS exec-neox $((A+3))); grep -q "0x15fcd675" <<<"$OUT" && pass "executeMessage($((A+3))) allowFailure=false: reverts ExecutionFailed (0x15fcd675); stays executable" || { fail "exec 3"; tail -1 <<<"$OUT"; }
OUT=$(MS exec-neox $((A+4))); grep -q "0x8309d873" <<<"$OUT" && grep -q "$TXT" <<<"$OUT" && pass "store-only $((A+4)): text readable with getEvmMessage, executeMessage reverts UnsupportedMessageType (0x8309d873)" || { fail "store-only"; tail -2 <<<"$OUT"; }
grep -q "0x2ad81d67" <<<"$(MS exec-neox $((A+1)))" && pass "second executeMessage($((A+1))) reverts MessageAlreadyExecuted" || fail "double exec"
X=$(nonce neoxToN3)
MS send-neox exec "$S3" record 15 '[{"type":"String","value":"hi from Neo X"}]' true | grep -q "status 0x1"
MS send-neox exec "$S3" record 5 '[{"type":"String","value":"read-only flags"}]' true | grep -q "status 0x1"
MS send-neox exec "$S3" fail 15 '[]' true | grep -q "status 0x1"; MS send-neox store "hello from Neo X" | grep -q "status 0x1"
MS send-neox result $((A+1)) | grep -q "status 0x1"
OUT=$(MS to-n3); grep -E "MessageSend|sent" <<<"$OUT" | cut -c1-170 | sed 's/^/    /'
grep -q "sent storeMessages: 0x[0-9a-f]* HALT" <<<"$OUT" && pass "Neo X → N3: metadata translated ABI → StdLib (serializeMetadata* helpers); storeMessages accepted the Neo X root as is" || fail "message relay to N3"
EMSTORED=$(python3 -c "import base64;print(base64.b64encode(bytes.fromhex('$EM')[::-1]).decode())")
OUT=$(MS exec-n3 $((X+1))); grep -q "Recorded \[{\"type\":\"ByteString\",\"value\":\"$EMSTORED\"" <<<"$OUT" && pass "executeMessage($((X+1))) on N3: target ran; its caller is the ExecutionManager ($EM), not the Neo X sender ($(grep -o 'gas [0-9]*' <<<"$OUT" | tail -1))" || { fail "N3 exec 1"; tail -2 <<<"$OUT"; }
grep -q '"value":"13"' <<<"$(MS result-n3 $((X+1)))" && pass "getNeoExecutionResult($((X+1))) = 13 (stored result)" || fail "N3 result"
grep -q "Cannot call this SYSCALL with the flag ReadOnly" <<<"$(MS exec-n3 $((X+2)))" && pass "message $((X+2)) with callFlags ReadOnly on a writing method FAULTs: can never run (flags are part of the message)" || fail "N3 readonly"
grep -q "fail on purpose" <<<"$(MS exec-n3 $((X+3)))" && grep -q '"value":"0"' <<<"$(MS meta-n3 $((X+3)) | head -1)" && pass "message $((X+3)) whose call throws FAULTs the whole executeMessage tx (no allowFailure on N3); still unexecuted" || fail "N3 fail"
grep -q "Message metadata type is not executable" <<<"$(MS exec-n3 $((X+4)))" && pass "store-only $((X+4)) on N3: executeMessage refused" || fail "N3 store-only"
grep -q '"success":true' <<<"$(MS evm-result-n3 $((A+1)))" && pass "Neo X result of message $((A+1)) delivered to N3 (getEvmExecutionResult = ABI (true, balance))" || fail "evm result on N3"
MS send-n3 result $((X+1)) | grep -q "sent sendResultMessage"; OUT=$(MS to-neox); grep -q "status 0x1" <<<"$OUT" || fail "result relay"
grep -q '0x21010d = "13"' <<<"$(MS neo-result-neox $((X+1)))" && pass "N3 result of message $((X+1)) delivered to Neo X: getNeoExecutionResult = StdLib bytes 0x21010d (Integer 13)" || fail "neo result on Neo X"
MS state | sed 's/^/    /'
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL CHECKS PASSED"; else echo "RESULT: SOME CHECKS FAILED"; fi
exit "$FAILED"
