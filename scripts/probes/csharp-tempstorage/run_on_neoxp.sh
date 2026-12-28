#!/usr/bin/env bash
# C# TemporaryStorage probe (this folder) on a Neo-Express 3.11.3 node (Huyao on): build, deploy,
# put/get/expiry/fees at genesis and MainNet policy, TTL max+1 FAULT (G172), fastfwd expiry (G128).
# Uses ports 51012/51013. Needs the .NET 11 SDK (Neo-Express 3.11.3, G24) or NEOXP=<release binary>.
# Usage: bash scripts/probes/csharp-tempstorage/run_on_neoxp.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/../../node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/../../.." && pwd -P)"
W="$(mktemp -d "${TMPDIR:-/tmp}/neoxp-tempstorage.XXXXXX")"; W="$(cd "$W" && pwd -P)"; cd "$W" || exit 1
if [ -n "${NEOXP:-}" ]; then N="$NEOXP"
else
  dotnet new tool-manifest >/dev/null 2>&1 && dotnet tool install Neo.Express >"$W/tool.log" 2>&1 || { echo "Neo.Express install failed (G24)"; tail -3 "$W/tool.log"; exit 1; }
  printf '#!/bin/sh\ncd "%s" && exec dotnet tool run neoxp -- "$@"\n' "$W" > "$W/neoxp"; chmod +x "$W/neoxp"; N="$W/neoxp"
fi
echo "neoxp $("$N" --version)"
cp -R "$REPO/scripts/probes/csharp-tempstorage" src
( cd src && dotnet build TempProbe/TempProbe.csproj -m:1 >"$W/build.log" 2>&1 ) || { echo "build failed"; tail -5 "$W/build.log"; exit 1; }
NEF="$(find "$W/src/TempProbe" -path '*/bin/sc/*.nef' | head -1)"; echo "nef: $NEF"
"$N" create -o c.neo-express -f >/dev/null
python3 -c 'import json;d=json.load(open("c.neo-express"));n=d["consensus-nodes"][0];n["rpc-port"]=51012;n["tcp-port"]=51013;json.dump(d,open("c.neo-express","w"))'
X=(-i c.neo-express)
"$N" run "${X[@]}" -s 1 >run.log 2>&1 & NODE_PID=$!
trap '"$N" stop "${X[@]}" >/dev/null 2>&1; stop_pids $NODE_PID' EXIT
sleep 8
"$N" wallet create alice "${X[@]}" >/dev/null; "$N" transfer 1000 gas genesis alice "${X[@]}" >/dev/null; sleep 2
"$N" contract deploy "$NEF" alice --gas 0 "${X[@]}" >d.log 2>&1 || { echo "deploy failed"; cat d.log; }
sleep 2; NAME="$(python3 -c 'import json,sys,glob;print(json.load(open(glob.glob(sys.argv[1]+"/*.manifest.json")[0]))["name"])' "$(dirname "$NEF")")"; echo "contract: $NAME"
gas() { local h; h="$(grep -Eo '0x[0-9a-f]{64}' "$1" | tail -1)"; sleep 2; "$N" show transaction "$h" "${X[@]}" | python3 -c 'import sys,json;e=json.load(sys.stdin)["application-log"]["executions"][0];print(e["vmstate"],int(e["gasconsumed"])/1e8,(e.get("exception") or "")[:120])'; }
read1() { "$N" contract run "$NAME" "$@" --results "${X[@]}" 2>&1 | tr -s ' \n' ' ' | cut -c1-200; echo; }
V="$(python3 -c 'print("v"*100)')"
for pol in genesis mainnet; do
  if [ $pol = mainnet ]; then "$N" policy sync MainNet --account genesis "${X[@]}" >/dev/null 2>&1; sleep 2; fi
  echo "== $pol policy"
  echo "  maxTtl: $(read1 maxTtl)"
  "$N" contract run "$NAME" put "k1$pol" "$V" 86400000 -a alice "${X[@]}" >p1.log 2>&1; echo "  put 100 B, 1 day: $(gas p1.log)"
  "$N" contract run "$NAME" put "k2$pol" "$V" 31536000000 -a alice "${X[@]}" >p2.log 2>&1; echo "  put 100 B, 365 days: $(gas p2.log)"
  "$N" contract run "$NAME" putPermanent "k3$pol" "$V" -a alice "${X[@]}" >p3.log 2>&1; echo "  Storage.Put 100 B: $(gas p3.log)"
  "$N" contract run "$NAME" put "k4$pol" "$V" 31536000001 -a alice "${X[@]}" >p4.log 2>&1; rc=$?; echo "  put TTL max+1 ms: neoxp exit $rc, on chain: $(gas p4.log)  (G172: exit 0 despite FAULT)"
  echo "  get k1: $(read1 get "k1$pol")"
done
echo "== expiry"
echo "  expiration(k1mainnet): $(read1 expiration k1mainnet)"
"$N" fastfwd 1 -t 2.00:00:00 "${X[@]}" >/dev/null 2>&1; sleep 3
echo "  after +2 days, get k1mainnet: $(read1 get k1mainnet)"
echo "  after +2 days, get k2mainnet: $(read1 get k2mainnet)"
echo "  findKeys k: $(read1 findKeys k)"
echo "work folder: $W (safe to delete)"
