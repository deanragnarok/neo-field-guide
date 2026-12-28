#!/usr/bin/env bash
# What getnep17transfers returns for self-transfers, 0-amount transfers, normal transfers and fee burns
# on a throwaway single-node NeoGo privnet (G111). Runs once per neo-go binary given.
# Usage: bash scripts/probes/nep17-history/selftransfer.sh /path/to/neo-go[:v0.12x.y] ...
#   default: "$(command -v neo-go)" with module source v0.125.0
# Needs: the neo-go module source for each version in GOMODCACHE (for the privnet config + public test
# wallet), python3, free ports 20444/30444/20944.
set -u
. "$(cd "$(dirname "$0")" && pwd)/../../node_guard.sh"   # stop_pids; warns about forgotten nodes
P=30444; R=http://127.0.0.1:$P
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in NeoGo's public wallet1_solo.json
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet
[ $# -eq 0 ] && set -- "$(command -v neo-go):v0.125.0"
rpc() { curl -s -m 10 "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$1\",\"params\":$2}"; }
for spec in "$@"; do
  BIN="${spec%%:*}"; VER="${spec#*:}"
  MOD="$(go env GOMODCACHE 2>/dev/null || echo "$HOME/go/pkg/mod")/github.com/nspcc-dev/neo-go@$VER"
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/nep17hist.XXXXXX")"
  cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
  printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
  sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
      -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
      -e "s#- \":30333\"#- \"127.0.0.1:$P\"#" -e 's#- ":20333" #- "127.0.0.1:20444" #' -e 's#- ":20001"#- "127.0.0.1:20944"#' \
      "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg.yml"
  "$BIN" node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 & NODE=$!; trap 'stop_pids $NODE' EXIT
  for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
  echo "== neo-go $VER ($BIN)"
  xfer() { "$BIN" wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$1" --to "$2" --token GAS --amount "$3" --force --await 2>&1 | grep -Eo '0x[0-9a-f]{64}|HALT|FAULT' | head -1; }
  echo "  fund     COM -> OWN 100 GAS: $(xfer $COM $OWN 100)"
  echo "  self     OWN -> OWN 1 GAS:   $(xfer $OWN $OWN 1)"
  echo "  self 0   OWN -> OWN 0 GAS:   $(xfer $OWN $OWN 0)"
  echo "  normal   OWN -> COM 2 GAS:   $(xfer $OWN $COM 2)"
  sleep 3   # let the block after the last --await land
  python3 "$(dirname "$0")/report.py" "$R" "$OWN"
  stop_pids $NODE; trap - EXIT; rm -rf "$WORK"
done
