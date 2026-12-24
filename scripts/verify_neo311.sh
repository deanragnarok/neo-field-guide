#!/usr/bin/env bash
# Neo 3.11 (Huyao) on a real C# node: single-node neo-cli privnets, driven with the neo-go CLI.
#   Builds neo-cli + DBFTPlugin/RpcServer/ApplicationLogs twice (cached in $CACHE):
#     v310 = neo-node tag v3.10.2 (Neo 3.10.2)
#     v311 = neo-node @ $NODE_REF (default: the v3.11.6 release tag) with the Neo package set to $NEO311 (NuGet)
#   Then runs three chains with the same genesis, policy and transactions:
#     v310      Neo 3.10.2, every hardfork at 0 (HF_Huyao is an empty placeholder there, G69)
#     v311-off  Neo 3.11.x, HF_Huyao at height 100000000 (the rules before Huyao)
#     v311-on   Neo 3.11.x, HF_Huyao at 0 (what MainNet and TestNet run)
#   Each chain: fund deployer from the committee, deploy templates/n3-go-starter, mint, GAS transfer,
#   read-only probes (StdLib.strLen, natives list, Policy.activateHardfork), all gas recorded.
#   Plus: v311 refuses HF_Iara in config (G69).
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one", shipped in the
# neo-go module): its key is the single validator. No keys are created, read or printed.
# Needs: .NET SDK (10 or 11; runs with DOTNET_ROLL_FORWARD=Major on 11), Go + neo-go CLI, python3,
#        internet for the first build (NuGet). Free ports 10331/10332 (or set RPC_PORT; P2P = RPC_PORT - 1).
# Usage: bash scripts/verify_neo311.sh [v310 v311-off v311-on iara]   (default: all)
#   NEO311_BIN=release: use the official neo-cli v3.11.6 osx-arm64 release binary + plugin zips for the v311
#   chains instead of a source build (self-contained, no .NET runtime needed; G86 (3) still applies).
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo311.XXXXXX")"
CACHE="${NEO311_CACHE:-${TMPDIR:-/tmp}/neo311-cache}"
NODE_REF="${NODE_REF:-8183b51}"     # neo-node tag v3.11.6 (2026-12-22); v3.11.3: NODE_REF=832f61d NEO311=3.11.3 and its own NEO311_CACHE
NEO311="${NEO311:-3.11.6}"
NEO311_BIN="${NEO311_BIN:-source}"   # source | release
export PATH="$PATH:$HOME/go/bin" DOTNET_ROLL_FORWARD=Major DOTNET_CLI_TELEMETRY_OPTOUT=1
if [ $# -eq 0 ]; then VARIANTS=(v310 v311-off v311-on iara); else VARIANTS=("$@"); fi
RPC_PORT="${RPC_PORT:-10332}"; R=http://127.0.0.1:$RPC_PORT   # P2P: RPC_PORT - 1
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet
PUB=02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2
STDLIB=0xacce6fd80d44e1796aa0c2c625e9e4e0ce39efc0
POLICY=0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b
GASH=0xd2a4cff31913016155e38e474a2c06d08be276cf
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":$RANDOM,\"method\":\"$1\",\"params\":$2}"; }
stop_node() {  # neo-cli --background ignores SIGTERM (keeps producing blocks), so escalate to SIGKILL
  [ -z "$NODE_PID" ] && return
  kill "$NODE_PID" 2>/dev/null
  for _ in 1 2 3 4 5; do kill -0 "$NODE_PID" 2>/dev/null || break; sleep 1; done
  kill -9 "$NODE_PID" 2>/dev/null; wait "$NODE_PID" 2>/dev/null; NODE_PID=""
}
trap stop_node EXIT
vmstate() { grep -Eo 'VMState:[[:space:]]+[A-Z]+' "$1" | awk '{print $2}'; }
txof() { grep -Eo '^Sent invocation transaction [0-9a-f]{64}|^Transaction: [0-9a-f]{64}|[0-9a-f]{64}$' "$1" | grep -Eo '[0-9a-f]{64}' | head -1; }
cd "$WORK" || exit 1

