#!/usr/bin/env bash
# Oracle price feed PAGE (templates/n3-csharp-oracle-pricefeed/web) end to end on a NeoGo privnet with its
# oracle service on:
#   0 tools → 1 build PriceFeed with Url = https://127.0.0.1:$PRICE_PORT/price (a copy; the template keeps the
#   Binance URL) → 2 page helper tests → 3 NeoGo privnet: Oracle enabled + AllowPrivateHost, node key designated
#   as Oracle (committee), deploy → 4 headless Chromium + mock NEP-21 wallet (neon-dappkit, NeoGo's public test
#   wallet): no-wallet reads, non-owner, owner, network guard, cancel, real requests answered by the oracle node
#   (price, junk → 256, 404 → NotFound, hang → error code, JSON number), tx shape on chain, fee preview before the
#   wallet opens = the sent tx's fees and a FAULTing test run refused (G182), RPC failover mid-session and
#   "Outcome unknown" when no node shows the app log (G181), through two RPC proxies served by the test.
# Local chain only; no keys created or printed. Screenshots and logs go to the work folder (or $OUT_DIR).
# Needs: .NET SDK (DOTNET_ROLL_FORWARD=Major on 11, G24), neo-go CLI + module source, Node ≥ 20 + npm, free
# ports $NEOGO_RPC_PORT (default 30333; P2P = port − 10000), $PROM_PORT (20901, metrics) and $PRICE_PORT (default 18766).
# Usage: bash scripts/verify_oracle_page.sh
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$REPO/templates/n3-csharp-oracle-pricefeed"
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/oracle-page.XXXXXX")}"; mkdir -p "$WORK"
export PATH="$PATH:$HOME/go/bin" DOTNET_CLI_TELEMETRY_OPTOUT=1
dotnet --list-runtimes 2>/dev/null | grep -q "Microsoft.NETCore.App 10\." || export DOTNET_ROLL_FORWARD=Major
PORT="${NEOGO_RPC_PORT:-30333}"; P2P=$((PORT - 10000)); PRICE_PORT="${PRICE_PORT:-18766}"
R=http://127.0.0.1:$PORT
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json (deployer/owner)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet
NODEKEY=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2   # public key of $OWN = the node's oracle key
ROLES=49cf4e5378ffcd4dec034fd98a174c5491e395e2
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
stop_node() { [ -n "$NODE_PID" ] && kill "$NODE_PID" 2>/dev/null; wait "$NODE_PID" 2>/dev/null; NODE_PID=""; }
trap stop_node EXIT
cd "$WORK" || exit 1

echo "== 0. Tools"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port $PORT in use (set NEOGO_RPC_PORT)"; exit 1; fi
if curl -sk -m 1 "https://127.0.0.1:$PRICE_PORT" >/dev/null 2>&1; then echo "  ❌ port $PRICE_PORT in use (set PRICE_PORT)"; exit 1; fi
pass "dotnet $(dotnet --version) | node $(node --version) | neo-go $(basename "$MOD" | sed 's/.*@//') | work $WORK"

echo "== 1. Build PriceFeed with a local price URL"
rm -rf "$WORK/tpl"; cp -R "$TPL" "$WORK/tpl"; rm -rf "$WORK/tpl/test/node_modules" "$WORK/tpl/bin" "$WORK/tpl/obj"
# NeoGo's oracle fetches only https:// and neofs: (http:// → ProtocolNotSupported 0x10), so the test serves
# HTTPS with a throwaway self-signed cert that the node trusts through SSL_CERT_FILE. On macOS Go 1.27 honours it
# only with GODEBUG x509sslcertoverrideplatform=1: neo-go's go.mod says an older go, so the old default (ignore it) applies.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$WORK/key.pem" -out "$WORK/cert.pem" -days 2 \
  -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1" -addext "basicConstraints=critical,CA:TRUE" 2>/dev/null || { fail "openssl cert"; exit 1; }
