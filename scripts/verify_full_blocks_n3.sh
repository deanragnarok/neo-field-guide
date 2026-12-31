#!/usr/bin/env bash
# G215 on N3: what happens to a transaction when every block is full, and what a client can do about one that waits.
# Runs scripts/probes/full-blocks-n3 on a NeoGo node and on a neo-cli node, each a private single-node chain with
# MainNet's limits (200 transactions a block, 3 s, MainNet fees):
#   a. usual fee vs. a higher fee per byte   b. a second transaction without Conflicts (paid twice)
#   c. replaced with Conflicts   d. replaced twice, naming one or both   e. twice the fee, still too low per byte
#   f. templates/n3-go-gas-auction: the leader fills the blocks until the end   g. NeoGo's short default lifetime
#   h. the replacement expires first: the replaced transaction is valid again
# Local only: the probe refuses any other address or network. Signs with NeoGo's PUBLIC test wallets; no keys are created.
# Needs: Go, neo-go CLI + module source, python3; for neo-cli the build that scripts/verify_neo311.sh caches
# ($NEO311_CACHE, built there on first use) and .NET. Ports: PORT (default 24433) P2P, +1 RPC, +2 Prometheus.
# Usage: bash scripts/verify_full_blocks_n3.sh [neogo csharp]   (default: both; about 10 minutes)
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/full-blocks.XXXXXX")}"; mkdir -p "$WORK"
export PATH="$PATH:$HOME/go/bin" DOTNET_ROLL_FORWARD=Major DOTNET_CLI_TELEMETRY_OPTOUT=1
PORT="${PORT:-24433}"; R=http://127.0.0.1:$((PORT + 1))
CACHE="${NEO311_CACHE:-${TMPDIR:-/tmp}/neo311-cache}"
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP     # 1-of-1 committee multisig, holds the GAS
USER2=NMUedC8TSV2rE17wGguSvPk9XcmHSaT275; FILL=NPrB7BmTMYxf9UVroJp4RQExM9tqKmsHTz   # wallet2, wallet4
PUB=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2
GASH=d2a4cff31913016155e38e474a2c06d08be276cf; POLICY=cc5e4edd9f5f8dba8bb65734541df7a1c081c67b
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }; fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
halt() { grep -Eq 'VMState:[[:space:]]+HALT' "$1"; }
trap 'stop_pids "$NODE_PID"' EXIT
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { fail "neo-go module source not in GOMODCACHE"; exit 1; }
for p in 0 1 2; do nc -z 127.0.0.1 $((PORT + p)) 2>/dev/null && { fail "port $((PORT + p)) in use (set PORT)"; exit 1; }; done
cp "$MOD"/.docker/wallets/wallet{1_solo,1,2,3,4}.json "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" >"$WORK/wc1.yml"
printf 'Path: "%s/wallet2.json"\nPassword: "two"\n' "$WORK" >"$WORK/wc2.yml"
printf 'Path: "%s/wallet4.json"\nPassword: "four"\n' "$WORK" >"$WORK/wc4.yml"
echo "== 0. Builds ($(neo-go --version | grep -i '^version'), work $WORK)"
( cd "$REPO/scripts/probes/full-blocks-n3" && go build -o "$WORK/full-blocks" . ) && pass "probe" || { fail "probe"; exit 1; }
cp -R "$REPO/templates/n3-go-gas-auction" "$WORK/auction"
( cd "$WORK/auction" && neo-go contract compile -i auction.go -c auction.yml -o auction.nef -m auction.manifest.json ) >"$WORK/compile.log" 2>&1 \
  && pass "auction template" || { fail "auction compile"; tail "$WORK/compile.log"; exit 1; }

