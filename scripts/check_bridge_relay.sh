#!/usr/bin/env bash
# Is the N3 <-> Neo X bridge relay keeping up? Compares every nonce pair on both chains (read-only, no keys):
#   native  Neo X -> N3  withdrawals   Neo X nativeBridge().withdrawalState.nonce  vs  N3 nativeWithdrawalNonce
#   native  N3 -> Neo X  deposits      N3 nativeDepositNonce                       vs  Neo X depositState.nonce
#   message Neo X -> N3                Neo X evmToNeoState().nonce                  vs  N3 evmToNeoNonce
#   message N3 -> Neo X                N3 neoToEvmNonce                             vs  Neo X neoToEvmState().nonce
#   token   each registered pair (N3 getRegisteredTokens), both directions
# A destination behind its origin means items are waiting. A gap that doesn't close within a few minutes means
# the relay is stalled (concepts/bridge.md §1 box): don't send withdrawals, messages or Neo Oracle Gateway requests.
# Equal nonces mean NOTHING IS WAITING, not that the relay works: if it stopped and nobody has sent since, every pair
# is equal. Around a hard fork, stop sending expiring items (messages, Gateway requests) before the fork block and
# resume by hand, in steps: a small native withdrawal crosses (it waits, it doesn't expire); then one message or one
# Gateway request of your own completes (a crossed withdrawal doesn't show that messages are executed); then open up.
# For a keeper that pauses Gateway requests: GATEWAY=1 WAIT=300. GATEWAY=1 checks only the two rows they use (native and
# message, Neo X -> N3). Without WAIT any item in flight (9-30 s) exits 2, and one RPC error exits 1. With WAIT the script
# follows the nonces it saw FIRST until N3 reaches them (newer items don't count) and retries RPC errors until WAIT runs out.
# Exit 2 -> pause. Exit 1 -> run it once more with other nodes (NEOX_RPC, N3_RPC; an N3 node that
# passes check_huyao_live.py, G207); pause if that fails too.
# Exit 0 -> do NOTHING: the keeper never unpauses
# (its key may only pause), or it would lift a pause set before a fork while nothing is being sent. A person unpauses.
# Usage: bash scripts/check_bridge_relay.sh [testnet|mainnet]     (default testnet = Neo X T4 + N3 TestNet)
#        WAIT=300 bash scripts/check_bridge_relay.sh               allow 300 s for what is waiting now to arrive (POLL=15 s)
# N3 nodes: each round uses the first node of the list that answers for the right network (NSPCC, then COZ).
# N3_RPC=<url>[,<url>...] replaces the list.
# Exit: 0 nothing waiting (or it arrived within WAIT), 2 still waiting, 1 RPC error. Needs cast (Foundry) and python3.
set -uo pipefail
NET=${1:-testnet}
case "$NET" in
  testnet) X=${NEOX_RPC:-https://testnet.rpc.banelabs.org}; N3LIST=${N3_RPC:-https://rpc.t5.n3.nspcc.ru:20331,https://testnet1.neo.coz.io:443}; MAGIC=894710606
           N3BRIDGE=0x2ba94444d43c9a084a5660982a9f95f43f07422e ;;
  mainnet) X=${NEOX_RPC:-https://mainnet-1.rpc.banelabs.org}; N3LIST=${N3_RPC:-https://rpc10.n3.nspcc.ru:10331,https://mainnet1.neo.coz.io:443}; MAGIC=860833102
           N3BRIDGE=0xbb19cfc864b73159277e1fd39694b3fd5fc613d2 ;;
  *) echo "usage: $0 [testnet|mainnet]"; exit 1 ;;
esac
XBRIDGE=0x1212000000000000000000000000000000000004
XMSG=0x1212000000000000000000000000000000000009
N3MSG=0xde9cc59df7484ae2f2d2c1ce7a66dccbd5c8bd11   # same hash on both networks (G45)

# n3call <method> <params JSON> -> the result as JSON. Sends a User-Agent: COZ nodes answer 403 to Python's default one (G15).
n3call() {
  python3 - "$N3" "$@" <<'PY'
import json, sys, urllib.request
rpc, m, params = sys.argv[1:4]
req = urllib.request.Request(rpc, json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": json.loads(params)}).encode(),
      {"Content-Type": "application/json", "User-Agent": "neo-bridge-check/1.0"})
try: d = json.load(urllib.request.urlopen(req, timeout=20))
except Exception as e: sys.exit(f"  {rpc}: {e}")
if "result" not in d: sys.exit(f"  {rpc}: {d.get('error')}")
r = d["result"]
if m == "invokefunction" and r["state"] != "HALT": sys.exit(f"  {rpc}: {json.loads(params)[1]}: {r['state']} {r.get('exception')}")
print(json.dumps(r))
PY
}
n3() {  # n3 <contract> <method> -> first stack item (integer, or a list of stored-order hex)
  local r; r=$(n3call invokefunction "[\"$1\",\"$2\",[]]") || return 1
  python3 -c '
import base64, json, sys
s = json.loads(sys.argv[1])["stack"][0]
print(" ".join(base64.b64decode(i["value"]).hex() for i in s["value"]) if s["type"] == "Array" else s.get("value"))' "$r"
}
pick_n3() {  # sets N3 to the first node of the list that answers with this network's magic
  local u r m
  for u in ${N3LIST//,/ }; do
    N3=$u; r=$(n3call getversion '[]') || continue
    m=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["protocol"]["network"])' "$r")
    [ "$m" = "$MAGIC" ] && { echo "  N3 node: $N3"; return 0; }
    echo "  $u is on network $m, not N3 $NET ($MAGIC)"
  done
  return 1
}
xnonce() { cast call "$@" -r "$X" 2>/dev/null | head -1 | awk '{print $1}'; }   # first field of the first line

