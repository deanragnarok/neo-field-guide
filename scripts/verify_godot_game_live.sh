#!/usr/bin/env bash
# Godot game template on the public test networks (after scripts/verify_godot_game.sh has passed locally).
#   t4      Neo X T4: deploy GameItems with the `t4-account` keystore (server/owner), the player is `t4-account-2`
#           through cast; Godot headless login, read, pay, grant, replays. Costs ≈ 0.065 T4 GAS (deploy ≈ 0.055);
#           T4_ITEMS=<address of a GameItems it deployed before> skips the deploy (≈ 0.01 GAS).
#   n3      N3 TestNet, no contract of our own (a deploy is ≥ 10 GAS): free dry-run deploy of GameItems, then the game
#           with the player = NeoGo's PUBLIC test account (Nhfg3…, SKILL.md rule), paying 0.001 GAS to the server
#           account `n3-account`, which rewards 1 DEMO (DemoToken 0xd0f396d0…8a6d on TestNet) through neo-go;
#           the unlock rule reads NNS (NEP-11): the player holds no name (locked), `n3-account` holds neodevkb.neo (unlocked).
#           Not POKIS: NeoGo nodes list POKIS tokens for Nhfg3… that don't exist on chain (G160). Costs ≈ 0.003 GAS + 0.001 paid.
#           N3_RPC: comma-separated TestNet nodes (default: three public ones). The game server, the game and this
#           script's own reads fail over between them (G181).
# Usage: WORK=<folder of a passed local run> scripts/verify_godot_game_live.sh t4|n3
# Wallets are only passed to neo-go (--wallet-config) and cast (--account/--password-file); never read here.
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:?set WORK to a passed local run folder}"; MODE="${1:?t4 or n3}"
GODOT="${GODOT:-$(command -v godot-mono || command -v godot || true)}"
export PATH="$PATH:$HOME/go/bin:$HOME/.foundry/bin" DOTNET_ROLL_FORWARD="${DOTNET_ROLL_FORWARD:-Major}"
SRV_PORT="${SRV_PORT:-18081}"
FAILED=0; PIDS=()
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
cleanup() { stop_pids ${PIDS[@]+"${PIDS[@]}"}; }
trap cleanup EXIT
[ -d "$WORK/t/game" ] || { echo "no built template in $WORK/t (run verify_godot_game.sh first)"; exit 1; }
lsof -iTCP:"$SRV_PORT" -sTCP:LISTEN >/dev/null 2>&1 && { echo "port $SRV_PORT in use"; exit 1; }

start_server() {
  ( cd "$WORK/t" && exec dotnet server/bin/Debug/net10.0/GameServer.dll "$1" ) >"$WORK/server-$MODE.log" 2>&1 & PIDS+=($!)
  for i in $(seq 1 60); do curl -s -m 1 "http://127.0.0.1:$SRV_PORT/health" | grep -q ok && break; sleep 1; done
  curl -s -m 1 "http://127.0.0.1:$SRV_PORT/health" | grep -q ok && pass "game server up :$SRV_PORT" || { fail "server"; tail "$WORK/server-$MODE.log"; exit 1; }
}
run_game() {
  perl -e 'alarm shift; exec @ARGV' 600 "$GODOT" --headless --path "$WORK/t/game" -- --test "$1" >"$WORK/game-$MODE.log" 2>&1
  local rc=$?
  grep -E '^(PASS|FAIL)|\[probe\]|\[game\] (Payment sent|Done)' "$WORK/game-$MODE.log" | sed 's/^/    /'
  [ $rc = 0 ] && pass "Godot headless $MODE: $(grep -E '^[0-9]+ passed' "$WORK/game-$MODE.log")" || { fail "Godot headless $MODE (exit $rc)"; tail -15 "$WORK/game-$MODE.log"; }
}

