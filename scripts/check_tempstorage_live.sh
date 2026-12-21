#!/usr/bin/env bash
# Read-only: dry-run the TemporaryStorage probe (scripts/probes/go-tempstorage) on live N3 networks with free test runs
# (deploy + calls inside one invokescript; nothing signed or sent, no wallet). Compares fees with
# recipes/n3-temporary-storage.md and shows G90 on networks without Huyao.
# Needs: neo-go ≥ 0.124.0 on PATH (or ~/go/bin), Go, python3, network.
# Usage: bash scripts/check_tempstorage_live.sh [rpc …]   (default: two TestNet nodes, two MainNet nodes)
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$PATH:$HOME/go/bin"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ts-live.XXXXXX")"
SENDER_ADDR=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn          # NeoGo's public test account, only named as signer (no key used)
SENDER=0x$(python3 -c 'import sys;B="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";n=0
for c in sys.argv[1]: n=n*58+B.index(c)
print(n.to_bytes(25,"big")[1:21][::-1].hex())' "$SENDER_ADDR")
cp -R "$REPO/scripts/probes/go-tempstorage" "$WORK/src"
(cd "$WORK/src" && neo-go contract compile -i tempprobe.go -c tempprobe.yml -m "$WORK/p.manifest.json" -o "$WORK/p.nef" >/dev/null)
H=$(neo-go contract calc-hash -s "$SENDER_ADDR" --in "$WORK/p.nef" -m "$WORK/p.manifest.json" | awk '{print $NF}')
echo "probe hash for this sender: 0x$H"
RPCS=("$@"); [ ${#RPCS[@]} -gt 0 ] || RPCS=(https://rpc.t5.n3.nspcc.ru:20331 http://seed1t5.neo.org:20332 https://rpc10.n3.nspcc.ru:10331 https://mainnet1.neo.coz.io:443)
for u in "${RPCS[@]}"; do
  python3 -I "$REPO/scripts/probes/n3-testnet/dryrun_deploy.py" "$u" "$WORK/p.nef" "$WORK/p.manifest.json" "$SENDER" "0x$H" || echo "  ❌ $u failed"
done
rm -rf "$WORK"
