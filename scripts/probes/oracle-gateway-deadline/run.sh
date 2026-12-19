#!/usr/bin/env bash
# Neo Oracle Gateway answers that arrive after the request's deadline (G197). Mock Gateway with the real
# getOracleResult shape; no chain needed.
#   NaiveReader (keep the id, read any pending id, check exists + code): uses a 3-day-late answer, and uses a retry
#     AND the late original (two settles, the stale value wins).
#   GuardedReader (deadline per request, entry deleted when read after it, one settle per round): ignores the late
#     answer, uses a retry + late original once, two in-time answers once, an in-time answer normally.
#   HouseFundedRequester (anyone triggers, contract pays): a stranger drains it during a stall.
#   CallerPaysRequester (exact msg.value, one open request per round, keeper pauses / owner unpauses): no value, repeat and paused refused;
#     an answer nobody settled in time voids the round instead of allowing a second value (GuardedReader allows one).
# Needs Foundry + git; offline after forge-std is fetched.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/oracle-gw-deadline.XXXXXX")"
cp -R "$HERE/src" "$HERE/test" "$HERE/foundry.toml" "$WORK/" && cd "$WORK" || exit 1
echo "forge: $(forge --version | head -1)"
git init -q && forge install foundry-rs/forge-std@v1.17.0 >install.log 2>&1 || { echo "forge install failed"; tail -3 install.log; exit 1; }
if forge test -vv >test.log 2>&1; then grep -E '^\[PASS\]|Suite result' test.log; echo PASS; rm -rf "$WORK"
else tail -30 test.log; echo "FAIL (logs in $WORK)"; exit 1; fi
