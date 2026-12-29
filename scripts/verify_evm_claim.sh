#!/usr/bin/env bash
# templates/n3-evm-claim end to end: contract build + unit tests → page and relayer tests → NeoGo privnet with the contract
# deployed (paying out GAS) → headless Chromium with stand-in wallets and the real relayer (neo-go).
# Local chain only, published test keys only. Work on a copy; screenshots and logs in the work folder (or $OUT_DIR).
# Needs: .NET 11 SDK (G24), neo-go CLI + module source, Node ≥ 20 + npm, free ports $NEOGO_RPC_PORT (default 30353;
# P2P = port − 10000) $PROM_PORT (20931, metrics)
# and $PAGE_PORT (8788). Usage: bash scripts/verify_evm_claim.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/evm-claim.XXXXXX")}"; mkdir -p "$WORK"
export PATH="$PATH:$HOME/go/bin" DOTNET_CLI_TELEMETRY_OPTOUT=1
PORT="${NEOGO_RPC_PORT:-30353}"; P2P=$((PORT - 10000)); R=http://127.0.0.1:$PORT; export PAGE_PORT="${PAGE_PORT:-8788}"
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # NeoGo's public test account: owner, relayer and N3 wallet
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP
GAS=d2a4cff31913016155e38e474a2c06d08be276cf
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
halt() { grep -Eq 'VMState:[[:space:]]+HALT' "$1"; }
RELAY_PID=""
stop_node() { stop_pids "$RELAY_PID" "$NODE_PID"; NODE_PID=""; }
trap stop_node EXIT
cd "$WORK" || exit 1

echo "== 0. Tools"
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { fail "neo-go module source not in GOMODCACHE"; exit 1; }
curl -s -m 1 "$R" >/dev/null 2>&1 && { fail "port $PORT in use (set NEOGO_RPC_PORT)"; exit 1; }
pass "dotnet $(dotnet --version) | node $(node --version) | $(neo-go --version | grep -i '^version') | work $WORK"

echo "== 1. Contract: build and unit tests"
rm -rf "$WORK/tpl"; mkdir "$WORK/tpl"
( cd "$REPO/templates/n3-evm-claim" && tar --exclude node_modules --exclude bin --exclude obj --exclude vendor -cf - . ) | tar -xf - -C "$WORK/tpl"
# n3-dapp-nep17 beside it: one test compares the shared helper file
mkdir -p "$WORK/n3-dapp-nep17/web" && cp "$REPO/templates/n3-dapp-nep17/web/nep17.js" "$WORK/n3-dapp-nep17/web/" 2>/dev/null
( cd "$WORK/tpl/contract" && dotnet build -m:1 AllowClaim.sln && dotnet test --no-build AllowClaim.sln ) >"$WORK/build.log" 2>&1
grep -q 'Passed!  - Failed:     0' "$WORK/build.log" && pass "$(grep -Eo 'Passed: +[0-9]+' "$WORK/build.log" | tr -s ' ') unit tests" || { fail "build or unit tests"; grep -E "error|Failed " "$WORK/build.log" | head; exit 1; }
NEF="$WORK/tpl/contract/AllowClaim/bin/sc/AllowClaim.nef"; MAN="${NEF%.nef}.manifest.json"

echo "== 2. Page and relayer tests"
( cd "$WORK/tpl/test" && npm ci --no-audit --no-fund --silent && npm run -s vendor && npx playwright install chromium-headless-shell ) >"$WORK/npm.log" 2>&1 || { fail "npm"; tail -5 "$WORK/npm.log"; exit 1; }
( cd "$WORK/tpl/test" && node --test claim.test.mjs ) >"$WORK/unit.log" 2>&1 && pass "$(grep -E '^ℹ pass' "$WORK/unit.log")" || { fail "tests"; grep -A8 '✖' "$WORK/unit.log" | head -30; }

echo "== 3. NeoGo privnet"
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e "s#- \":30333\"#- \"127.0.0.1:$PORT\"#" -e "s#- \":20333\"#- \"127.0.0.1:$P2P\"#" -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20931}\"#" \
    -e "s#EnableCORSWorkaround: false#EnableCORSWorkaround: true#" "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg.yml"
neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 & NODE_PID=$!
for _ in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "node up on :$PORT" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
W=(--wallet-config "$WORK/wc.yml" --force --await)
neo-go wallet nep17 transfer -r "$R" "${W[@]}" --from "$COM" --to "$OWN" --token GAS --amount 1000 >"$WORK/fund.log" 2>&1
halt "$WORK/fund.log" || { fail "fund"; tail -5 "$WORK/fund.log"; exit 1; }
neo-go contract deploy -r "$R" "${W[@]}" -a "$OWN" -i "$NEF" -m "$MAN" '[' "$OWN" "hash160:$GAS" "string:127.0.0.1:$PAGE_PORT" ']' >"$WORK/deploy.log" 2>&1
H="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy.log" | awk '{print $2}')"
halt "$WORK/deploy.log" && [ -n "$H" ] && pass "deployed AllowClaim 0x$H (pays out GAS)" || { fail "deploy"; tail -8 "$WORK/deploy.log"; exit 1; }
# Fees as on MainNet and TestNet (ExecFeeFactor in pico units, G65); the genesis values are about 30 times higher
for c in "setExecFeeFactor 10000" "setFeePerByte 20" "setStoragePrice 1000"; do
  neo-go contract invokefunction -r "$R" "${W[@]}" -a "$COM" cc5e4edd9f5f8dba8bb65734541df7a1c081c67b $c -- "$COM:CalledByEntry" >"$WORK/policy.log" 2>&1
  halt "$WORK/policy.log" || { fail "policy $c"; tail -5 "$WORK/policy.log"; exit 1; }