sed -i '' -e "s#public const string Url = \".*\";#public const string Url = \"https://127.0.0.1:$PRICE_PORT/price\";#" "$WORK/tpl/PriceFeed.cs"
grep -q "127.0.0.1:$PRICE_PORT/price" "$WORK/tpl/PriceFeed.cs" || { fail "URL substitution"; exit 1; }
( cd "$WORK/tpl" && dotnet build -m:1 ) >"$WORK/build.log" 2>&1
NEF="$WORK/tpl/bin/sc/PriceFeed.nef"; MAN="$WORK/tpl/bin/sc/PriceFeed.manifest.json"
[ -f "$NEF" ] && pass "dotnet build → PriceFeed.nef ($(wc -c <"$NEF" | tr -d ' ') bytes), Url https://127.0.0.1:$PRICE_PORT/price" || { fail "build"; grep -E "error" "$WORK/build.log" | head -5; exit 1; }

echo "== 2. Page helpers"
( cd "$WORK/tpl/test" && node --test pricefeed.test.mjs ) >"$WORK/unit.log" 2>&1
grep -q '^ℹ fail 0' "$WORK/unit.log" && pass "helpers: $(grep -E '^ℹ pass' "$WORK/unit.log")" || { fail "helpers"; grep -A8 '✖' "$WORK/unit.log" | head -20; }

echo "== 3. NeoGo privnet with the oracle on"
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e "s#- \":30333\"#- \"127.0.0.1:$PORT\"#" -e "s#127.0.0.1:30333#127.0.0.1:$PORT#" -e "s#- \":20333\" #- \"127.0.0.1:$P2P\" #" -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20901}\"#" \
    -e "s#EnableCORSWorkaround: false#EnableCORSWorkaround: true#" \
    "$MOD/config/protocol.privnet.docker.single.yml" \
| awk '/^  Oracle:/{o=1} o&&/Enabled: false/{sub("false","true"); print; print "    AllowPrivateHost: true"; o=0; next} {print}' > "$WORK/cfg.yml"
grep -A3 '^  Oracle:' "$WORK/cfg.yml" | sed 's/^/    /'
SSL_CERT_FILE="$WORK/cert.pem" GODEBUG=x509sslcertoverrideplatform=1 neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 &
NODE_PID=$!
for _ in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "node up on :$PORT" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
neo-go wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$COM" --to "$OWN" --token GAS --amount 1000 --force --await >"$WORK/fund.log" 2>&1
[ "$(vmstate "$WORK/fund.log")" = HALT ] && pass "fund owner 1000 GAS" || { fail "fund"; tail -5 "$WORK/fund.log"; exit 1; }
neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$COM" --force --await $ROLES designateAsRole 8 '[' "key:$NODEKEY" ']' -- "$COM:CalledByEntry" >"$WORK/role.log" 2>&1
[ "$(vmstate "$WORK/role.log")" = HALT ] && pass "designateAsRole(Oracle, [node key]) by the committee" || { fail "designate"; tail -5 "$WORK/role.log"; exit 1; }
neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$NEF" -m "$MAN" --force --await >"$WORK/deploy.log" 2>&1
H="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy.log" | awk '{print $2}')"
[ "$(vmstate "$WORK/deploy.log")" = HALT ] && [ -n "$H" ] && pass "deploy PriceFeed → 0x$H" || { fail "deploy"; tail -8 "$WORK/deploy.log"; exit 1; }

echo "== 4. Page in headless Chromium with a mock NEP-21 wallet; the oracle node fetches from the test"
( cd "$WORK/tpl/test" && npm install --no-audit --no-fund --silent && npx playwright install chromium-headless-shell ) >"$WORK/npm.log" 2>&1 \
  && pass "npm deps (playwright $(cd "$WORK/tpl/test" && node -p "require('playwright/package.json').version"), neon-dappkit $(cd "$WORK/tpl/test" && node -p "require('@cityofzion/neon-dappkit/package.json').version"))" \
  || { fail "npm install"; tail -10 "$WORK/npm.log"; exit 1; }
( cd "$WORK/tpl/test" && E2E_OUT="$WORK" PRICE_PORT=$PRICE_PORT PRICE_TLS_DIR="$WORK" NEO_WALLET_PASSWORD=one node e2e.mjs "$R" "$WORK/wallet1_solo.json" "$OWN" "0x$H" "$COM" ) >"$WORK/e2e.log" 2>&1
grep -v '^== e2e' "$WORK/e2e.log"
grep -q 'E2E: ALL PASSED' "$WORK/e2e.log" || FAILED=1
echo "    oracle node log: $(grep -ci 'oracle' "$WORK/node.log") lines mention the oracle ($WORK/node.log)"

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK"
exit "$FAILED"
