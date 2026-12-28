#!/usr/bin/env bash
# neow3j off-chain SDK (3.25.x) against a throwaway single-node NeoGo privnet (no real funds, nothing public):
#   compile templates/n3-java-starter -> build templates/n3-java-sdk-client -> start the privnet from NeoGo's own
#   config -> fund the deployer from the committee (neo-go CLI; neow3j can't sign the multisig in sign())
#   -> client: info (Hash160.toString() has 0x since 3.25.0), deploy (TransactionSubmission.await), hash vs
#   neo-go calc-hash, owner == deployer, balanceOf unknown == 0, mint 10 with stock sign() (HALT + Mint event), balance 10,
#   G80: stock fee estimate with a hash-only signer (refused by NeoGo in every version so far) and with a real account
#   (refused up to 3.25.1, works from 3.25.2), then mint-anynode (signForAnyNode, the real-script fee estimate),
#   non-owner dry run (invokescript with a hash-only signer → FAULT "only owner", no key needed),
#   sign() refuses a FAULTing script, and with allowTransmissionOnFault the FAULT tx is mined and
#   TransactionSubmission.hasHalted() is false.
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one", shipped in the neo-go module),
# passed to the client by path + env var. No keys are created, read or printed.
# Needs: JDK 21 (Homebrew openjdk@21), Gradle, neo-go CLI + module source (recipes/n3-go-contract-setup.md), free port 30333 (metrics port 20901: set PROM_PORT if taken).
# Usage: bash scripts/verify_java_client.sh
#   NEOW3J_VERSION=3.25.1 bash scripts/verify_java_client.sh   test another neow3j SDK version (a -SNAPSHOT adds the
#                                         Sonatype Central snapshots repo). Before 3.25.2 only the G80 fee checks run:
#                                         the template signs with stock sign(), which NeoGo refuses there.
#   PUBLIC_FEES=1 bash scripts/verify_java_client.sh   also run the read-only `fees` command against public TestNet and
#                                         MainNet RPC nodes (NeoGo and C#). Nothing is signed or sent there; only the
#                                         public test wallet's verification script is used, no key is decrypted.
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-java-client.XXXXXX")"
export PATH="$PATH:$HOME/go/bin"
R=http://127.0.0.1:30333
OWN=Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn   # single-sig account in wallet1_solo.json (deployer/owner)
COM=NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP   # 1-of-1 committee multisig in the same wallet (holds NEO/GAS)
FAILED=0; NODE_PID=""
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
rpc() { curl -s -m 5 -X POST "$R" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"; }
stop_node() { stop_pids "$NODE_PID"; NODE_PID=""; }
trap stop_node EXIT
cd "$WORK" || exit 1

echo "== 0. Tools"
if [ -z "${JAVA_HOME:-}" ] && [ -d /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
fi
[ -x "${JAVA_HOME:-/nonexistent}/bin/java" ] || { echo "  ❌ No JDK (brew install openjdk@21)"; exit 1; }
command -v gradle >/dev/null || { echo "  ❌ Gradle not found (brew install gradle)"; exit 1; }
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.125.0}"   # must match the neo-go binary on PATH (G100: 0.124 privnet = Huyao on at 0)
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
if curl -s -m 1 "$R" >/dev/null 2>&1; then echo "  ❌ port 30333 already in use"; exit 1; fi
pass "$("$JAVA_HOME/bin/java" -version 2>&1 | head -1) | $(gradle --version 2>/dev/null | grep -E '^Gradle') | neo-go $(basename "$MOD" | sed 's/.*@//')"
cp "$MOD/.docker/wallets/wallet1_solo.json" "$MOD/.docker/wallets/wallet1.json" "$WORK/" && chmod u+w "$WORK"/*.json
printf 'Path: "%s/wallet1_solo.json"\nPassword: "one"\n' "$WORK" > "$WORK/wc.yml"

echo "== 1. Build"
cp -R "$REPO/templates/n3-java-starter" "$WORK/contract"
( cd "$WORK/contract" && gradle neow3jCompile --no-daemon -q ) >"$WORK/b1.log" 2>&1 && [ -f "$WORK/contract/build/neow3j/MyJavaContract.nef" ] \
  && pass "contract: neow3jCompile ($(grep -Eo "devpack:[0-9.]+" "$WORK/contract/build.gradle"))" || { fail "contract compile"; tail -15 "$WORK/b1.log"; exit 1; }
NEF="$WORK/contract/build/neow3j/MyJavaContract.nef"; MAN="$WORK/contract/build/neow3j/MyJavaContract.manifest.json"
cp -R "$REPO/templates/n3-java-sdk-client" "$WORK/client"
if [ -n "${NEOW3J_VERSION:-}" ]; then
  sed -i '' -e "s#io.neow3j:contract:[0-9A-Za-z.-]*#io.neow3j:contract:$NEOW3J_VERSION#" "$WORK/client/build.gradle"
  case "$NEOW3J_VERSION" in *-SNAPSHOT)
    sed -i '' -e "s#repositories { mavenCentral() }#repositories { mavenCentral(); maven { url = 'https://central.sonatype.com/repository/maven-snapshots/' } }#" "$WORK/client/build.gradle";;
  esac
fi
V="$(grep -Eo "contract:[0-9A-Za-z.-]+" "$WORK/client/build.gradle" | cut -d: -f2)"
# G80 account-signer fix is in neow3j 3.25.2 and later (3.25.2-SNAPSHOT included)
FIXED=0; [ "$(printf '%s\n%s\n' 3.25.2 "${V%-SNAPSHOT}" | sort -V | head -1)" = 3.25.2 ] && FIXED=1
( cd "$WORK/client" && gradle installDist --no-daemon -q ) >"$WORK/b2.log" 2>&1 && [ -x "$WORK/client/build/install/n3-java-client/bin/n3-java-client" ] \
  && pass "client: installDist (contract:$V)" || { fail "client build"; tail -15 "$WORK/b2.log"; exit 1; }
CLI="$WORK/client/build/install/n3-java-client/bin/n3-java-client"
export NEO_RPC="$R" NEO_WALLET="$WORK/wallet1_solo.json" NEO_ACCOUNT="$OWN" NEO_WALLET_PASSWORD=one

echo "== 2. NeoGo privnet"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e 's#- ":30333"#- "127.0.0.1:30333"#' -e 's#- ":20333" #- "127.0.0.1:20333" #' -e "s#- \":20001\"#- \"127.0.0.1:${PROM_PORT:-20901}\"#" \
    "$MOD/config/protocol.privnet.docker.single.yml" > "$WORK/cfg.yml"
neo-go node --config-file "$WORK/cfg.yml" >"$WORK/node.log" 2>&1 &
NODE_PID=$!
for i in $(seq 1 30); do rpc getblockcount '[]' | grep -q result && break; sleep 1; done
rpc getblockcount '[]' | grep -q result && pass "node up on :30333" || { fail "node did not start"; tail -20 "$WORK/node.log"; exit 1; }
neo-go wallet nep17 transfer -r "$R" --wallet-config "$WORK/wc.yml" --from "$COM" --to "$OWN" --token GAS --amount 1000 --force --await >"$WORK/fund.log" 2>&1
grep -q 'VMState:[[:space:]]*HALT' "$WORK/fund.log" && pass "fund deployer 1000 GAS (neo-go CLI, committee multisig)" || { fail "fund"; tail -5 "$WORK/fund.log"; }

echo "== 3. neow3j client"
run() { local log="$1"; shift; "$CLI" "$@" >"$log" 2>&1; local rc=$?; sed 's/^/      /' "$log" | grep -v -E '^\s*$|SLF4J' | head -12; return $rc; }
kv() { grep -Eo "$1=[^ ]+" "$2" | head -1 | cut -d= -f2-; }

run "$WORK/c-fees.log" fees "$OWN"
grep -q "stock-hash-only failed: .*witness hash mismatch" "$WORK/c-fees.log" && pass "G80: stock fee estimate, hash-only signer → refused (witness hash mismatch)" \
  || { grep -q "stock-hash-only ok" "$WORK/c-fees.log" && echo "  ⚠️  hash-only signers work on NeoGo with $V (update G80)" || fail "fees: hash-only"; }
if [ "$FIXED" = 1 ]; then
  grep -q "stock-account ok" "$WORK/c-fees.log" && pass "G80: stock fee estimate, real account → works ($V)" || fail "fees: stock with a real account ($V)"
else
  grep -q "stock-account failed: .*witness hash mismatch" "$WORK/c-fees.log" && pass "G80: stock fee estimate, real account → refused ($V)" || fail "fees: stock with a real account ($V)"
fi
grep -q "anynode ok" "$WORK/c-fees.log" && pass "signForAnyNode fee estimate works" || fail "fees: anynode"

if [ "$FIXED" = 0 ]; then
  echo "  ℹ️  neow3j $V: stock sign() can't estimate fees through NeoGo (G80), so deploy/mint are skipped; use 3.25.2+ or signForAnyNode"
  echo; if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED (fee checks only)"; else echo "RESULT: SOME STEPS FAILED"; fi
  echo "Work folder: $WORK  (safe to delete)"; exit "$FAILED"
fi

run "$WORK/c-info.log" info && grep -q "hash=0x" "$WORK/c-info.log" && pass "info (Hash160.toString() is 0x-prefixed)" || fail "info"

run "$WORK/c-deploy.log" deploy "$NEF" "$MAN"
H="$(kv CONTRACT "$WORK/c-deploy.log")"
[ "$(kv halted "$WORK/c-deploy.log")" = true ] && [ "$(kv exists "$WORK/c-deploy.log")" = true ] && pass "deploy → HALT, contract $H" || fail "deploy"
NG="$(neo-go contract calc-hash -s "$OWN" --in "$NEF" -m "$MAN" 2>&1 | grep -Eo '[0-9a-f]{40}' | head -1)"
[ "0x$NG" = "$H" ] && pass "calcContractHash matches neo-go calc-hash (0x$NG)" || fail "hash mismatch: client $H, neo-go $NG"

run "$WORK/c-owner.log" owner "$H"; [ "$(kv owner "$WORK/c-owner.log")" = "$OWN" ] && pass "owner() == deployer" || fail "owner"
run "$WORK/c-b0.log" balance "$H" "$COM"; [ "$(kv balance "$WORK/c-b0.log")" = 0 ] && pass "balanceOf(unknown) == 0" || fail "balance unknown"

run "$WORK/c-mint.log" mint "$H" "$OWN" 10
[ "$(kv halted "$WORK/c-mint.log")" = true ] && grep -q "event Mint" "$WORK/c-mint.log" && pass "mint 10 with stock sign() ($V) → HALT + Mint event" || fail "mint"
run "$WORK/c-b1.log" balance "$H" "$OWN"; [ "$(kv balance "$WORK/c-b1.log")" = 10 ] && pass "balanceOf(owner) == 10" || fail "balance after mint"

run "$WORK/c-ma.log" mint-anynode "$H" "$OWN" 1
[ "$(kv halted "$WORK/c-ma.log")" = true ] && grep -q "event Mint" "$WORK/c-ma.log" && pass "mint-anynode: signForAnyNode → HALT + Mint event" || fail "mint-anynode"
EXP=11
run "$WORK/c-b1s.log" balance "$H" "$OWN"; [ "$(kv balance "$WORK/c-b1s.log")" = "$EXP" ] && pass "balanceOf(owner) == $EXP" || fail "balance after mint-anynode"

run "$WORK/c-dry.log" dryrun-mint "$H" "$COM" "$COM" 5
grep -q "state=FAULT" "$WORK/c-dry.log" && grep -q "only owner" "$WORK/c-dry.log" && pass "non-owner dry run → FAULT 'only owner' (hash-only signer, no key)" || fail "non-owner dry run"

run "$WORK/c-f1.log" mint "$H" "$OWN" 0; rc=$?
[ $rc -ne 0 ] && grep -q "TransactionConfigurationException" "$WORK/c-f1.log" && grep -q "amount must be positive" "$WORK/c-f1.log" \
  && pass "FAULTing test run → TransactionConfigurationException before anything is sent" || fail "sign() on FAULT (rc $rc)"

run "$WORK/c-f2.log" send-faulting-mint "$H" "$OWN" 0
[ "$(kv halted "$WORK/c-f2.log")" = false ] && grep -q "amount must be positive" "$WORK/c-f2.log" && [ "$(kv height "$WORK/c-f2.log")" != null ] \
  && pass "allowTransmissionOnFault: tx mined, await() returns, hasHalted() == false" || fail "on-chain FAULT handling"
run "$WORK/c-b2.log" balance "$H" "$OWN"; [ "$(kv balance "$WORK/c-b2.log")" = "$EXP" ] && pass "balance unchanged after the FAULT tx" || fail "balance after FAULT"

if [ "${PUBLIC_FEES:-}" = 1 ]; then
  stop_node
  echo "== 4. Public nodes, read-only fee estimates (nothing signed or sent)"
  for url in https://testnet1.neo.coz.io:443 http://seed1t5.neo.org:20332 https://mainnet1.neo.coz.io:443 http://seed1.neo.org:10332; do
    NEO_RPC="$url" run "$WORK/c-pub.log" fees "$OWN" >/dev/null
    echo "    $url: $(grep -Eo 'node=[^ ]+' "$WORK/c-pub.log") $(grep -E '^(stock-hash-only|stock-account|anynode)' "$WORK/c-pub.log" | sed -E 's/(failed: ).*(witness hash mismatch).*/\1\2/; s/ sysfee=[0-9]+//' | tr '\n' ' ')"
    grep -q "anynode ok" "$WORK/c-pub.log" || fail "fees on $url"
    if grep -q "NEO-GO" "$WORK/c-pub.log"; then
      if [ "$FIXED" = 1 ]; then grep -q "stock-account ok" "$WORK/c-pub.log" || fail "stock-account on $url ($V)"
      else grep -q "stock-account failed" "$WORK/c-pub.log" || fail "stock-account on $url ($V)"; fi
      grep -q "stock-hash-only failed" "$WORK/c-pub.log" || echo "  ⚠️  hash-only works on $url (update G80)"
    else
      grep -q "stock-account ok" "$WORK/c-pub.log" && grep -q "stock-hash-only ok" "$WORK/c-pub.log" || fail "stock on C# node $url"
    fi
  done
fi

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
