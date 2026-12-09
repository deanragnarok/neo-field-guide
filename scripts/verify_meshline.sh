#!/usr/bin/env bash
# Meshline check (2026-12-08):
#  1. MeshlineRegistry contract: build as pinned (nccs 3.10.0 / Framework 3.9.1) and on devpack 3.11.3, run its
#     100 tests on both, compare the pinned build with the MainNet deployment (NEF checksum + ABI).
#  2. Which wallet signing formats Meshline accepts (sigcheck.mjs, offline).
#  3. Two accounts (A and B) message each other through the relay listed in the MainNet registry (chat.mjs).
#     Reads the chain only; sends no transactions; keys and passwords never printed.
#  4. templates/n3-dapp-meshline-chat: vendor bundle + headless two-wallet e2e (Playwright) via server.mjs.
#  5. Device lists: each account has one Node device (step 3) and one browser device (step 4), reused every run.
# Accounts: two of your own throwaway N3 accounts, never funded (Meshline needs no GAS). Don't use shared public
#   test accounts: an account holds at most 8 devices and theirs are full (G166). Create each with neo-go
#   (`wallet init` + `wallet create`) and give a --wallet-config file (Path + Password, chmod 600):
#   MESHLINE_WALLET_A=<a.yml> MESHLINE_WALLET_B=<b.yml>, passed by path; the loader (wallet-config.mjs) opens the key
#   in-process and refuses a funded account: the named exception in SKILL.md's headless-test rule.
# State: MESHLINE_STATE (default ~/neo-work/meshline-state) holds each account's Node store (node/a, node/b)
#   and browser profile (browser/alice, browser/bob). Keep it: deleting it makes new devices. Keep PAGE_PORT too
#   (the browser device belongs to the page's origin).
# Usage: bash scripts/verify_meshline.sh [steps]   (default "1 2 3 4 5")
# Needs: .NET SDK 11 (+ DOTNET_ROLL_FORWARD=Major, G24), Node >= 24, git, curl.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
WORK=${WORK:-$HOME/neo-work/meshline-verify}
SRC=${SRC:-$HOME/neo-work/src/meshline}
CONTRACTS_REV=${CONTRACTS_REV:-fbcbdd3}
REGISTRY=0x5979ba79431672a38a18a32cdc48fd7317818b70
MAINNET_RPC=${MAINNET_RPC:-https://mainnet1.neo.coz.io:443}
STATE=${MESHLINE_STATE:-$HOME/neo-work/meshline-state}
EXPECT_DEVICES=${MESHLINE_EXPECT_DEVICES:-2}   # per account: one Node store + one browser profile
STEPS=${1:-1 2 3 4 5}
export DOTNET_ROLL_FORWARD=Major
fails=0
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; fails=$((fails+1)); }
mkdir -p "$WORK" "$SRC"

if [[ " $STEPS " == *" 1 "* ]]; then
  echo "== 1. MeshlineRegistry contract"
  [ -d "$SRC/contracts" ] || git clone -q https://github.com/meshline-network/contracts "$SRC/contracts"
  for v in pinned 3.11.3; do
    d="$WORK/contracts-$v"; rm -rf "$d"
    git clone -q "$SRC/contracts" "$d" && git -C "$d" checkout -q "$CONTRACTS_REV"
    # global.json pins SDK 10.0.401 with rollForward disable: keep only its test-runner setting.
    echo '{ "test": { "runner": "Microsoft.Testing.Platform" } }' > "$d/global.json"
    if [ "$v" = 3.11.3 ]; then
      sed -i '' 's/"3.10.0"/"3.11.3"/' "$d/.config/dotnet-tools.json"
      sed -i '' 's/\[3.9.1\]/[3.11.3]/' "$d/src/Meshline.Contracts/Meshline.Contracts.csproj"
      sed -i '' 's/Include="Neo" Version="3.9.1"/Include="Neo" Version="3.11.3"/' "$d/tests/Meshline.Contracts.Tests/Meshline.Contracts.Tests.csproj"
      sed -i '' 's/iterator.Value(engine.ReferenceCounter)/iterator.Value(out _)/' "$d/tests/Meshline.Contracts.Tests/RegistryQueryTests.cs"  # G156
    fi
    ( cd "$d" && dotnet tool restore >/dev/null && dotnet build Meshline.Contracts.slnx -c Release > build.log 2>&1 ) \
      && pass "build ($v)" || { fail "build ($v), see $d/build.log"; continue; }
    out=$(cd "$d" && dotnet test --project tests/Meshline.Contracts.Tests/Meshline.Contracts.Tests.csproj -c Release --no-build 2>&1)
    echo "$out" | grep -qE "failed: 0" && pass "tests ($v): $(echo "$out" | grep -oE 'succeeded: [0-9]+')" || fail "tests ($v)"
  done
  curl -s -m 20 "$MAINNET_RPC" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getcontractstate\",\"params\":[\"$REGISTRY\"]}" > "$WORK/registry-state.json"
  python3 - "$WORK/registry-state.json" "$WORK/contracts-pinned/src/Meshline.Contracts/bin/sc" <<'EOF' && pass "pinned build == MainNet deployment (NEF checksum + ABI)" || fail "pinned build differs from MainNet"
