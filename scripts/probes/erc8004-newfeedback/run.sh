#!/usr/bin/env bash
# ERC-8004 v2.0.0 NewFeedback in a minimal Solidity stand-in (recipes/neox-erc8004-agent.md, "Events").
#   1. src/Inline.sol (emit straight from giveFeedback's arguments, like the verified registry) without via_ir
#      -> "Stack too deep"
#   2. the same with --via-ir -> builds (the verified registry is compiled with viaIR: true)
#   3. src/Split.sol (emit from a small function that takes the stored struct) without via_ir -> builds,
#      and its test checks topic0 = the live registry's, the indexed fields and the decoded data.
# Solc 0.8.24, optimizer 200, EVM shanghai: the verified contract's settings. Needs Foundry + git. Offline after
# forge-std is fetched.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/erc8004-ev.XXXXXX")"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
cp -R "$HERE/src" "$HERE/test" "$HERE/foundry.toml" "$WORK/" && cd "$WORK" || exit 1
echo "forge: $(forge --version | head -1)"
git init -q && forge install foundry-rs/forge-std@v1.17.0 >install.log 2>&1 || { echo "forge install failed"; tail -3 install.log; exit 1; }
forge build --skip test --contracts src/Inline.sol >inline.log 2>&1
grep -q "Stack too deep" inline.log && pass "Inline.sol without via_ir: $(grep -o 'Stack too deep[^.]*' inline.log | head -1)" || { fail "Inline.sol without via_ir was expected to fail"; tail -5 inline.log; }
forge build --skip test --contracts src/Inline.sol --via-ir >inline-ir.log 2>&1 && pass "Inline.sol with --via-ir builds" || { fail "Inline.sol --via-ir"; tail -5 inline-ir.log; }
rm src/Inline.sol   # forge test compiles all of src/
forge build --contracts src/Split.sol >split.log 2>&1 && pass "Split.sol without via_ir builds" || { fail "Split.sol"; tail -5 split.log; }
forge test --match-path test/NewFeedback.t.sol >test.log 2>&1 && pass "Split.sol emits the registry's NewFeedback (topic0, indexed fields, data)" || { fail "test"; tail -15 test.log; }
[ $FAILED = 0 ] && echo PASS || { echo "FAIL (logs in $WORK)"; exit 1; }