if [ "$MODE" = t4 ]; then
  E=https://neoxt4seed1.ngd.network; ACC="${NEOX_ACCOUNT:?set NEOX_ACCOUNT (server keystore)}"; PLAYER_ACC="${NEOX_ACCOUNT_2:?set NEOX_ACCOUNT_2 (player keystore)}"
  PW="$HOME/.foundry/password-files/$ACC"; PW2="$HOME/.foundry/password-files/$PLAYER_ACC"
  [ "$(cast chain-id --rpc-url "$E")" = 12227332 ] && pass "T4 chain id 12227332" || { fail "not T4"; exit 1; }
  SRV="$(cast wallet address --account "$ACC" --password-file "$PW")"
  B0="$(cast balance "$SRV" --rpc-url "$E")"; P0="$(cast balance "$(cast wallet address --account "$PLAYER_ACC" --password-file "$PW2")" --rpc-url "$E")"
  # T4_ITEMS=<address> reuses a GameItems this script deployed before (owner t4-account) instead of deploying another.
  if [ -n "${T4_ITEMS:-}" ]; then
    [ "$(cast call "$T4_ITEMS" 'owner()(address)' --rpc-url "$E")" = "$(cast wallet address --account "$ACC" --password-file "$PW")" ] \
      && echo "Deployed to: $T4_ITEMS (reused)" >"$WORK/deploy-t4.log" || { fail "$T4_ITEMS is not a GameItems owned by $ACC"; exit 1; }
  else
  ( cd "$WORK/t/contracts/neox" && forge create src/GameItems.sol:GameItems --rpc-url "$E" --account "$ACC" --password-file "$PW" --broadcast \
      --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000 ) >"$WORK/deploy-t4.log" 2>&1
  fi
  ITEMS="$(grep -Eo 'Deployed to: 0x[0-9a-fA-F]{40}' "$WORK/deploy-t4.log" | awk '{print $3}')"
  [ -n "$ITEMS" ] && pass "T4 GameItems $ITEMS ($(grep -Eo 'Transaction hash: 0x[0-9a-f]+|reused' "$WORK/deploy-t4.log"))" || { fail "T4 deploy"; tail "$WORK/deploy-t4.log"; exit 1; }
  cat > "$WORK/server-t4.json" <<EOF
{ "listen": "http://127.0.0.1:$SRV_PORT/",
  "neox": { "rpc": "$E", "chainId": 12227332, "domain": "game.example", "uri": "https://game.example", "items": "$ITEMS",
            "price": "1000000000000000", "kind": "sword", "serverAddress": "$SRV", "castAccount": "$ACC", "castPasswordFile": "$PW" } }
EOF
  start_server "$WORK/server-t4.json"
  printf '{"server":"http://127.0.0.1:%s/","chain":"neox","castAccount":"%s"}\n' "$SRV_PORT" "$PLAYER_ACC" > "$WORK/test-t4.json"
  GAME_TEST_CAST_PASSWORD_FILE="$PW2" run_game "$WORK/test-t4.json"
  B1="$(cast balance "$SRV" --rpc-url "$E")"; P1="$(cast balance "$(cast wallet address --account "$PLAYER_ACC" --password-file "$PW2")" --rpc-url "$E")"
  python3 -c "print(f'    spent: server {($B0-$B1)/1e18:.8f} T4 GAS (deploy, unless reused, + grant), player {($P0-$P1)/1e18:.8f} (0.001 price + fees)')"
  echo "    contract balance: $(cast balance "$ITEMS" --rpc-url "$E" -e) GAS (the player's payment)"
fi

