#!/usr/bin/env bash
# ERC-8004 agent client (templates/neox-erc8004-agent) on an Anvil fork of Neo X T4:
#   the canonical IdentityRegistry/ReputationRegistry v2.0.0 must exist on the fork, then register an agent,
#   metadata, setAgentURI, feedback rules, summaries (G97: mixed decimals), response, revoke;
#   then resolve.ts resolves every agent's URI on the fork (data:, and neofs: for the live T4 agents, G99).
# Uses Anvil's unlocked dev accounts (the node signs; no keys). Network: T4 public RPC (reads for the fork).
# Step 5 (OPTIONAL, real T4 broadcast) only if NEOX_ACCOUNT is set: agent.ts with keystore:$NEOX_ACCOUNT (owner) and
#   keystore:${NEOX_ACCOUNT_2:-neox-test-2} (client); cast signs with ~/.foundry/password-files/<name> via --password-file
#   (never read here). Then resolve.ts on live T4 must find our agent's data: file. Spends ~0.1 T4 GAS.
# Usage: bash scripts/verify_neox_erc8004.sh
#        NEOX_ACCOUNT=t4-account bash scripts/verify_neox_erc8004.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/erc8004.XXXXXX")"
PORT=${ANVIL_PORT:-8551}; RPC=http://127.0.0.1:$PORT
T4=https://neoxt4seed1.ngd.network
OWNER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266   # Anvil dev account 0
CLIENT=0x70997970C51812dc3A010C7d01b50e0d17dc79C8  # Anvil dev account 1
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }

echo "== 0. Tools"
for t in anvil cast node npm; do command -v $t >/dev/null || { echo "  ❌ $t missing"; exit 1; }; done
echo "  $(anvil --version | head -1) | node $(node --version)"
cp -R "$REPO/templates/neox-erc8004-agent/." "$WORK/" && cd "$WORK" || exit 1
npm install --no-audit --no-fund >"$WORK/npm.log" 2>&1 && pass "npm install (viem $(node -p "require('viem/package.json').version"))" || { fail "npm install"; tail -5 "$WORK/npm.log"; exit 1; }

echo "== 1. Live T4: registries have code"
for a in 0x8004A818BFB912233c491871b3d84c89A494BD9e 0x8004B663056A597Dffe9eCcC1965A193B7388713 0x8004Cb1BF31DAf7788923b405b754f57acEB4272; do
  c="$(cast code "$a" --rpc-url "$T4" 2>/dev/null)"; [ "${#c}" -gt 4 ] && pass "$a: $(( (${#c}-2)/2 )) bytes" || fail "$a: no code"
done

echo "== 2. Anvil T4 fork"
anvil --port "$PORT" --fork-url "$T4" --hardfork osaka >"$WORK/anvil.log" 2>&1 &
APID=$!; trap 'stop_pids $APID' EXIT
for _ in $(seq 1 30); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$RPC" 2>/dev/null)" = 12227332 ] && pass "fork up (chain 12227332, block $(cast block-number --rpc-url "$RPC"))" || { fail "anvil"; tail -5 "$WORK/anvil.log"; exit 1; }

echo "== 3. agent.ts"
npx tsx agent.ts "$RPC" "$OWNER" "$CLIENT" >"$WORK/out.txt" 2>&1; rc=$?
sed 's/^/    /' "$WORK/out.txt"
[ $rc = 0 ] && pass "agent.ts exit 0" || fail "agent.ts exit $rc"
expect() { grep -qF -- "$2" "$WORK/out.txt" && pass "$1" || fail "$1 (missing: $2)"; }
expect "registry version 2.0.0"                     "v2.0.0"
expect "Reputation linked to Identity"              "-> identity 0x8004A818BFB912233c491871b3d84c89A494BD9e ✅"
expect "register succeeded"                         "register(uri, metadata): success"
expect "agentWallet = registering account"          "agentWallet $OWNER"
expect "metadata + data: URI read back"             "category pricing | file name neo-price-agent"
expect "self-feedback rejected"                     "owner rates own agent: reverted: Error(Self-feedback not allowed)"
expect "unknown agent rejected (ERC-721 error)"     "reverted: ERC721NonexistentToken(999999999)"
expect "valueDecimals > 18 rejected"                "reverted: Error(too many decimals)"
expect "two feedback entries"                       "lastIndex 2 | feedback #1 95 (dec 0)"
expect "index 0 rejected"                           "reverted: Error(index must be > 0)"
expect "G97: mixed-decimals summary truncated"      "summary all: count 2 value 96 dec 0"
expect "tag filter"                                 "'starred': count 1 value 95 dec 0"
expect "empty client list rejected"                 "reverted: Error(clientAddresses required)"
expect "response + revoke + summary after revoke"   "responses to #1 from owner: 1 | #1 revoked true | summary after revoke: count 1 value 9875 dec 2"
expect "revoke twice rejected"                      "revoke twice: reverted: Error(Already revoked)"
grep -q "  ❌" "$WORK/out.txt" && fail "agent.ts reported a failed check"
FIRST="$(grep -Eo 'agentId [0-9]+' "$WORK/out.txt" | head -1)"
echo "    first agent registered on this fork: $FIRST (ids start at 0 on an empty registry; live T4 has agents since 2026-12-01, so expect >= 2, G97)"

