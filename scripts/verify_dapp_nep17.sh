#!/usr/bin/env bash
# Full dApp template (templates/n3-dapp-nep17, or a project folder built from it: verify_dapp_nep17.sh [folder]), end to end without a browser extension:
#   0 tools → 1 contract build + unit tests (Neo.SmartContract.Testing, Nep17Tests<T>) → 2 page helper tests
#   (node --test) → 3 NeoGo privnet, deploy DemoToken with the neo-go CLI, mint 1000 DEMO to the deployer →
#   4 headless Chromium (Playwright) drives web/ through a mock NEP-21 wallet that signs with neon-dappkit:
#   connect, token info, network guard, input checks, cancel, a real 1.5 DEMO transfer with abortOnFail,
#   an over-balance transfer, history from getnep17transfers, a send whose wallet answer is lost (second press, record
#   deleted, record forged, no history node: the chain is asked and no second payment is offered; G181, G177), a send that never
#   lands (blocked until its own last valid block has passed, then sent again; G216) → 4b the WalletConnect path over the real relay
#   with a scripted wallet on CoZ's wallet SDK (QR decodes to the URI, pairing, network guard, cancel, a real
#   1.5 DEMO transfer, reload restore, both-side disconnects; skipped without a project ID in
#   ~/.config/neo-dev-kb/walletconnect-project-id or $WALLETCONNECT_PROJECT_ID) → 5 on-chain balances read back with neo-go.
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one", shipped in the neo-go
# module). Local chain only; no keys are created or printed.
# Needs: .NET 11 SDK (G24), Node ≥ 20 + npm, neo-go CLI + module source
# (recipes/n3-go-contract-setup.md), free port 30333 (or set NEOGO_RPC_PORT; P2P uses NEOGO_RPC_PORT-10000; metrics: PROM_PORT, 20901). First run downloads npm packages and Playwright's
# headless Chromium (~100 MB) into the template's test/ folder and the Playwright cache.
# Usage: bash scripts/verify_dapp_nep17.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$(cd "${1:-$REPO/templates/n3-dapp-nep17}" && pwd)"   # or a project folder built from the template
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-dapp-nep17.XXXXXX")"
export PATH="$PATH:$HOME/go/bin" DOTNET_CLI_TELEMETRY_OPTOUT=1
PORT="${NEOGO_RPC_PORT:-30333}"; P2P=$((PORT - 10000))
R=http://127.0.0.1:$PORT
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json (deployer/owner)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet (holds NEO/GAS)
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
fees() { rpc getrawtransaction "[\"$1\", true]" | python3 -c 'import json,sys;t=json.load(sys.stdin)["result"];print("sysfee %.8f + netfee %.8f GAS" % (int(t["sysfee"])/1e8, int(t["netfee"])/1e8))'; }
stop_node() { stop_pids "$NODE_PID"; NODE_PID=""; }
trap stop_node EXIT
cd "$WORK" || exit 1

echo "== 0. Tools"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"   # must match the neo-go binary on PATH
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port $PORT already in use (set NEOGO_RPC_PORT)"; exit 1; fi
pass "dotnet $(dotnet --version) | node $(node --version) | neo-go $(basename "$MOD" | sed 's/.*@//')"

echo "== 1. Contract: build + unit tests"
cp -R "$TPL" "$WORK/tpl"; rm -rf "$WORK/tpl/test/node_modules" "$WORK/tpl/web/vendor" "$WORK/tpl/web/walletconnect.local.json" "$WORK"/tpl/contract/*/bin "$WORK"/tpl/contract/*/obj
( cd "$WORK/tpl/contract" && dotnet test DemoToken.sln -m:1 ) >"$WORK/test.log" 2>&1   # -m:1: G29
T="$(grep -Eo 'Passed!.*Total: +[0-9]+' "$WORK/test.log" | tail -1)"
[ -n "$T" ] && pass "dotnet test: $(echo "$T" | grep -Eo 'Passed: +[0-9]+' ) / $(echo "$T" | grep -Eo 'Total: +[0-9]+')" || { fail "dotnet test"; grep -E 'error|Failed' "$WORK/test.log" | head -10; exit 1; }
NEF="$WORK/tpl/contract/DemoToken/bin/sc/DemoToken.nef"; MAN="$WORK/tpl/contract/DemoToken/bin/sc/DemoToken.manifest.json"
[ -f "$NEF" ] && [ -f "$MAN" ] && pass "DemoToken.nef ($(wc -c <"$NEF" | tr -d ' ') bytes) + manifest" || { fail "no NEF"; exit 1; }

echo "== 2. Page helpers: node --test"
( cd "$WORK/tpl/test" && node --test nep17.test.mjs ) >"$WORK/unit.log" 2>&1
U="$(grep -E '^ℹ (pass|fail) ' "$WORK/unit.log" | tr '\n' ' ')"
grep -q '^ℹ fail 0' "$WORK/unit.log" && pass "helpers: $U" || { fail "helpers: $U"; grep -B2 -A8 '✖' "$WORK/unit.log" | head -30; }