start_neogo() {
  sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:20333#127.0.0.1:1#' -e 's#Type: "leveldb"#Type: "inmemory"#' -e 's#TimePerBlock: 1s#TimePerBlock: 3s#' \
    -e "s#^  MemPoolSize: 50000#  MemPoolSize: 50000\n  MaxTransactionsPerBlock: 200#" \
    -e "s#- \":30333\"#- \"127.0.0.1:$((PORT + 1))\"#" -e "s#- \":20333\"#- \"127.0.0.1:$PORT\"#" -e "s#- \":20001\"#- \"127.0.0.1:$((PORT + 2))\"#" \
    "$MOD/config/protocol.privnet.docker.single.yml" >"$WORK/neogo.yml"
  neo-go node --config-file "$WORK/neogo.yml" >"$WORK/node-neogo.log" 2>&1 & NODE_PID=$!
}
start_csharp() {
  local d="$WORK/neo-cli"
  [ -f "$CACHE/v311/cli/neo-cli.dll" ] || { fail "no neo-cli in $CACHE: run scripts/verify_neo311.sh v311-on once"; return 1; }
  rm -rf "$d"; cp -R "$CACHE/v311/cli" "$d"; echo "  $(cat "$CACHE/v311/plugins-ok")"
  python3 - "$d" "$((PORT + 1))" <<'PY'
import json,sys
p=sys.argv[1]+"/Plugins/RpcServer/RpcServer.json"; c=json.load(open(p))
s=c["PluginConfiguration"]["Servers"][0]; s.update({"Port":int(sys.argv[2]),"SessionEnabled":True,"MaxGasInvoke":50,"MaxFee":20})
c["PluginConfiguration"]["Servers"]=[s]; json.dump(c,open(p,"w"),indent=1)
p=sys.argv[1]+"/Plugins/ApplicationLogs/ApplicationLogs.json"; c=json.load(open(p))
c["PluginConfiguration"]["Path"]=sys.argv[1]+"/AppLogs_{0}"; json.dump(c,open(p,"w"),indent=1)
PY
  cat >"$d/config.json" <<EOF
{ "ApplicationConfiguration": {
    "Logger": { "Path": "Logs", "ConsoleOutput": true, "Active": true },
    "Storage": { "Engine": "MemoryStore", "Path": "Data_{0}" },
    "P2P": { "Port": $PORT, "EnableCompression": true, "MinDesiredConnections": 0, "MaxConnections": 10, "MaxKnownHashes": 1000, "MaxConnectionsPerAddress": 3 },
    "UnlockWallet": { "Path": "$WORK/wallet1_solo.json", "Password": "one", "IsActive": true },
    "Contracts": { "NeoNameService": "0x50ac1c37690cc2cfc594472833cf57505d5f46de" },
    "Plugins": { "DownloadUrl": "https://127.0.0.1:1/none" } },
  "ProtocolConfiguration": {
    "Network": 56753, "AddressVersion": 53, "MillisecondsPerBlock": 3000,
    "MaxTransactionsPerBlock": 200, "MemoryPoolMaxTransactions": 50000, "MaxTraceableBlocks": 2102400,
    "Hardforks": { "HF_Aspidochelone": 0, "HF_Basilisk": 0, "HF_Cockatrice": 0, "HF_Domovoi": 0, "HF_Echidna": 0, "HF_Faun": 0, "HF_Gorgon": 0, "HF_Huyao": 0 },
    "InitialGasDistribution": 5200000000000000, "ValidatorsCount": 1, "StandbyCommittee": [ "$PUB" ], "SeedList": [] } }
EOF
  ( cd "$d" && exec dotnet neo-cli.dll --background </dev/null ) >"$WORK/node-csharp.log" 2>&1 & NODE_PID=$!
}

run() {
  local V="$1" H i a
  echo "== $V"
  "start_$V" || return
  for i in $(seq 1 60); do rpc getblockcount '[]' | grep -Eq '"result": ?([2-9]|[1-9][0-9])' && break; sleep 1; done
  rpc getblockcount '[]' | grep -q result || { fail "node did not start"; tail -20 "$WORK/node-$V.log"; return; }
  inv() { neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc1.yml" -a "$COM" --force --await "$@" -- "$COM:CalledByEntry" >"$WORK/$V-setup.log" 2>&1; halt "$WORK/$V-setup.log"; }
  for a in "$USER2" "$FILL"; do inv $GASH transfer "$COM" "$a" 100000000000 any: || { fail "fund $a"; tail -5 "$WORK/$V-setup.log"; return; }; done
  # Fees as on MainNet (ExecFeeFactor in pico units, G65)
  for a in "setExecFeeFactor 10000" "setFeePerByte 20" "setStoragePrice 1000"; do inv $POLICY $a || { fail "$a"; tail -5 "$WORK/$V-setup.log"; return; }; done
  neo-go contract deploy -r "$R" --wallet-config "$WORK/wc4.yml" -a "$FILL" -i "$WORK/auction/auction.nef" -m "$WORK/auction/auction.manifest.json" --force --await >"$WORK/$V-deploy.log" 2>&1
  H="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/$V-deploy.log" | awk '{print $2}')"
  halt "$WORK/$V-deploy.log" && [ -n "$H" ] && pass "node up, MainNet fees, auction deployed" || { fail "deploy"; tail -5 "$WORK/$V-deploy.log"; return; }
  "$WORK/full-blocks" "$R" "$WORK" "0x$H" 2>&1 | tee "$WORK/$V.txt"; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1
  stop_pids "$NODE_PID"; NODE_PID=""; sleep 1
}
if [ $# -eq 0 ]; then set -- neogo csharp; fi
for V in "$@"; do run "$V"; done
echo; [ "$FAILED" = 0 ] && echo "RESULT: ALL STEPS PASSED" || echo "RESULT: SOME STEPS FAILED"
exit "$FAILED"