done; pass "live policy fees"
# The list: the first five Anvil dev accounts, 10 GAS each
neo-go contract invokefunction -r "$R" "${W[@]}" -a "$OWN" "$H" allow '[' bytes:f39fd6e51aad88f6f4ce6ab8827279cfffb92266 bytes:70997970c51812dc3a010c7d01b50e0d17dc79c8 \
  bytes:3c44cdddb6a900fa2b585dd299e03d12fa4293bc bytes:90f79bf6eb2c4f870365e785982e1f101e93b906 bytes:15d34aaf54267db7d7c367839aaf71a00a2c6a65 ']' int:1000000000 -- "$OWN:CalledByEntry" >"$WORK/allow.log" 2>&1
halt "$WORK/allow.log" && pass "allow: 5 addresses" || { fail "allow"; tail -5 "$WORK/allow.log"; exit 1; }
ADDR="$(python3 "$REPO/scripts/n3_contract.py" address "$R" "0x$H" | grep -Eo 'N[1-9A-HJ-NP-Za-km-z]{33}' | head -1)"   # never converted by hand (G71)
neo-go wallet nep17 transfer -r "$R" "${W[@]}" --from "$OWN" --to "$ADDR" --token GAS --amount 100 >"$WORK/topup.log" 2>&1
halt "$WORK/topup.log" && pass "100 GAS in the contract ($ADDR)" || { fail "top up"; tail -5 "$WORK/topup.log"; exit 1; }

echo "== 4. Page + relayer in headless Chromium"
( cd "$WORK/tpl/test" && E2E_OUT="$WORK" NEO_WALLET_PASSWORD=one node e2e.mjs "$R" "$WORK/wallet1_solo.json" "$WORK/wc.yml" "$OWN" "0x$H" ) 2>&1 | tee "$WORK/e2e.log"
grep -q 'E2E: ALL PASSED' "$WORK/e2e.log" || FAILED=1

echo "== 4b. The relayer started as the recipe says"
RPC="$R/?key=private" CONTRACT="0x$H" RELAYER_ADDRESS="$OWN" RELAYER_WALLET_CONFIG="$WORK/wc.yml" PORT="$PAGE_PORT" node "$WORK/tpl/relayer/relayer.mjs" >"$WORK/relayer.log" 2>&1 & RELAY_PID=$!
for _ in $(seq 1 20); do curl -s -m 1 "http://127.0.0.1:$PAGE_PORT/config.json" >"$WORK/served.json" && break; sleep 0.5; done
grep -q "0x$H" "$WORK/served.json" && ! grep -q private "$WORK/served.json" && pass "serves its settings without its own RPC address" || { fail "relayer start or settings"; cat "$WORK/relayer.log" "$WORK/served.json"; }
CODE="$(curl -s -m 5 -o "$WORK/bad.json" -w '%{http_code}' -H 'content-type: application/json' -d '{"evm":"0x12"}' "http://127.0.0.1:$PAGE_PORT/claim")"
[ "$CODE" = 400 ] && pass "malformed claim: 400" || fail "malformed claim: $CODE"
stop_pids "$RELAY_PID"; RELAY_PID=""

echo "== 5. A recipient contract that behaves only in a test run (G214): why the relayer doesn't pay out to contracts"
cp -R "$REPO/scripts/probes/test-run-detect" "$WORK/probe" && ( cd "$WORK/probe" && dotnet build TwoFaced ) >"$WORK/probe.log" 2>&1
neo-go contract deploy -r "$R" "${W[@]}" -a "$OWN" -i "$WORK/probe/TwoFaced/bin/sc/TwoFaced.nef" -m "$WORK/probe/TwoFaced/bin/sc/TwoFaced.manifest.json" >"$WORK/deploy2.log" 2>&1
T="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy2.log" | awk '{print $2}')"
halt "$WORK/deploy2.log" && [ -n "$T" ] || { fail "deploy TwoFaced"; tail -5 "$WORK/deploy2.log"; exit 1; }
( cd "$WORK/tpl/test" && node two-faced.mjs "$R" "$WORK/wc.yml" "$OWN" "0x$H" "0x$T" ) || FAILED=1

echo; [ "$FAILED" = 0 ] && echo "RESULT: ALL STEPS PASSED" || echo "RESULT: SOME STEPS FAILED"
echo "Work folder: $WORK"
exit "$FAILED"