echo "== 3. NeoGo privnet + deploy"
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
# EnableCORSWorkaround: the page fetches getnep17transfers from another origin (see recipe).
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e "s#- \":30333\"#- \"127.0.0.1:$PORT\"#" -e "s#- \":20333\" #- \"127.0.0.1:$P2P\" #" -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20901}\"#" \
    -e "s#EnableCORSWorkaround: false#EnableCORSWorkaround: ${CORS:-true}#" \
    "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg.yml"
neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 &
NODE_PID=$!
for _ in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "node up on :$PORT (EnableCORSWorkaround ${CORS:-true})" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
neo-go wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$COM" --to "$OWN" --token GAS --amount 1000 --force --await >"$WORK/fund.log" 2>&1
grep -q 'VMState:[[:space:]]*HALT' "$WORK/fund.log" && pass "fund deployer 1000 GAS" || { fail "fund"; tail -5 "$WORK/fund.log"; exit 1; }
neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$NEF" -m "$MAN" --force --await >"$WORK/deploy.log" 2>&1
H="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy.log" | awk '{print $2}')"
grep -q 'VMState:[[:space:]]*HALT' "$WORK/deploy.log" && [ -n "$H" ] && pass "deploy DemoToken → 0x$H ($(fees "$(head -1 "$WORK/deploy.log")"))" || { fail "deploy"; tail -8 "$WORK/deploy.log"; exit 1; }
neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --await "$H" mint "$OWN" 100000000000 -- "$OWN:CalledByEntry" >"$WORK/mint.log" 2>&1
grep -q 'VMState:[[:space:]]*HALT' "$WORK/mint.log" && pass "mint 1000 DEMO to the deployer (owner; $(fees "$(grep -Eo '^[0-9a-f]{64}' "$WORK/mint.log" | head -1)"))" || { fail "mint"; tail -8 "$WORK/mint.log"; exit 1; }

echo "== 3b. NNS stand-in: the real NameService source (scripts/probes/nns-standin), devpack 3.11.6"
NNS_NAME=demo-recipient.neo
cp -R "$REPO/scripts/probes/nns-standin" "$WORK/nns" && rm -rf "$WORK/nns/bin" "$WORK/nns/obj"
( cd "$WORK/nns" && dotnet build -m:1 ) >"$WORK/nns-build.log" 2>&1
neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$WORK/nns/bin/sc/NameService.nef" -m "$WORK/nns/bin/sc/NameService.manifest.json" --force --await >"$WORK/nns-deploy.log" 2>&1
NNS="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/nns-deploy.log" | awk '{print $2}')"
if grep -q 'VMState:[[:space:]]*HALT' "$WORK/nns-deploy.log" && [ -n "$NNS" ]; then
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --await "$NNS" register "string:$NNS_NAME" "hash160:$OWN" -- "$OWN:CalledByEntry" >"$WORK/nns-reg.log" 2>&1
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --await "$NNS" setRecord "string:$NNS_NAME" 16 "string:$COM" -- "$OWN:CalledByEntry" >"$WORK/nns-txt.log" 2>&1
  grep -q 'VMState:[[:space:]]*HALT' "$WORK/nns-reg.log" && grep -q 'VMState:[[:space:]]*HALT' "$WORK/nns-txt.log" \
    && pass "NameService → 0x$NNS; $NNS_NAME registered (2 GAS burned), TXT = recipient $COM" || { fail "NNS register/setRecord"; tail -3 "$WORK/nns-reg.log" "$WORK/nns-txt.log"; NNS=""; }
else fail "NNS stand-in build/deploy (see nns-build.log, nns-deploy.log)"; NNS=""; fi
NNS_TX=$([ -n "$NNS" ] && echo 3 || echo 0)

echo "== 4. Page in headless Chromium with a mock NEP-21 wallet"
( cd "$WORK/tpl/test" && npm install --no-audit --no-fund --silent && npx playwright install chromium-headless-shell ) >"$WORK/npm.log" 2>&1 \
  && pass "npm deps ($(cd "$WORK/tpl/test" && node -p "'playwright ' + require('playwright/package.json').version + ', neon-dappkit ' + require('@cityofzion/neon-dappkit/package.json').version + ', neon-js ' + require('@cityofzion/neon-js/package.json').version"))" \
  || { fail "npm install"; tail -10 "$WORK/npm.log"; exit 1; }
( cd "$WORK/tpl/test" && E2E_OUT="$WORK" NNS_HASH="${NNS:+0x$NNS}" NNS_NAME="$NNS_NAME" NEO_WALLET_PASSWORD=one node e2e.mjs "$R" "$WORK/wallet1_solo.json" "$OWN" "0x$H" "$COM" ) >"$WORK/e2e.log" 2>&1
sed 's/^/  /' "$WORK/e2e.log" | grep -v '^  == e2e' | sed 's/^  //'
grep -q 'E2E: ALL PASSED' "$WORK/e2e.log" || FAILED=1
TX="$(grep -Eo 'RESULT_TX=0x[0-9a-f]{64}' "$WORK/e2e.log" | cut -d= -f2)"

