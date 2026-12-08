#!/usr/bin/env bash
# neow3j off-chain SDK (3.25.x) against a throwaway single-node NeoGo privnet (no real funds, nothing public):
#   compile templates/n3-java-starter -> build templates/n3-java-sdk-client -> start the privnet from NeoGo's own
#   config -> fund the deployer from the committee (neo-go CLI; neow3j can't sign the multisig in sign())
#   -> client: info (Hash160.toString() has 0x since 3.25.0), deploy (TransactionSubmission.await), hash vs
#   neo-go calc-hash, (stock TransactionBuilder.sign() is refused by NeoGo, G80; the client signs via signForAnyNode), owner == deployer, balanceOf unknown == 0, mint 10 (HALT + Mint event), balance 10,
#   non-owner dry run (invokescript with a hash-only signer → FAULT "only owner", no key needed),
#   sign() refuses a FAULTing script, and with allowTransmissionOnFault the FAULT tx is mined and
#   TransactionSubmission.hasHalted() is false.
# Signing uses NeoGo's public privnet test wallet (wallet1_solo.json, password "one", shipped in the neo-go module),
# passed to the client by path + env var. No keys are created, read or printed.
# Needs: JDK 21 (Homebrew openjdk@21), Gradle, neo-go CLI + module source (recipes/n3-go-contract-setup.md), free port 30333.
# Usage: bash scripts/verify_java_client.sh
set -uo pipefail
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
stop_node() { [ -n "$NODE_PID" ] && kill "$NODE_PID" 2>/dev/null; wait "$NODE_PID" 2>/dev/null; NODE_PID=""; }
trap stop_node EXIT
cd "$WORK" || exit 1

echo "== 0. Tools"
if [ -z "${JAVA_HOME:-}" ] && [ -d /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
fi
[ -x "${JAVA_HOME:-/nonexistent}/bin/java" ] || { echo "  ❌ No JDK (brew install openjdk@21)"; exit 1; }
command -v gradle >/dev/null || { echo "  ❌ Gradle not found (brew install gradle)"; exit 1; }
command -v neo-go >/dev/null || { echo "  ❌ neo-go not found"; exit 1; }
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.124.0}"   # must match the neo-go binary on PATH (G100: 0.124 privnet = Huyao on at 0)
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
( cd "$WORK/client" && gradle installDist --no-daemon -q ) >"$WORK/b2.log" 2>&1 && [ -x "$WORK/client/build/install/n3-java-client/bin/n3-java-client" ] \
  && pass "client: installDist ($(grep -Eo "contract:[0-9.]+" "$WORK/client/build.gradle"))" || { fail "client build"; tail -15 "$WORK/b2.log"; exit 1; }
CLI="$WORK/client/build/install/n3-java-client/bin/n3-java-client"
export NEO_RPC="$R" NEO_WALLET="$WORK/wallet1_solo.json" NEO_ACCOUNT="$OWN" NEO_WALLET_PASSWORD=one

echo "== 2. NeoGo privnet"
sed -e "s#/chains/single#$WORK/chain#" -e "s#/wallet1_solo.json#$WORK/wallet1_solo.json#" -e "s#/wallet1.json#$WORK/wallet1.json#" \
    -e 's#node_single:#127.0.0.1:#g' -e 's#Type: "leveldb"#Type: "inmemory"#' \
    -e 's#- ":30333"#- "127.0.0.1:30333"#' -e 's#- ":20333" #- "127.0.0.1:20333" #' -e 's#- ":20001"#- "127.0.0.1:20901"#' \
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

run "$WORK/c-bf.log" builder-fee "$OWN"
grep -q "witness hash mismatch" "$WORK/c-bf.log" && pass "G80: stock TransactionBuilder fee estimate refused by NeoGo (witness hash mismatch)" \
  || { grep -q "builder-fee ok" "$WORK/c-bf.log" && echo "  ⚠️  G80 no longer reproduces: stock builder works on this NeoGo (update G80)" || fail "builder-fee"; }

run "$WORK/c-info.log" info && grep -q "hash=0x" "$WORK/c-info.log" && pass "info (Hash160.toString() is 0x-prefixed)" || fail "info"

run "$WORK/c-deploy.log" deploy "$NEF" "$MAN"
H="$(kv CONTRACT "$WORK/c-deploy.log")"
[ "$(kv halted "$WORK/c-deploy.log")" = true ] && [ "$(kv exists "$WORK/c-deploy.log")" = true ] && pass "deploy → HALT, contract $H" || fail "deploy"
NG="$(neo-go contract calc-hash -s "$OWN" --in "$NEF" -m "$MAN" 2>&1 | grep -Eo '[0-9a-f]{40}' | head -1)"
[ "0x$NG" = "$H" ] && pass "calcContractHash matches neo-go calc-hash (0x$NG)" || fail "hash mismatch: client $H, neo-go $NG"

run "$WORK/c-owner.log" owner "$H"; [ "$(kv owner "$WORK/c-owner.log")" = "$OWN" ] && pass "owner() == deployer" || fail "owner"
run "$WORK/c-b0.log" balance "$H" "$COM"; [ "$(kv balance "$WORK/c-b0.log")" = 0 ] && pass "balanceOf(unknown) == 0" || fail "balance unknown"

run "$WORK/c-mint.log" mint "$H" "$OWN" 10
[ "$(kv halted "$WORK/c-mint.log")" = true ] && grep -q "event Mint" "$WORK/c-mint.log" && pass "mint 10 → HALT + Mint event" || fail "mint"
run "$WORK/c-b1.log" balance "$H" "$OWN"; [ "$(kv balance "$WORK/c-b1.log")" = 10 ] && pass "balanceOf(owner) == 10" || fail "balance after mint"

run "$WORK/c-dry.log" dryrun-mint "$H" "$COM" "$COM" 5
grep -q "state=FAULT" "$WORK/c-dry.log" && grep -q "only owner" "$WORK/c-dry.log" && pass "non-owner dry run → FAULT 'only owner' (hash-only signer, no key)" || fail "non-owner dry run"

run "$WORK/c-f1.log" mint "$H" "$OWN" 0; rc=$?
[ $rc -ne 0 ] && grep -q "TransactionConfigurationException" "$WORK/c-f1.log" && grep -q "amount must be positive" "$WORK/c-f1.log" \
  && pass "FAULTing test run → TransactionConfigurationException before anything is sent" || fail "sign() on FAULT (rc $rc)"

run "$WORK/c-f2.log" send-faulting-mint "$H" "$OWN" 0
[ "$(kv halted "$WORK/c-f2.log")" = false ] && grep -q "amount must be positive" "$WORK/c-f2.log" && [ "$(kv height "$WORK/c-f2.log")" != null ] \
  && pass "allowTransmissionOnFault: tx mined, await() returns, hasHalted() == false" || fail "on-chain FAULT handling"
run "$WORK/c-b2.log" balance "$H" "$OWN"; [ "$(kv balance "$WORK/c-b2.log")" = 10 ] && pass "balance unchanged after the FAULT tx" || fail "balance after FAULT"

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