if [ "$MODE" = n3 ]; then
  IFS=, read -ra RPCS <<< "${N3_RPC:-https://rpc.t5.n3.nspcc.ru:20331,https://n3seed1.ngd.network:20332,https://testnet1.neo.coz.io:443}"
  SRV="${N3_ACCOUNT:?set N3_ACCOUNT (server account; holds DEMO and an NNS name) and N3_WALLET_CONFIG}"; WC="${N3_WALLET_CONFIG:?set N3_WALLET_CONFIG}"
  PLAYER=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # NeoGo's public test account (key published): TestNet tests only
  DEMO=0xd0f396d094bd56733ac27591fed9ce48410e8a6d; NNS=0x50ac1c37690cc2cfc594472833cf57505d5f46de
  # n3rpc <method> <params json>: the first node that answers with JSON (a JSON-RPC error is an answer); exit 1 if none.
  n3rpc() {
    local u out
    for u in "${RPCS[@]}"; do
      out="$(curl -s -m 10 -H 'User-Agent: neo-dev-kb' -H 'content-type: application/json' "$u" \
        -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$1\",\"params\":$2}")" \
        && python3 -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if "result" in d or "error" in d else 1)' "$out" 2>/dev/null \
        && { printf '%s' "$out"; return 0; }
    done
    return 1
  }
  # Every configured node that answers must be TestNet; R = the first that answers (the dry run takes one node).
  R=""; MAGIC=""
  for u in "${RPCS[@]}"; do
    m="$(curl -s -m 10 -H 'User-Agent: neo-dev-kb' "$u" -d '{"jsonrpc":"2.0","id":1,"method":"getversion","params":[]}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"]["protocol"]["network"])' 2>/dev/null)"
    [ -z "$m" ] && { echo "    $u did not answer (skipped for now; the game fails over)"; continue; }
    [ "$m" = 894710606 ] || { fail "$u is not TestNet (magic $m)"; exit 1; }
    [ -z "$R" ] && R="$u"; MAGIC="$m"
  done
  [ -n "$R" ] || { fail "no N3 TestNet node answered (${RPCS[*]})"; exit 1; }
  RPC_JSON="$(python3 -c 'import json,sys;print(json.dumps(sys.argv[1:]))' "${RPCS[@]}")"
  [ "$MAGIC" = 894710606 ] && pass "N3 TestNet (magic $MAGIC)" || { fail "not TestNet: $MAGIC"; exit 1; }
  NEF="$WORK/t/contracts/n3/GameItems/bin/sc/GameItems.nef"; MAN="${NEF%.nef}.manifest.json"
  H="$(neo-go contract calc-hash -s "$SRV" --in "$NEF" -m "$MAN" 2>&1)"
  python3 -I "$REPO/scripts/probes/n3-testnet/dryrun_deploy.py" "$R" "$NEF" "$MAN" "$SRV" "$H" \
    --case 'price:getPrice:[]' --case 'grant unpaid:grant:[{"hex":"00112233445566778899aabbccddeeff"},"sword"]' \
    --case 'symbol:symbol:[]' >"$WORK/dryrun-n3.log" 2>&1
  sed 's/^/    /' "$WORK/dryrun-n3.log" | tail -6
  grep -q "price.*HALT" "$WORK/dryrun-n3.log" && grep -q "grant unpaid.*FAULT" "$WORK/dryrun-n3.log" \
    && pass "free dry-run deploy of GameItems on TestNet: getPrice HALT, unpaid grant FAULTs" || fail "dry-run deploy"
  bal() { n3rpc getnep17balances "[\"$1\"]" | python3 -c "import json,sys;b=json.load(sys.stdin)['result']['balance'];print(' '.join(x.get('symbol','?')+'='+x['amount'] for x in b))"; }
  echo "    before: player $(bal $PLAYER); server $(bal $SRV)"
  cat > "$WORK/server-n3.json" <<EOF
{ "listen": "http://127.0.0.1:$SRV_PORT/",
  "n3": { "rpc": $RPC_JSON, "network": $MAGIC, "domain": "game.example", "mode": "account", "price": "100000", "kind": "sword",
          "serverAccount": "$SRV", "walletConfig": "$WC", "rewardToken": "$DEMO", "rewardAmount": "100000000",
          "unlockCollection": "$NNS" } }
EOF
  start_server "$WORK/server-n3.json"
  printf '{"server":"http://127.0.0.1:%s/","chain":"n3","player":"%s","otherPlayer":"%s","otherExpectUnlocked":true,"expectLockedFirst":true,"expectUnlockedAfter":false}\n' \
    "$SRV_PORT" "$PLAYER" "$SRV" > "$WORK/test-n3.json"
  MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@v0.125.0"; cp "$MOD/.docker/wallets/wallet1_solo.json" "$WORK/pub-wallet.json"; chmod u+w "$WORK/pub-wallet.json"
  GAME_TEST_N3_WALLET="$WORK/pub-wallet.json" GAME_TEST_N3_PASSWORD=one run_game "$WORK/test-n3.json"
  echo "    after:  player $(bal $PLAYER); server $(bal $SRV)"
fi
[ $FAILED = 0 ] && echo "ALL PASSED ($MODE, logs in $WORK)" || echo "FAILED ($MODE, logs in $WORK)"
exit $FAILED