check() {
  GAP=0
  pick_n3 || return 1
  local nb wx dx; nb=$(cast call $XBRIDGE "nativeBridge()(bool,(uint256,bytes32),(uint256,bytes32),(uint256,uint256,uint256,uint256,uint256))" -r "$X") || return 1
  dx=$(echo "$nb" | sed -n 2p | tr -d '(' | cut -d, -f1); wx=$(echo "$nb" | sed -n 3p | tr -d '(' | cut -d, -f1)
  row "native  Neo X -> N3" "$wx" "$(n3 $N3BRIDGE nativeWithdrawalNonce)" || return 1
  [ -n "${GATEWAY:-}" ] || row "native  N3 -> Neo X" "$(n3 $N3BRIDGE nativeDepositNonce)" "$dx" || return 1
  row "message Neo X -> N3" "$(xnonce $XMSG 'evmToNeoState()(uint256,bytes32)')" "$(n3 $N3MSG evmToNeoNonce)" || return 1
  [ -n "${GATEWAY:-}" ] && return 0
  row "message N3 -> Neo X" "$(n3 $N3MSG neoToEvmNonce)" "$(xnonce $XMSG 'neoToEvmState()(uint256,bytes32)')" || return 1
  local toks tok disp tb xt td tw
  toks=$(n3 $N3BRIDGE getRegisteredTokens) || { echo "  token list: RPC error"; return 1; }
  for tok in $toks; do
    disp=0x$(python3 -c "print(bytes.fromhex('$tok')[::-1].hex())")           # stored order -> display order
    tb=$(n3call invokefunction "[\"$N3BRIDGE\",\"getTokenBridge\",[{\"type\":\"Hash160\",\"value\":\"$disp\"}]]") || return 1
    tb=$(python3 -c '
import base64, json, sys
v = json.loads(sys.argv[1])["stack"][0]["value"]
neox = base64.b64decode(v[3]["value"][0]["value"])[::-1].hex()        # Neo X token, stored order on N3 (§5)
print(v[1]["value"][0]["value"], v[2]["value"][0]["value"], "0x" + neox)' "$tb") || return 1
    set -- $tb; td=$1; tw=$2; xt=$3
    local sym; sym=$(cast call "$xt" "symbol()(string)" -r "$X" 2>/dev/null | tr -d '"'); sym=${sym:-$xt}
    local xs; xs=$(cast call $XBRIDGE "tokenBridges(address)(bool,(uint256,bytes32),(uint256,bytes32),(address,uint256,uint256,uint256,uint256,uint256))" "$xt" -r "$X") || return 1
    row "token   $sym N3 -> Neo X" "$td" "$(echo "$xs" | sed -n 2p | tr -d '(' | cut -d, -f1)" || return 1
    row "token   $sym Neo X -> N3" "$(echo "$xs" | sed -n 3p | tr -d '(' | cut -d, -f1)" "$tw" || return 1
  done
}
SEEN=""   # "label|origin nonce" of the gaps in the first complete read
row() {  # row <label> <origin nonce> <destination nonce>
  [ -n "$2" ] && [ -n "$3" ] || { echo "  $1: RPC error"; return 1; }
  if [ "$ROUND" -gt 1 ]; then      # later rounds: only what was waiting in the first one
    local first; first="$(printf '%s' "$SEEN" | grep -F "$1|" | head -1 | cut -d'|' -f2)"
    [ -n "$first" ] || return 0
    if [ "$3" -ge "$first" ]; then printf "  %-28s arrived (%s, destination %s)\n" "$1" "$first" "$3"
    else printf "  %-28s WAITING   %s not arrived, destination %s\n" "$1" "$first" "$3"; GAP=1; fi
    return 0
  fi
  if [ "$2" = "$3" ]; then printf "  %-28s nothing waiting (%s = %s)\n" "$1" "$2" "$3"
  elif [ "$2" -lt "$3" ]; then printf "  %-28s nothing waiting (origin %s, destination %s: it moved between the two reads)\n" "$1" "$2" "$3"
  else printf "  %-28s WAITING   origin %s, destination %s (%s behind)\n" "$1" "$2" "$3" "$(( $2 - $3 ))"; GAP=1; NEWSEEN="$NEWSEEN$1|$2
"; fi
}

echo "bridge relay, $NET, $(date -u +%FT%TZ)   Neo X $X"
ROUND=1; T0=$SECONDS; WAIT=${WAIT:-0}
while :; do
  NEWSEEN=""
  if check; then RC=0; [ "$ROUND" = 1 ] && SEEN="$NEWSEEN"; ROUND=$((ROUND + 1)); else RC=1; echo "RPC error"; fi
  [ "$RC" = 0 ] && [ "$GAP" = 0 ] && break
  LEFT=$((WAIT - (SECONDS - T0))); [ "$LEFT" -gt 0 ] || break
  P=${POLL:-15}; [ "$P" -le "$LEFT" ] || P=$LEFT; echo "checking again in ${P}s"; sleep "$P"
done
[ "$RC" = 0 ] || exit 1
[ "$GAP" = 0 ] && { echo "nothing waiting (this does not prove the relay is running, see the header)"; exit 0; }
echo "still waiting: if it doesn't arrive within minutes the relay is stalled; don't send Neo X -> N3 items"; exit 2
