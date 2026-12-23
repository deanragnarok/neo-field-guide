#!/usr/bin/env bash
# NeoFS end to end on a local nspcc-dev/neofs-aio (Docker), plus read-only checks of the public gateways.
#   1. neofs-cli (inside the aio container): container create, object put/get, payload round trip
#   2. REST gateway v2 auth with a USER wallet (scripts/probes/neofs-rest/rest.ts): session token -> container owned by
#      the user (eacl-public-read-write + eACL DENY PUT and DELETE for OTHERS, G108); bearer token -> upload; upload
#      without the token refused; public GET; a stranger's DELETE refused and the object kept
#   3. Fee/limit values on the TestNet and MainNet REST gateways (read-only), converted with 12 decimals
# Setup (once): git clone https://github.com/nspcc-dev/neofs-aio.git ~/neo-work/neofs-aio && cd ~/neo-work/neofs-aio && docker compose up -d
# Uses only the public test wallets checked into neofs-aio. Usage: bash scripts/verify_neofs.sh [aioDir]
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
AIO="${1:-$HOME/neo-work/neofs-aio}"
GW=http://localhost:8090
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }

echo "== 0. neofs-aio"
docker ps --format '{{.Names}} {{.Image}}' | grep -q '^aio ' || { echo "  ❌ aio container not running (see Setup)"; exit 1; }
echo "    image $(docker ps --format '{{.Image}}' --filter name=^aio$), $(docker exec aio neofs-cli --version | sed -n 2p)"
docker exec aio neofs-cli netmap snapshot -c /config/cli-cfg-sn.yaml --rpc-endpoint 127.0.0.1:8080 2>&1 | grep -q ONLINE \
  && pass "storage node ONLINE in the netmap" || { (cd "$AIO" && make tick.epoch >/dev/null 2>&1); sleep 10; docker exec aio neofs-cli netmap snapshot -c /config/cli-cfg-sn.yaml --rpc-endpoint 127.0.0.1:8080 2>&1 | grep -q ONLINE && pass "storage node ONLINE after an epoch tick" || fail "storage node not in netmap"; }

echo "== 1. neofs-cli: container + object"
printf 'wallet: /config/wallet-rest.json\npassword: one\nrpc-endpoint: 127.0.0.1:8080\n' | docker exec -i aio sh -c 'cat > /tmp/kb-cli.yaml'
OUT=$(docker exec aio neofs-cli -c /tmp/kb-cli.yaml container create --policy "REP 1" --basic-acl public-read 2>&1)
CID=$(grep -oE "container ID: [1-9A-HJ-NP-Za-km-z]+" <<<"$OUT" | awk '{print $3}')
[ -n "$CID" ] && pass "container create (owner = rest-gw test wallet): $CID" || { fail "container create"; tail -3 <<<"$OUT"; }
P="neo-dev-kb $(date -u +%FT%TZ)"
OUT=$(docker exec aio sh -c "printf '%s' '$P' > /tmp/kb.txt && neofs-cli -c /tmp/kb-cli.yaml object put --cid $CID --file /tmp/kb.txt --attributes Content-Type=text/plain 2>&1")
OID=$(grep -oE "OID: [1-9A-HJ-NP-Za-km-z]+" <<<"$OUT" | awk '{print $2}')
[ -n "$OID" ] && pass "object put: $OID (FileName set automatically; passing FileName in --attributes is refused)" || { fail "object put"; tail -3 <<<"$OUT"; }
GOT=$(docker exec aio sh -c "neofs-cli -c /tmp/kb-cli.yaml object get --cid $CID --oid $OID --file /tmp/kb-out.txt >/dev/null 2>&1; cat /tmp/kb-out.txt")
[ "$GOT" = "$P" ] && pass "object get (CLI): payload matches" || fail "object get: '$GOT'"
H=$(curl -s -D - -o /tmp/kb-rest.$$ "$GW/v1/objects/$CID/by_id/$OID"); B=$(cat /tmp/kb-rest.$$); rm -f /tmp/kb-rest.$$
[ "$B" = "$P" ] && pass "REST GET without auth: payload matches, $(grep -i '^content-type' <<<"$H" | tr -d '\r'), $(grep -i '^x-attributes:' <<<"$H" | tr -d '\r')" || fail "REST GET"

echo "== 2. REST gateway v2 auth with a user wallet"
P2="$REPO/scripts/probes/neofs-rest"
(cd "$P2" && npm install --no-audit --no-fund >/dev/null 2>&1)
OUT=$(cd "$P2" && npx tsx rest.ts "$AIO" "$GW" 2>&1); sed 's/^/    /' <<<"$OUT" | cut -c1-200
grep -q "^RESULT OK" <<<"$OUT" && pass "session token (WALLETCONNECT) → user-owned container with eACL; bearer token → upload; GET matches" || fail "REST v2 flow"
grep -q "upload without bearer refused: .*403" <<<"$OUT" && pass "upload without the bearer token refused (403, code 2048 access denied)" || fail "upload without bearer was not refused"
grep -q 'eACL .*"operation":"PUT".*"operation":"DELETE"\|eACL .*"operation":"DELETE".*"operation":"PUT"' <<<"$OUT" && pass "container eACL denies PUT and DELETE to OTHERS (G108)" || fail "eACL is not DENY PUT + DELETE for OTHERS"
grep -q "stranger DELETE refused: 403" <<<"$OUT" && grep -q "object still there: true" <<<"$OUT" && pass "a stranger's DELETE refused (403), object kept" || fail "a stranger's DELETE was not refused"
grep -q '"precision":12' <<<"$OUT" && pass "accounting balance precision 12" || fail "balance precision"

echo "== 3. Public gateways (read-only), fees in 12-decimal GAS"
for g in https://rest.t5.fs.neo.org https://rest.fs.neo.org; do
  J=$(curl -s -m 15 "$g/v1/network-info")
  python3 -c "
import json,sys
d=json.loads(sys.argv[1]); f=lambda k: d[k]/1e12
print(f\"    {sys.argv[2]}: container {f('containerFee')} GAS, named container {f('namedContainerFee')} GAS, storage {f('storagePrice')} GAS/GB/epoch, epoch {d['epochDuration']} blocks, maxObject {d['maxObjectSize']//1048576} MiB, withdrawalFee raw {d['withdrawalFee']}\")" "$J" "$g" 2>/dev/null && pass "network-info $g" || fail "network-info $g"
done

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL CHECKS PASSED"; else echo "RESULT: SOME CHECKS FAILED"; fi
exit "$FAILED"