echo "== 4. resolve.ts: every agent on the fork (live T4 agents use neofs: URIs on NeoFS MainNet, G99; ours is data:)"
npx tsx resolve.ts "$RPC" >"$WORK/resolve.txt" 2>&1; rc=$?
sed 's/^/    /' "$WORK/resolve.txt"
[ $rc = 0 ] && pass "resolve.ts exit 0" || fail "resolve.ts exit $rc"
grep -q "via neofs rest.fs.neo.org" "$WORK/resolve.txt" && pass "neofs: agent URI resolved through rest.fs.neo.org" || fail "no neofs: agent resolved (live T4 agents 0/1 changed?)"
grep -Eq "via data .*registration OK" "$WORK/resolve.txt" && pass "our data: registration file checks out (registrations[] matches chain/registry/id)" || fail "data: registration not OK"
DEAD=$(grep "❌" "$WORK/resolve.txt" | grep -cE '\| https?://')   # other people's agents on live T4 can point at dead web pages
[ "$DEAD" -gt 0 ] && echo "    note: $DEAD agent(s) of other owners have an http(s) URI that doesn't answer"
grep "❌" "$WORK/resolve.txt" | grep -qvE '\| https?://' && fail "a data: or neofs: agent URI could not be resolved"
stop_pids $APID; trap - EXIT

if [ -n "${NEOX_ACCOUNT:-}" ]; then
  C2=${NEOX_ACCOUNT_2:-neox-test-2}
  echo "== 5. Real T4 broadcast: owner keystore:$NEOX_ACCOUNT, client keystore:$C2"
  cp "$WORK/out.txt" "$WORK/out-fork.txt"
  OWN=$(cast wallet address --account "$NEOX_ACCOUNT" $( [ -f "${NEOX_PASSWORD_DIR:-$HOME/.foundry/password-files}/$NEOX_ACCOUNT" ] && echo --password-file "${NEOX_PASSWORD_DIR:-$HOME/.foundry/password-files}/$NEOX_ACCOUNT"))
  CLI=$(cast wallet address --account "$C2" $( [ -f "${NEOX_PASSWORD_DIR:-$HOME/.foundry/password-files}/$C2" ] && echo --password-file "${NEOX_PASSWORD_DIR:-$HOME/.foundry/password-files}/$C2"))
  O0=$(cast balance "$OWN" --rpc-url "$T4"); K0=$(cast balance "$CLI" --rpc-url "$T4")
  npx tsx agent.ts "$T4" "keystore:$NEOX_ACCOUNT" "keystore:$C2" >"$WORK/out.txt" 2>&1; rc=$?
  sed 's/^/    /' "$WORK/out.txt"
  [ $rc = 0 ] && pass "agent.ts on T4 exit 0" || fail "agent.ts on T4 exit $rc"
  expect "T4: register succeeded"                     "register(uri, metadata): success"
  expect "T4: agentWallet = owner"                    "agentWallet $OWN"
  expect "T4: self-feedback rejected"                 "owner rates own agent: reverted: Error(Self-feedback not allowed)"
  expect "T4: G97 mixed-decimals summary"             "summary all: count 2 value 96 dec 0"
  expect "T4: response + revoke"                      "responses to #1 from owner: 1 | #1 revoked true | summary after revoke: count 1 value 9875 dec 2"
  grep -q "  ❌" "$WORK/out.txt" && fail "agent.ts on T4 reported a failed check"
  T4ID="$(grep -Eo 'agentId [0-9]+' "$WORK/out.txt" | head -1 | awk '{print $2}')"
  O1=$(cast balance "$OWN" --rpc-url "$T4"); K1=$(cast balance "$CLI" --rpc-url "$T4")
  echo "    T4 agent id $T4ID | owner spent $(python3 -c "print(($O0-$O1)/1e18)") GAS, client spent $(python3 -c "print(($K0-$K1)/1e18)") GAS"
  npx tsx resolve.ts "$T4" >"$WORK/resolve-t4.txt" 2>&1
  grep -E "^#?$T4ID\b|agent $T4ID\b" "$WORK/resolve-t4.txt" | sed 's/^/    /'
  grep -Eq "via data .*registration OK" "$WORK/resolve-t4.txt" && pass "resolve.ts on live T4: our data: registration file checks out" || { fail "resolve.ts on T4"; tail -5 "$WORK/resolve-t4.txt" | sed 's/^/    /'; }
fi
echo "  work dir: $WORK"
[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