import json, struct, sys
r = json.load(open(sys.argv[1]))['result']
nef = open(sys.argv[2] + '/MeshlineRegistry.nef', 'rb').read()
m = json.load(open(sys.argv[2] + '/MeshlineRegistry.manifest.json'))
local = struct.unpack('<I', nef[-4:])[0]
print(f"  chain: id {r['id']} updatecounter {r['updatecounter']} checksum {r['nef']['checksum']}; local checksum {local}")
sys.exit(0 if local == r['nef']['checksum'] and m['abi'] == r['manifest']['abi'] else 1)
EOF
fi

if [[ "$STEPS" =~ [2345] ]]; then
  for v in MESHLINE_WALLET_A MESHLINE_WALLET_B; do
    [ -f "${!v:-}" ] || { echo "set $v to a neo-go --wallet-config file for your own throwaway account (see the header)"; exit 1; }
  done
  export MESHLINE_WALLET_A MESHLINE_WALLET_B
  mkdir -p "$STATE" && chmod 700 "$STATE"
fi
if [[ "$STEPS" =~ [235] ]]; then
  mkdir -p "$WORK/probe" && cp "$REPO/scripts/probes/meshline/"{package.json,chat.mjs,sigcheck.mjs,wallet-config.mjs} "$WORK/probe/"
  ( cd "$WORK/probe" && npm install --silent >/dev/null 2>&1 ) || fail "npm install"
fi

if [[ " $STEPS " == *" 2 "* ]]; then
  echo "== 2. Signature formats (G154)"
  out=$(cd "$WORK/probe" && node sigcheck.mjs); echo "$out" | sed 's/^/  /'
  echo "$out" | grep -q "^ACCEPTED - raw bytes" && [ "$(echo "$out" | grep -c '^REJECTED')" = 3 ] \
    && pass "raw-byte signature accepted, 3 envelope formats rejected" || fail "signature formats"
fi

if [[ " $STEPS " == *" 3 "* ]]; then
  echo "== 3. Two accounts message each other via the registry's relay (MainNet context, no transactions)"
  out=$( cd "$WORK/probe" && timeout 400 node chat.mjs "$STATE/node" 2>&1 ); echo "$out" | grep -vE "^\s+at " | sed 's/^/  /'
  [ "$(echo "$out" | grep -c '^PASS')" = 3 ] && ! echo "$out" | grep -q '^FAIL' && pass "establish, contact, DMs both ways" || fail "messaging"
  # G153 check after the normal run (the devices are established by then, so start() is reached).
  nf=$( cd "$WORK/probe" && NO_CLOCK_FIX=1 timeout 200 node chat.mjs "$STATE/node" 2>&1 )
  echo "$nf" | grep -q "RangeError: An individual delay" && pass "G153 still present: start() fails with the stock clock" \
    || { echo "NOTE G153 not reproduced (check whether the SDK fixed it):"; echo "$nf" | grep -vE "^\s+at " | tail -3 | sed 's/^/  /'; }
fi

if [[ " $STEPS " == *" 4 "* ]]; then
  echo "== 4. Chat page template (headless, two stand-in NEP-21 wallets, public relay via server.mjs)"
  d="$WORK/page"; rm -rf "$d"; cp -R "$REPO/templates/n3-dapp-meshline-chat" "$d"
  ( cd "$d/test" && npm install --silent >/dev/null 2>&1 && npx playwright install chromium >/dev/null 2>&1; npm run vendor >/dev/null 2>&1 ) || fail "page npm install/vendor"
  out=$( cd "$d/test" && PORT=${PAGE_PORT:-8013} MESHLINE_PROFILES="$STATE/browser" timeout 900 node e2e.mjs 2>&1 ); echo "$out" | grep -E "^(PASS|FAIL|==|relay)" | sed 's/^/  /'
  echo "$out" | grep -qE "^== [0-9]+ passed, 0 failed" && pass "chat page e2e" || fail "chat page e2e"
fi

if [[ " $STEPS " == *" 5 "* ]]; then
  echo "== 5. Device lists (G166: max 8 per account; kept store/profile = same device every run)"
  out=$( cd "$WORK/probe" && timeout 200 node chat.mjs "$STATE/node" --devices 2>&1 ); echo "$out" | grep -E "^DEVICES|Error" | sed 's/^/  /'
  for n in alice bob; do
    l=$(echo "$out" | grep "^DEVICES $n:")
    [[ "$l" == *": $EXPECT_DEVICES on the relay; this one "*" reused"* ]] \
      && pass "$n: $EXPECT_DEVICES devices (Node store + browser profile), Node device reused" \
      || fail "$n: expected $EXPECT_DEVICES devices with the Node device reused (MESHLINE_EXPECT_DEVICES), got: ${l:-nothing}"
  done
fi

echo "== done: $fails failure(s)"
exit $((fails > 0))