echo "== 4b. WalletConnect: page + scripted wallet over the real relay"
( cd "$WORK/tpl/test" && npm run -s vendor ) >"$WORK/vendor.log" 2>&1 && pass "vendor bundle ($(wc -c <"$WORK/tpl/web/vendor/walletconnect.js" | tr -d ' ') bytes; sign-client $(cd "$WORK/tpl/test" && node -p "JSON.parse(require('fs').readFileSync('node_modules/@walletconnect/sign-client/package.json','utf8')).version"), wallet-connect-sdk-core $(cd "$WORK/tpl/test" && node -p "require('@cityofzion/wallet-connect-sdk-core/package.json').version"))" || { fail "npm run vendor"; tail -5 "$WORK/vendor.log"; }
( cd "$WORK/tpl/test" && E2E_OUT="$WORK" NEO_WALLET_PASSWORD=one node e2e-wc.mjs "$R" "$WORK/wallet1_solo.json" "$OWN" "0x$H" "$COM" ) >"$WORK/e2e-wc.log" 2>&1
grep -v '^== e2e' "$WORK/e2e-wc.log" | grep -E '^\s+(✅|❌|⏭|tx|message|sign-client)|^E2E-WC'
WC_RAN=0
if grep -q 'E2E-WC: ALL PASSED' "$WORK/e2e-wc.log"; then WC_RAN=1; elif ! grep -q 'E2E-WC: SKIPPED' "$WORK/e2e-wc.log"; then FAILED=1; tail -20 "$WORK/e2e-wc.log"; fi

echo "== 5. On chain"
bal() { neo-go contract testinvokefunction -r "$R" "$H" balanceOf "$1" 2>/dev/null | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["stack"][0]["value"])'; }
B1="$(bal "$OWN")"; B2="$(bal "$COM")"
# + 2 × 0.7 DEMO from the lost-answer case (the lost send and the deliberate repeat)
if [ "$WC_RAN" = 1 ]; then E1=99496000000 E2=504000000 L="owner 994.96, recipient 5.04 DEMO (1.5 from each wallet path, 2 × 0.7 lost-answer case, 0.31 + 0.33 sent again after nothing landed)"; else E1=99646000000 E2=354000000 L="owner 996.46, recipient 3.54 DEMO (1.5 + 2 × 0.7 lost-answer case, 0.31 + 0.33 sent again after nothing landed)"; fi
[ "$B1" = "$E1" ] && [ "$B2" = "$E2" ] && pass "balanceOf: $L" || fail "balances owner=$B1 recipient=$B2"
if [ -n "$TX" ]; then
  rpc getrawtransaction "[\"$TX\", true]" | python3 -c '
import json,sys; t=json.load(sys.stdin)["result"]
s=t["signers"][0]; print("    page tx: sysfee %.8f netfee %.8f GAS, signer scopes %s, script ends with ASSERT (0x39): %s" % (int(t["sysfee"])/1e8, int(t["netfee"])/1e8, s["scopes"], __import__("base64").b64decode(t["script"])[-1]==0x39))' | tee "$WORK/tx.log"
  grep -q 'scopes CalledByEntry, script ends with ASSERT (0x39): True' "$WORK/tx.log" && pass "page tx on chain: CalledByEntry + ASSERT after transfer" || fail "page tx shape"
fi
# Nobody can witness as the contract (no `verify`; token-standards.md §7): ask the node to run the
# contract's verification with the owner as signer. The old template answered HALT true here.
V="$(rpc invokecontractverify "[\"0x$H\", [], [{\"account\":\"$OWN\",\"scopes\":\"CalledByEntry\"}]]")"
echo "$V" | python3 -c 'import json,sys;d=json.load(sys.stdin);r=d.get("result") or {};sys.exit(0 if (r.get("state")=="HALT" and r.get("stack",[{}])[0].get("value") is True) else 1)' \
  && fail "the owner can witness as the contract (verify returned true)" \
  || pass "owner can't witness as the contract: invokecontractverify → $(echo "$V" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("error",{}).get("message") or d["result"].get("exception") or d["result"]["stack"])' | cut -c1-90)"
N="$(rpc getblockcount '[]' | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"])')"
FAULTS="$(for i in $(seq 0 $((N-1))); do rpc getblock "[$i, true]"; echo; done | python3 -c '
import json,sys
n=0
for line in sys.stdin:
    line=line.strip()
    if line: n+=len(json.loads(line)["result"]["tx"])
print(n)')"
EXP=$((10 + WC_RAN + NNS_TX))
echo "    $FAULTS transactions in $N blocks (fund, deploy, mint,$([ "$NNS_TX" = 3 ] && echo " NNS deploy/register/TXT,") page transfer, DEMO self-send, GAS self-send, lost-answer send + its deliberate repeat, 2 sent again after an earlier one never landed$([ "$WC_RAN" = 1 ] && echo ", WalletConnect transfer") = $EXP expected if no over-balance transfer and no unwanted second payment was sent)"
[ "$FAULTS" = "$EXP" ] && pass "over-balance transfer never reached the chain" || echo "  ⚠️  $FAULTS transactions: the over-balance transfer may have been sent (check the e2e message)"

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
