#!/usr/bin/env bash
# x402 on Neo X T4 through Launa's public testnet facilitator, with no Launa account (checked 2026-12-08):
#  1. scripts/probes/launa/t4-run.mjs: a local x402 seller asks 0.0001 xGAS (EIP-3009) on T4 and settles through
#     https://testnet.facilitator.launa.dev; Launa's BuyerClient (@launaio/sdk/buyer) as documented, then
#     @x402/fetch with xGAS allowed + a cap + the payee pinned; replay; an offer above the cap; receipt + events.
#  2. scripts/probes/launa/cli-mcp.mjs: `launa inspect url`, `launa pay url` without a key, the MCP server's tools
#     (launa_inspect_url, launa_pay_url without a key, launa_platform_config), GET /config/platform.
#  3. Optional (X402_214=1): step 1 again with @x402/* 2.14.0, the version in launa-sdks' lockfile.
# Spend per run: 0.0001 xGAS buyer → payee (0.0002 with step 3); the facilitator pays the settlement gas. Buyer and
#   payee are Foundry keystores, read by name; cast signs (password file path only, never the key):
#   BUYER=<keystore with ≥ 0.001 xGAS on T4> PAYEE_ACCOUNT=<keystore> bash scripts/verify_launa_t4.sh
#   (wrap GAS 1:1 with xGAS.deposit() at 0x3eE9da67D85475a250423138cBf56aF511277958 first).
# Needs: Node >= 22, Foundry (cast), network access to T4 and launa.dev.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
WORK=${WORK:-$(mktemp -d "${TMPDIR:-/tmp}/launa-t4.XXXXXX")}
mkdir -p "$WORK" && WORK=$(cd "$WORK" && pwd -P)
: "${BUYER:?set BUYER=<keystore name>}" "${PAYEE_ACCOUNT:?set PAYEE_ACCOUNT=<keystore name>}"
source "$REPO/scripts/neox_keystore.sh"
neox_ks "$PAYEE_ACCOUNT"; PAYEE=$(cast wallet address "${KS[@]}") || { echo "FAIL payee keystore"; exit 1; }
export BUYER PAYEE
fails=0
setup() {  # $1 = folder, $2 = @x402 version
  rm -rf "$1"; mkdir -p "$1"; cp "$REPO"/scripts/probes/launa/*.mjs "$1/"
  sed "s/\"2.33.0\"/\"$2\"/g" "$REPO/scripts/probes/launa/package.json" > "$1/package.json"
  (cd "$1" && npm install --ignore-scripts --no-audit --no-fund --silent) || return 1
}
echo "== 1. Buyer side on T4 (@x402 2.33.0)"
setup "$WORK/x402-2.33" 2.33.0 || { echo "FAIL npm install"; exit 1; }
(cd "$WORK/x402-2.33" && node t4-run.mjs) && echo "PASS step 1" || { echo "FAIL step 1"; fails=$((fails+1)); }
echo "== 2. CLI and MCP server"
(cd "$WORK/x402-2.33" && node cli-mcp.mjs) && echo "PASS step 2" || { echo "FAIL step 2"; fails=$((fails+1)); }
if [ "${X402_214:-0}" = 1 ]; then
  echo "== 3. Buyer side with @x402 2.14.0 (launa-sdks lockfile): Launa's client pays with no spend controls"
  setup "$WORK/x402-2.14" 2.14.0 || { echo "FAIL npm install"; exit 1; }
  (cd "$WORK/x402-2.14" && EXPECT_LAUNA=pays node t4-run.mjs) && echo "PASS step 3" || { echo "FAIL step 3"; fails=$((fails+1)); }
fi
echo "work folder: $WORK"
[ $fails -eq 0 ] && echo "ALL PASS" || { echo "$fails step(s) failed"; exit 1; }