echo "== 0. Tools and builds"
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
command -v dotnet >/dev/null || { echo "  ❌ dotnet not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"   # NEOGO_MOD=v0.123.0 + that binary first on PATH for the old client
[ -f "$MOD/.docker/wallets/wallet1_solo.json" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port $RPC_PORT already in use (set RPC_PORT)"; exit 1; fi
cp "$MOD/.docker/wallets/wallet1_solo.json" "$WORK/wallet.json" && chmod u+w "$WORK/wallet.json"
printf 'Path: "%s/wallet.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"
echo "    dotnet $(dotnet --version), neo-go module $(basename "$MOD")"

build() {  # name git-ref neo-package-version(or "")
  local out="$CACHE/$1" src="$CACHE/src-$1"
  # Reuse the cache only if it was built from the same commit (plugins-ok starts "neo-node <short hash>").
  if [ -f "$out/cli/neo-cli.dll" ] && [ -f "$out/plugins-ok" ]; then
    local want; want="$(git -C "$src" rev-parse --short "$2^{commit}" 2>/dev/null)"
    [ -n "$want" ] && grep -q "^neo-node $want " "$out/plugins-ok" && { echo "    $1: cached ($(cat "$out/plugins-ok"))"; return 0; }
    echo "    $1: cache is $(cat "$out/plugins-ok"), want $2: rebuilding"
  fi
  rm -rf "$out" "$src" && mkdir -p "$out"
  git clone -q https://github.com/neo-project/neo-node "$src" && git -C "$src" checkout -q "$2" || return 1
  if [ -n "$3" ]; then
    sed -i '' -E "s#Include=\"Neo\" Version=\"[^\"]+\"#Include=\"Neo\" Version=\"$3\"#" "$src/src/Neo.CLI/Neo.CLI.csproj" "$src/plugins/Directory.Build.props"
  fi
  dotnet publish "$src/src/Neo.CLI" -c Release -o "$out/cli" >"$out/build.log" 2>&1 || { tail -20 "$out/build.log"; return 1; }
  # G86: the publish output lacks System.ServiceProcess.ServiceController.dll (the SDK treats it as part of the
  # ASP.NET Core framework, whose macOS runtime doesn't ship it), so neo-cli dies at startup. Copy it from the
  # NuGet cache and drop deps.json so the host loads every DLL in the folder.
  local scdll; scdll="$(ls "$HOME"/.nuget/packages/system.serviceprocess.servicecontroller/*/lib/net10.0/System.ServiceProcess.ServiceController.dll 2>/dev/null | tail -1)"
  [ -n "$scdll" ] && cp "$scdll" "$out/cli/" && mv "$out/cli/neo-cli.deps.json" "$out/cli/neo-cli.deps.json.off" || { echo "    ServiceController.dll not found"; return 1; }
  for p in DBFTPlugin RpcServer ApplicationLogs; do
    dotnet build "$src/plugins/$p" -c Release -o "$out/b-$p" >>"$out/build.log" 2>&1 || { tail -20 "$out/build.log"; return 1; }
    mkdir -p "$out/cli/Plugins/$p" && cp "$out/b-$p/$p.dll" "$out/b-$p/$p.json" "$out/cli/Plugins/$p/"
  done
  echo "neo-node $(git -C "$src" log -1 --format='%h %cs'), Neo $(grep -Eo 'Include="Neo" Version="[^"]+"' "$src/src/Neo.CLI/Neo.CLI.csproj" | cut -d'"' -f4)" > "$out/plugins-ok"
  echo "    $1: built ($(cat "$out/plugins-ok"))"
}
build v310 01afd3b 3.10.2 && pass "neo-cli v3.10.2 built (release branch 01afd3b; the tag 03174d5 pins a vanished CI package)" || { fail "build v3.10.2"; exit 1; }
fetch_release() {  # name: official v3.11.6 osx-arm64 binary + plugin zips, checked against the SHA-256s GitHub lists (2026-12-24)
  local out="$CACHE/$1"
  [ -x "$out/cli/neo-cli" ] && [ -f "$out/plugins-ok" ] && { echo "    $1: cached ($(cat "$out/plugins-ok"))"; return 0; }
  [ "$(uname -sm)" = "Darwin arm64" ] || { echo "    release binary option is for macOS arm64 only"; return 1; }
  rm -rf "$out" && mkdir -p "$out/dl" "$out/cli"
  local b=https://github.com/neo-project/neo-node/releases/download/v3.11.6 f
  while read -r sum f; do
    curl -sfL -o "$out/dl/$f" "$b/$f" || { echo "    download $f failed"; return 1; }
    [ "$(shasum -a 256 "$out/dl/$f" | cut -d' ' -f1)" = "$sum" ] || { echo "    $f: SHA-256 mismatch"; return 1; }
  done <<'SUMS'
3ec5772147389bb3c29449a08eaa9eefcb7ec1f2925db06452856f27320ef180 neo-cli.v3.11.6-osx-arm64.tar.gz
74c148d1cbb5436005c02c9f94b4f32dce45b03362413d5fdd7b301454bc83bc DBFTPlugin.zip
a75494cd73961ef720197cff20f0a9f929524baeb43db46216cf3c1e2631a3db RpcServer.zip
ab7687b7f3e64bc2f6468027627aa6e8193f5ba6ea8b0ed6b0bd501b27998883 ApplicationLogs.zip
SUMS
  tar -xzf "$out/dl/neo-cli.v3.11.6-osx-arm64.tar.gz" -C "$out/dl" && cp -R "$out/dl/neo-cli-v3.11.6/." "$out/cli/" || return 1
  for f in DBFTPlugin RpcServer ApplicationLogs; do unzip -q -o "$out/dl/$f.zip" -d "$out/cli" || return 1; done  # zips hold Plugins/<Name>/
  echo "neo-cli v3.11.6 release binary (osx-arm64), Neo 3.11.6" > "$out/plugins-ok"
  echo "    $1: downloaded ($(cat "$out/plugins-ok"))"
}
if [ "$NEO311_BIN" = release ]; then
  B311=v311rel; fetch_release v311rel && pass "official neo-cli v3.11.6 osx-arm64 release binary + plugins (SHA-256 checked)" || { fail "release binary"; exit 1; }
else
  B311=v311; build v311 "$NODE_REF" "$NEO311" && pass "neo-cli @ $NODE_REF + Neo $NEO311 built" || { fail "build v311"; exit 1; }
fi

echo "== 1. Compile Go starter"
cp -R "$REPO/templates/n3-go-starter" "$WORK/go"
( cd "$WORK/go" && neo-go contract compile -i mycontract.go -c mycontract.yml -o "$WORK/c.nef" -m "$WORK/c.manifest.json" ) >"$WORK/compile.log" 2>&1 \
  && pass "compiled ($(wc -c <"$WORK/c.nef" | tr -d ' ') byte NEF)" || { fail "compile"; tail "$WORK/compile.log"; exit 1; }

mknode() {  # variant build huyao-height extra-hardfork-json
  local d="$WORK/node-$1"
  cp -R "$CACHE/$2/cli" "$d"
  # Privnet RPC: bind locally, sessions on, generous gas for test invokes.
  python3 - "$d" "$RPC_PORT" <<'PY'
import json,sys
p=sys.argv[1]+"/Plugins/RpcServer/RpcServer.json"; c=json.load(open(p))
s=c["PluginConfiguration"]["Servers"][0]; s.update({"Port":int(sys.argv[2]),"SessionEnabled":True,"MaxGasInvoke":200,"MaxFee":20})
c["PluginConfiguration"]["Servers"]=[s]; json.dump(c,open(p,"w"),indent=1)
p=sys.argv[1]+"/Plugins/ApplicationLogs/ApplicationLogs.json"; c=json.load(open(p))
c["PluginConfiguration"]["Path"]=sys.argv[1]+"/AppLogs_{0}"; json.dump(c,open(p,"w"),indent=1)
PY
  cat >"$d/config.json" <<EOF
{
  "ApplicationConfiguration": {
    "Logger": { "Path": "Logs", "ConsoleOutput": true, "Active": true },
    "Storage": { "Engine": "MemoryStore", "Path": "Data_{0}" },
    "P2P": { "Port": $((RPC_PORT - 1)), "EnableCompression": true, "MinDesiredConnections": 0, "MaxConnections": 10, "MaxKnownHashes": 1000, "MaxConnectionsPerAddress": 3 },
    "UnlockWallet": { "Path": "$WORK/wallet.json", "Password": "one", "IsActive": true },
    "Contracts": { "NeoNameService": "0x50ac1c37690cc2cfc594472833cf57505d5f46de" },
    "Plugins": { "DownloadUrl": "https://127.0.0.1:1/none" }
  },
  "ProtocolConfiguration": {
    "Network": 56753, "AddressVersion": 53, "MillisecondsPerBlock": 1000,
    "MaxTransactionsPerBlock": 512, "MemoryPoolMaxTransactions": 50000, "MaxTraceableBlocks": 2102400,
    "Hardforks": { "HF_Aspidochelone": 0, "HF_Basilisk": 0, "HF_Cockatrice": 0, "HF_Domovoi": 0, "HF_Echidna": 0,
                   "HF_Faun": 0, "HF_Gorgon": 0, "HF_Huyao": $3 $4 },
    "InitialGasDistribution": 5200000000000000, "ValidatorsCount": 1,
    "StandbyCommittee": [ "$PUB" ], "SeedList": []
  }
}
EOF
}
launch() {  # variant: source builds are neo-cli.dll (needs dotnet), the release is a single-file ./neo-cli
  cd "$WORK/node-$1" || return 1
  if [ -f neo-cli.dll ]; then exec dotnet neo-cli.dll --background </dev/null; else exec ./neo-cli --background </dev/null; fi
}
start_node() {  # variant
  # --background: no console loop (the console needs a TTY; redirected stdin throws in ReadKey).
  launch "$1" >"$WORK/node-$1.log" 2>&1 &
  NODE_PID=$!
  for _ in $(seq 1 60); do
    h="$(rpc getblockcount '[]' | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"])' 2>/dev/null)"
    [ -n "$h" ] && [ "$h" -ge 3 ] && return 0
    kill -0 "$NODE_PID" 2>/dev/null || return 1
    sleep 1
  done
  return 1
}
gas_of() {  # txhash -> "sysfee netfee gasconsumed vmstate"
  local t
  for _ in $(seq 1 20); do
    t="$(rpc getapplicationlog "[\"$1\"]")"
    echo "$t" | grep -q '"executions"' && break; sleep 1
  done
  python3 -c "
import json,sys
a=json.loads(sys.argv[1])['result']['executions'][0]; t=json.loads(sys.argv[2])['result']
print(int(t['sysfee'])/1e8, int(t['netfee'])/1e8, int(a['gasconsumed'])/1e8, a['vmstate'])" "$t" "$(rpc getrawtransaction "[\"$1\",true]")"
}
testinv() {  # hash method args... -> "state gasconsumed stack-json"
  neo-go contract testinvokefunction -r "$R" "$@" 2>&1 | python3 -c "
import json,sys
raw=sys.stdin.read()
try: r=json.loads(raw)
except Exception as e: print('ERROR', 0, raw.strip().replace(chr(10),' ')[:200]); sys.exit()
print(r['state'], int(r['gasconsumed'])/1e8, json.dumps(r['stack']), (r.get('exception') or '').replace(' ','_')[:120])"
}

res() { printf '%s|%s|%s\n' "$1" "$2" "$3" >>"$WORK/results"; }
run_variant() {  # variant build huyao
  local V="$1"
  echo "== 2. Chain $V ($(cat "$CACHE/$2/plugins-ok"), HF_Huyao=$3)"
  mknode "$V" "$2" "$3" ""
  start_node "$V" && pass "node up, blocks being produced" || { fail "node did not start"; tail -30 "$WORK/node-$V.log"; return; }
  local ver; ver="$(rpc getversion '[]')"
  echo "    $(echo "$ver" | python3 -c 'import json,sys;r=json.load(sys.stdin)["result"];print(r["useragent"],"hardforks:",",".join(h["name"]+"@"+str(h["blockheight"]) for h in r["protocol"]["hardforks"]))')"
  res "$V" natives "$(rpc getnativecontracts '[]' | python3 -c 'import json,sys;print(",".join(c["manifest"]["name"] for c in json.load(sys.stdin)["result"]))')"
  echo "    natives: $(grep "^$V|natives|" "$WORK/results" | cut -d"|" -f3)"

  # GAS.transfer via invokefunction: `neo-go wallet nep17 transfer` needs getnep17balances (TokensTracker plugin)
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$COM" --force --await "$GASH" transfer "$COM" "$OWN" 100000000000 any -- "$COM:CalledByEntry" >"$WORK/fund-$V.log" 2>&1
  [ "$(vmstate "$WORK/fund-$V.log")" = HALT ] && pass "fund deployer 1000 GAS from committee (neo-go client → C# node)" || { fail "fund"; tail -5 "$WORK/fund-$V.log"; return; }
  res "$V" fund "$(gas_of "$(txof "$WORK/fund-$V.log")")"

  neo-go contract deploy -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" -i "$WORK/c.nef" -m "$WORK/c.manifest.json" --force --await >"$WORK/deploy-$V.log" 2>&1
  if [ "$(vmstate "$WORK/deploy-$V.log")" = HALT ]; then
    H="$(grep -Eo 'Contract: [0-9a-f]{40}' "$WORK/deploy-$V.log" | awk '{print $2}')"; pass "deploy Go starter ($H)"
    res "$V" deploy "$(gas_of "$(txof "$WORK/deploy-$V.log")")"
  else fail "deploy"; tail -5 "$WORK/deploy-$V.log"; return; fi

  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --await "$H" mint "$OWN" 1000 -- "$OWN:CalledByEntry" >"$WORK/mint-$V.log" 2>&1
  [ "$(vmstate "$WORK/mint-$V.log")" = HALT ] && pass "mint" || { fail "mint"; tail -5 "$WORK/mint-$V.log"; }
  res "$V" mint "$(gas_of "$(txof "$WORK/mint-$V.log")")"

  # GAS.transfer via invokefunction: `neo-go wallet nep17 transfer` needs getnep17balances (TokensTracker plugin)
  neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$OWN" --force --await "$GASH" transfer "$OWN" "$COM" 100000000 any -- "$OWN:CalledByEntry" >"$WORK/xfer-$V.log" 2>&1
  [ "$(vmstate "$WORK/xfer-$V.log")" = HALT ] && pass "GAS transfer" || { fail "GAS transfer"; tail -5 "$WORK/xfer-$V.log"; }
  res "$V" xfer "$(gas_of "$(txof "$WORK/xfer-$V.log")")"

  res "$V" bal "$(testinv "$H" balanceOf "$OWN")"
  res "$V" owner "$(testinv "$H" owner)"
  res "$V" gasbal "$(testinv "$GASH" balanceOf "$OWN")"
  res "$V" strlen1 "$(testinv "$STDLIB" strLen "string:$(printf 'e\xcc\x81')")"            # e + U+0301: 1 grapheme, 2 code points
  res "$V" strlen2 "$(testinv "$STDLIB" strLen "string:$(printf '\xf0\x9f\x87\xa6\xf0\x9f\x87\xba')")"  # flag AU: 1 grapheme, 2 code points, 4 UTF-16 units
  res "$V" strlen3 "$(testinv "$STDLIB" strLen "string:$(printf '\xf0\x9f\xa6\x80')")"    # U+1F980: 1 grapheme, 1 code point, 2 UTF-16 units
  res "$V" activate "$(testinv "$POLICY" activateHardfork 'string:Iara' 100)"
  res "$V" feefactor "$(testinv "$POLICY" getExecFeeFactor)"
  res "$V" storageprice "$(testinv "$POLICY" getStoragePrice)"
  res "$V" tmpttl "$(testinv "$POLICY" getTemporaryStorageMaxTTL)"
  if [ "$V" = v311-on ]; then  # G69: post-Huyao forks are activated on chain by the committee
    neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$COM" --force --await "$POLICY" activateHardfork string:Huyao 5 -- "$COM:CalledByEntry" >"$WORK/act-huyao.log" 2>&1
    grep -q "must be activated via ProtocolSettings" "$WORK/act-huyao.log" && pass "committee activateHardfork(\"Huyao\") refused: config-managed" || { fail "Huyao via Policy not refused as expected"; tail -3 "$WORK/act-huyao.log"; }
    neo-go contract invokefunction -r "$R" --wallet-config "$WORK/wc.yml" -a "$COM" --force --await "$POLICY" activateHardfork string:Iara 5 -- "$COM:CalledByEntry" >"$WORK/act-iara.log" 2>&1
    if [ "$(vmstate "$WORK/act-iara.log")" = HALT ]; then
      local th; th="$(rpc gettransactionheight "[\"$(txof "$WORK/act-iara.log")\"]" | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"])')"
      pass "committee activateHardfork(\"Iara\", 5) HALT in block $th ($(gas_of "$(txof "$WORK/act-iara.log")" | awk '{print "sysfee",$1}'))"
      for _ in $(seq 1 15); do [ "$(rpc getblockcount '[]' | python3 -c 'import json,sys;print(json.load(sys.stdin)["result"])')" -gt $((th + 6)) ] && break; sleep 1; done
      echo "    getversion after: $(rpc getversion '[]' | python3 -c 'import json,sys;r=json.load(sys.stdin)["result"];print(",".join(h["name"]+"@"+str(h["blockheight"]) for h in r["protocol"]["hardforks"]))')"
      res "$V" iara "$(testinv "$POLICY" getHardforkActivationHeight string:Iara)"
      echo "    node log: $(grep -i "iara" "$WORK/node-$V.log" | tail -2 | tr '\n' ' ' | cut -c1-300)"
    else fail "activateHardfork(Iara) as committee"; tail -5 "$WORK/act-iara.log"; fi
  fi
  stop_node
}

for V in "${VARIANTS[@]}"; do
  case "$V" in
    v310)     run_variant v310 v310 0 ;;
    v311-off) run_variant v311-off "$B311" 100000000 ;;
    v311-on)  run_variant v311-on "$B311" 0 ;;
    iara)
      echo "== 3. Neo $NEO311 with HF_Iara in config.json (G69: must be refused)"
      mknode iara "$B311" 0 ', "HF_Iara": 0'
      launch iara >"$WORK/node-iara.log" 2>&1 &
      NODE_PID=$!; sleep 8
      if grep -q "cannot be configured" "$WORK/node-iara.log"; then
        pass "refused: $(grep -Eo "Hardfork[^\"]*cannot be configured[^.\"]*" "$WORK/node-iara.log" | head -1)"
      else fail "HF_Iara accepted or other error"; tail -8 "$WORK/node-iara.log"; fi
      stop_node ;;
    *) echo "unknown variant $V"; exit 1 ;;
  esac
done

echo "== 4. Results (sysfee netfee gasconsumed state | test invokes: state gas stack exception)"
for k in fund deploy mint xfer bal owner gasbal strlen1 strlen2 strlen3 activate iara feefactor storageprice tmpttl natives; do
  for V in v310 v311-off v311-on; do
    r="$(grep "^$V|$k|" "$WORK/results" 2>/dev/null | cut -d"|" -f3)"; [ -n "$r" ] && printf "  %-12s %-9s %s\n" "$k" "$V" "$r"
  done
done
echo "  work dir: $WORK"
[ "$FAILED" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
