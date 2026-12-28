#!/usr/bin/env bash
# Godot game template (templates/godot-neo-game) end to end on local chains:
#   1. build: N3 contract (nccs), Neo X contract + forge tests, game server self-test (NEP-20 NeoLine vector, SIWE),
#      Godot C# project
#   2. NeoGo privnet + Anvil on their own ports, deploy both GameItems contracts
#   3. game server + Godot headless test per chain: login by signed message, read items (locked), pay, server grants,
#      replays refused, read items (unlocked)
#   4. scripts/review.py on the template
# Needs: Godot 4.7 .NET (GODOT=/path/to/Godot_mono.app/Contents/MacOS/Godot), .NET 11 SDK (G24), neo-go (module source in
# GOMODCACHE for its privnet config + public test wallets), Foundry, python3.
# Ports (override with env): N3 RPC 30433, P2P 20433, Anvil 18545, server 18080. Logs + work files in $WORK.
# Nothing here touches a public network or a real key: NeoGo's public test wallets and Anvil's published dev keys.
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
T="$REPO/templates/godot-neo-game"
WORK="${WORK:-$(mktemp -d "${TMPDIR:-/tmp}/godot-game.XXXX")}"
WORK="$(cd "$WORK" && pwd -P)"   # real path: on macOS (.NET SDK 11.0.100) the server build loses its packages under /var → /private/var
N3_PORT="${N3_PORT:-30433}"; P2P_PORT="${P2P_PORT:-20433}"; EVM_PORT="${EVM_PORT:-18545}"; SRV_PORT="${SRV_PORT:-18080}"
R="http://127.0.0.1:$N3_PORT"; E="http://127.0.0.1:$EVM_PORT"
GODOT="${GODOT:-$(command -v godot-mono || command -v godot || true)}"
export PATH="$PATH:$HOME/go/bin:$HOME/.foundry/bin" DOTNET_ROLL_FORWARD="${DOTNET_ROLL_FORWARD:-Major}"
OWN=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # committee multisig in wallet1_solo.json (holds GAS)
SRV=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # server / contract owner (wallet1_solo.json, password "one")
PLAYER=NMUedC8TSV2rE17wGguSvPk9XcmHSaT275 # player (wallet2.json, password "two")
OTHER=NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo  # never buys
# Anvil's published dev accounts 0 (server, unlocked) and 1 (player). Local chain only.
EVM_SRV=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
EVM_PLAYER_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
FAILED=0; PIDS=()
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$1\",\"params\":$2}"; }
cleanup() { stop_pids ${PIDS[@]+"${PIDS[@]}"}; }
trap cleanup EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
busy() { lsof -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
echo "work: $WORK"

echo "== 0. Tools"
[ -x "$GODOT" ] || { echo "  ❌ Godot .NET not found: set GODOT=/path/to/Godot (mono build)"; exit 1; }
echo "    $("$GODOT" --version 2>/dev/null | tail -1), dotnet $(dotnet --version), $(neo-go --version 2>/dev/null | head -1 || neo-go -v | head -1), $(forge --version | head -1)"
for p in $N3_PORT $P2P_PORT $EVM_PORT $SRV_PORT; do busy "$p" && { echo "  ❌ port $p in use (set N3_PORT/P2P_PORT/EVM_PORT/SRV_PORT)"; exit 1; }; done
MOD="$(go env GOMODCACHE 2>/dev/null || echo "$HOME/go/pkg/mod")/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
cp "$MOD"/.docker/wallets/wallet{1_solo,1,2,3}.json "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"

echo "== 1. Build"
cp -R "$T" "$WORK/t" && rm -rf "$WORK/t"/{game,server,shared}/{bin,obj} "$WORK/t/game/.godot"
( cd "$WORK/t/contracts/n3" && dotnet build GameItems ) >"$WORK/b-n3.log" 2>&1 && [ -f "$WORK/t/contracts/n3/GameItems/bin/sc/GameItems.nef" ] \
  && pass "N3 GameItems compiled (nccs $(grep -o '"version": "[^"]*"' "$T/contracts/n3/.config/dotnet-tools.json" | cut -d'"' -f4))" || { fail "N3 contract build"; tail -20 "$WORK/b-n3.log"; exit 1; }
( cd "$WORK/t/contracts/neox" && git init -q && forge install -q foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.7.0 && forge test ) >"$WORK/b-neox.log" 2>&1 \
  && pass "Neo X GameItems: $(grep -Eo '[0-9]+ tests passed' "$WORK/b-neox.log" | tail -1)" || { fail "forge test"; tail -20 "$WORK/b-neox.log"; exit 1; }
( cd "$WORK/t" && dotnet run --project server -- --selftest ) >"$WORK/b-srv.log" 2>&1 \
  && pass "server self-test: $(tail -1 "$WORK/b-srv.log")" || { fail "server self-test"; cat "$WORK/b-srv.log"; exit 1; }
# --import can abort at exit ("Parameter \"singleton\" is null", seen once in 4 runs, 4.7.2): its exit code is ignored;
# the headless test below fails if the project really didn't import.
( cd "$WORK/t/game" && dotnet build && { "$GODOT" --headless --path . --import || echo "import exit $? (ignored)"; } ) >"$WORK/b-game.log" 2>&1 \
  && pass "Godot project built + imported" || { fail "Godot build"; grep -E "error" "$WORK/b-game.log" | head; exit 1; }

echo "== 2. Local chains"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e "s#- \":30333\"#- \"127.0.0.1:$N3_PORT\"#" -e "s#- \":20333\" #- \"127.0.0.1:$P2P_PORT\" #" -e "s#- \":20001\"#- \"127.0.0.1:0\"#" \
    -e 's#EnableCORSWorkaround: false#EnableCORSWorkaround: true#' \
    "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/node.yml"
grep -q "127.0.0.1:$N3_PORT" "$WORK/node.yml" || { fail "privnet config: RPC port not set"; exit 1; }
neo-go node --config-file "$WORK/node.yml" >"$WORK/node.log" 2>&1 & PIDS+=($!)
anvil --port "$EVM_PORT" --silent >"$WORK/anvil.log" 2>&1 & ANVIL=$!; PIDS+=($ANVIL)
for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && cast chain-id --rpc-url "$E" >/dev/null 2>&1 && break; sleep 1; done
kill -0 "$ANVIL" 2>/dev/null && rpc getblockcount '[]' | grep -q result && pass "NeoGo privnet :$N3_PORT + Anvil :$EVM_PORT up" || { fail "chains did not start"; tail "$WORK/node.log" "$WORK/anvil.log"; exit 1; }
MAGIC="$(rpc getversion '[]' | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"]["protocol"]["network"])')"
NX() { neo-go "$@" >"$WORK/last.log" 2>&1; [ "$(vmstate "$WORK/last.log")" = HALT ]; }
NX wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$OWN" --to "$SRV" --token GAS --amount 100 --force --await \
  && NX wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$OWN" --to "$PLAYER" --token GAS --amount 10 --force --await \
  && NX wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$OWN" --to "$OTHER" --token GAS --amount 10 --force --await \
  && pass "funded server 100 GAS, players 10 GAS each" || { fail "funding"; tail "$WORK/last.log"; exit 1; }
neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$SRV" -i "$WORK/t/contracts/n3/GameItems/bin/sc/GameItems.nef" \
  -m "$WORK/t/contracts/n3/GameItems/bin/sc/GameItems.manifest.json" --force --await >"$WORK/deploy-n3.log" 2>&1
N3_ITEMS="0x$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy-n3.log" | awk '{print $2}')"
[ "$(vmstate "$WORK/deploy-n3.log")" = HALT ] && [ ${#N3_ITEMS} = 42 ] && pass "N3 GameItems deployed $N3_ITEMS (owner = server)" || { fail "N3 deploy"; tail "$WORK/deploy-n3.log"; exit 1; }
PRICE_N3="$(rpc invokefunction "[\"$N3_ITEMS\",\"getPrice\"]" | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"]["stack"][0]["value"])')"
( cd "$WORK/t/contracts/neox" && forge create src/GameItems.sol:GameItems --rpc-url "$E" --unlocked --from "$EVM_SRV" --broadcast \
    --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000 ) >"$WORK/deploy-neox.log" 2>&1
NX_ITEMS="$(grep -Eo 'Deployed to: 0x[0-9a-fA-F]{40}' "$WORK/deploy-neox.log" | awk '{print $3}')"
[ -n "$NX_ITEMS" ] && pass "Neo X GameItems deployed $NX_ITEMS (price 0.001 GAS)" || { fail "Neo X deploy"; tail "$WORK/deploy-neox.log"; exit 1; }

echo "== 3. Game server + Godot headless test"
# The N3 "rpc" list starts with a node that refuses connections: the server, the desktop game and the web page must
# fail over to the next one on every read (G181).
DEAD="http://127.0.0.1:${DEAD_PORT:-9}"
busy "${DEAD_PORT:-9}" && { fail "port ${DEAD_PORT:-9} is in use: set DEAD_PORT to a closed port"; exit 1; }
cat > "$WORK/server.json" <<EOF
{ "listen": "http://127.0.0.1:$SRV_PORT/",
  "n3":   { "rpc": ["$DEAD", "$R"], "network": $MAGIC, "domain": "game.example", "mode": "contract", "items": "$N3_ITEMS", "price": "$PRICE_N3",
            "kind": "sword", "unlockKind": "sword", "serverAccount": "$SRV", "walletConfig": "$WORK/wc.yml" },
  "neox": { "rpc": ["$E"], "chainId": 31337, "domain": "game.example", "uri": "https://game.example", "items": "$NX_ITEMS",
            "price": "1000000000000000", "kind": "sword", "serverAddress": "$EVM_SRV" } }
EOF
( cd "$WORK/t" && exec dotnet server/bin/Debug/net10.0/GameServer.dll "$WORK/server.json" ) >"$WORK/server.log" 2>&1 & PIDS+=($!)
for i in $(seq 1 60); do curl -s -m 1 "http://127.0.0.1:$SRV_PORT/health" | grep -q ok && break; sleep 1; done
curl -s -m 1 "http://127.0.0.1:$SRV_PORT/health" | grep -q ok && pass "game server up :$SRV_PORT" || { fail "server"; tail "$WORK/server.log"; exit 1; }
printf '{"server":"http://127.0.0.1:%s/","chain":"n3","player":"%s","otherPlayer":"%s"}\n' "$SRV_PORT" "$PLAYER" "$OTHER" > "$WORK/test-n3.json"
printf '{"server":"http://127.0.0.1:%s/","chain":"neox"}\n' "$SRV_PORT" > "$WORK/test-neox.json"
for C in n3 neox; do
  GAME_TEST_N3_WALLET="$WORK/wallet2.json" GAME_TEST_N3_PASSWORD=two GAME_TEST_EVM_KEY="$EVM_PLAYER_KEY" \
    perl -e 'alarm shift; exec @ARGV' 300 "$GODOT" --headless --path "$WORK/t/game" -- --test "$WORK/test-$C.json" >"$WORK/game-$C.log" 2>&1
  RC=$?
  grep -E '^(PASS|FAIL)|\[probe\]' "$WORK/game-$C.log" | sed 's/^/    /'
  [ $RC = 0 ] && pass "Godot headless $C: $(grep -E '^[0-9]+ passed' "$WORK/game-$C.log")" || { fail "Godot headless $C (exit $RC)"; tail -15 "$WORK/game-$C.log"; }
done

echo "== 4. Web build (GDScript + neo_bridge.js) in headless Chromium with stand-in wallets"
GODOT_STD="${GODOT_STD:-$(command -v godot || true)}"
if [ -x "$GODOT_STD" ]; then
  WEBP="$WORK/t/web"; rm -rf "$WEBP/build" "$WEBP/.godot"; mkdir -p "$WEBP/build"
  ( cd "$WEBP" && { "$GODOT_STD" --headless --path . --import || echo "import exit $? (ignored; see step 1)"; } && perl -e 'alarm shift; exec @ARGV' 300 "$GODOT_STD" --headless --path . --export-release Web build/index.html ) >"$WORK/web-export.log" 2>&1
  cp "$WEBP/neo_bridge.js" "$WEBP/build/"
  # An export succeeds even when main.gd doesn't parse: run it once on the desktop to catch script errors.
  perl -e 'alarm shift; exec @ARGV' 60 "$GODOT_STD" --headless --path "$WEBP" --quit-after 30 >"$WORK/web-parse.log" 2>&1
  grep -q "SCRIPT ERROR" "$WORK/web-parse.log" && { fail "main.gd has script errors"; grep -A1 "SCRIPT ERROR" "$WORK/web-parse.log" | head -6; } || pass "main.gd parses"
  [ -f "$WEBP/build/index.wasm" ] && pass "web export ($(du -sh "$WEBP/build" | awk '{print $1}'))" || { fail "web export (needs the Web export templates for this Godot version)"; tail -5 "$WORK/web-export.log"; }
  ( cd "$WEBP/test" && { [ -d node_modules ] || npm install --silent; } ) >"$WORK/web-npm.log" 2>&1
  [ -d "$T/web/test/node_modules" ] && [ ! -d "$WEBP/test/node_modules/playwright" ] && cp -R "$T/web/test/node_modules" "$WEBP/test/"
  ( cd "$WEBP/test" && N3_WALLET_PASSWORD=three node e2e.mjs "http://127.0.0.1:$SRV_PORT/" n3 "$R" "$WORK/wallet3.json" "$OTHER" ) >"$WORK/web-n3.log" 2>&1 \
    && pass "web n3: $(tail -1 "$WORK/web-n3.log")" || fail "web n3"
  grep -E '^    (E2E|PASS|FAIL)' "$WORK/web-n3.log"
  ( cd "$WEBP/test" && node e2e.mjs "http://127.0.0.1:$SRV_PORT/" neox "$E" ) >"$WORK/web-neox.log" 2>&1 \
    && pass "web neox: $(tail -1 "$WORK/web-neox.log")" || fail "web neox"
  grep -E '^    (E2E|PASS|FAIL)' "$WORK/web-neox.log"
  # A payment the wallet reports but no node ever sees: "outcome unknown", and no second payment (G181).
  ( cd "$WEBP/test" && E2E_MODE=unknown N3_WALLET_PASSWORD=three node e2e.mjs "http://127.0.0.1:$SRV_PORT/" n3 "$R" "$WORK/wallet3.json" "$OTHER" ) >"$WORK/web-n3-unknown.log" 2>&1 \
    && pass "web n3, payment never seen: $(tail -1 "$WORK/web-n3-unknown.log")" || fail "web n3, payment never seen"
  grep -E '^    (E2E|PASS|FAIL)' "$WORK/web-n3-unknown.log"
  ( cd "$WEBP/test" && E2E_MODE=unknown node e2e.mjs "http://127.0.0.1:$SRV_PORT/" neox "$E" ) >"$WORK/web-neox-unknown.log" 2>&1 \
    && pass "web neox, payment never seen: $(tail -1 "$WORK/web-neox-unknown.log")" || fail "web neox, payment never seen"
  grep -E '^    (E2E|PASS|FAIL)' "$WORK/web-neox-unknown.log"
else
  echo "  ⏭  no standard (non-.NET) Godot: set GODOT_STD to run the web build test"
fi

echo "== 5. Review"
python3 "$REPO/scripts/review.py" "$T" >"$WORK/review.log" 2>&1 && pass "scripts/review.py: no high/medium finding" || { fail "review.py"; cat "$WORK/review.log"; }
grep -E '^(LOW|INFO|low|info)' "$WORK/review.log" | head -5 | sed 's/^/    /'

[ $FAILED = 0 ] && echo "ALL PASSED (logs in $WORK)" || echo "FAILED (logs in $WORK)"
exit $FAILED
