#!/usr/bin/env bash
# Does a caught THROW cost the same GAS on every N3 node after HF_Huyao? Runs the scripts in
# scripts/probes/throw-price/scripts.txt (TRY/CATCH/FINALLY, a SETITEM error, GasLeft after a catch) on:
#   A. Neo core 3.11.3 (NuGet, the version in neo-cli 3.11.3),
#   B. Neo core NEO_TAG (default v3.11.6) built from source (its NuGet 3.11.5 package doesn't restore: dependencies missing),
#   C. a NeoGo node NEOGO_OLD (default v0.124.0) and D. NEOGO_NEW (default v0.125.0), each an in-memory
#      single-node privnet, `invokescript`. Both are built with `go install` into the work folder.
# Each with Huyao on from block 0, and A/B also with Huyao off. Then runs the "catch" script on A with exactly B's
# figure as the GAS limit (what a transaction gets when its system fee comes from B's estimate).
# EXTRA_SCRIPTS=<file> adds scripts of your own (same format as scripts.txt); each whose price differs gets the limit check too.
# Local only: nothing signed, nothing sent anywhere. Needs .NET 10 SDK, go, git, python3.
# Ports: PORT (default 21433) P2P, +2 RPC, +3 Prometheus for C; the same +10 for D.   Usage: bash scripts/verify_throw_price.sh
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/node_guard.sh"   # stop_pids; warns about forgotten nodes
HERE="$(cd "$(dirname "$0")" && pwd)"; PROBE="$HERE/probes/throw-price"
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/throw-price.XXXXXX")}"; mkdir -p "$WORK"
WORK="$(cd "$WORK" && pwd -P)"   # /tmp is a symlink on macOS; the core source build fails (CS1591) through it
NEO_TAG="${NEO_TAG:-v3.11.6}"; NEO_SRC="${NEO_SRC:-$HOME/neo-work/src/neo}"; PORT="${PORT:-21433}"
export PATH="$PATH:$HOME/go/bin" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
NEOGO_OLD="${NEOGO_OLD:-v0.124.0}"; NEOGO_NEW="${NEOGO_NEW:-v0.125.0}"
FAILED=0; NODES=()
cat "$PROBE/scripts.txt" ${EXTRA_SCRIPTS:+"$EXTRA_SCRIPTS"} >"$WORK/scripts.txt" || exit 1
pass() { printf "  ✅ %s\n" "$1"; }; fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
cleanup() { stop_pids ${NODES[@]+"${NODES[@]}"}
  [ -d "$WORK/neo-src" ] && git -C "$NEO_SRC" worktree remove --force "$WORK/neo-src" 2>/dev/null; rm -rf "$WORK"/a/bin "$WORK"/a/obj "$WORK"/b/bin "$WORK"/b/obj; }
trap cleanup EXIT
echo "work: $WORK"

echo "== 0. Builds"
[ -d "$NEO_SRC/.git" ] || git clone -q https://github.com/neo-project/neo "$NEO_SRC" || { echo "  ❌ clone failed"; exit 1; }
git -C "$NEO_SRC" fetch -q --tags origin 2>/dev/null
rm -rf "$WORK/neo-src"; git -C "$NEO_SRC" worktree prune; git -C "$NEO_SRC" worktree add -q --detach "$WORK/neo-src" "$NEO_TAG" \
  || { echo "  ❌ tag $NEO_TAG not found in $NEO_SRC"; exit 1; }
for d in a b; do mkdir -p "$WORK/$d"; cp "$PROBE"/Program.cs "$PROBE"/throw-price.csproj "$WORK/scripts.txt" "$WORK/$d/"; done
( cd "$WORK/a" && dotnet build -c Release -p:NeoVersion=3.11.3 ) >"$WORK/build-a.log" 2>&1 & PA=$!
( cd "$WORK/b" && dotnet build -c Release -p:NeoSrc="$WORK/neo-src" ) >"$WORK/build-b.log" 2>&1 & PB=$!
( for v in "$NEOGO_OLD" "$NEOGO_NEW"; do GOBIN="$WORK/neogo-$v" go install "github.com/nspcc-dev/neo-go/cli@$v" || exit 1; done ) >"$WORK/build-go.log" 2>&1 & PG=$!
wait $PA && pass "A: Neo 3.11.3 (NuGet)" || { fail "A build"; tail "$WORK/build-a.log"; }
wait $PB && pass "B: Neo $NEO_TAG (source)" || { fail "B build"; tail "$WORK/build-b.log"; }
wait $PG && pass "C, D: NeoGo $NEOGO_OLD, $NEOGO_NEW" || { fail "NeoGo build"; tail "$WORK/build-go.log"; }
[ $FAILED -eq 0 ] || exit 1
run() { ( cd "$WORK/$1" && dotnet bin/Release/net10.0/throw-price.dll "${@:2}" ); }
for d in a b; do for m in pre huyao; do run $d $m >"$WORK/$d-$m.txt" 2>"$WORK/$d-$m.err" || { fail "$d $m run"; cat "$WORK/$d-$m.err"; }; done; done

echo "== 1. NeoGo nodes (Huyao at 0)"
neogo() {  # version port output-file
local MOD P="$2" D="$WORK/node-$1"; MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@$1"; mkdir -p "$D"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { fail "neo-go $1 module source not in GOMODCACHE"; return; }
for p in 0 2 3; do nc -z 127.0.0.1 $((P + p)) 2>/dev/null && { fail "port $((P + p)) in use (set PORT)"; return; }; done
for w in wallet1_solo wallet1 notary_wallet; do cp "$MOD/.docker/wallets/$w.json" "$D/" 2>/dev/null; done; chmod u+w "$D"/*.json
sed -e "s#\"/wallet1_solo.json#\"$D/wallet1_solo.json#" -e "s#\"/wallet1.json#\"$D/wallet1.json#" -e "s#\"/notary_wallet.json#\"$D/notary_wallet.json#" \
    -e 's#Type: "leveldb"#Type: "inmemory"#' -e "s#- node_single:20333#- 127.0.0.1:$P#" -e "s#- \":20333\"#- \"127.0.0.1:$P\"#" \
    -e "s#- \":30333\"#- \"127.0.0.1:$((P + 2))\"#" -e "s#- \":20001\"#- \"127.0.0.1:$((P + 3))\"#" -e 's#- ":20011"#- "127.0.0.1:1"#' \
    "$MOD/config/protocol.privnet.docker.single.yml" >"$D/neogo.yml"
"$WORK/neogo-$1/cli" node --config-file "$D/neogo.yml" >"$D/neogo.log" 2>&1 & NODES+=($!)
python3 - "$WORK/scripts.txt" "http://127.0.0.1:$((P + 2))" >"$3" <<'PY' || { fail "NeoGo $1 invokescript"; tail "$D/neogo.log"; }
import base64, json, sys, time, urllib.request
src, url = sys.argv[1:]
def rpc(m, p):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": p}).encode(), {"content-type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=5))["result"]
for _ in range(60):
    try: v = rpc("getversion", []); break
    except Exception: time.sleep(0.5)
forks = [h["name"] for h in v["protocol"]["hardforks"]]
assert forks[-1] == "Huyao", forks
print("# NeoGo", v["useragent"], "forks", ",".join(forks), file=sys.stderr)
for line in open(src):
    if not line.strip() or line.startswith("#"): continue
    name, hexs = line.split(" ", 1)
    r = rpc("invokescript", [base64.b64encode(bytes.fromhex(hexs.replace(" ", "").strip())).decode()])
    top = r["stack"][0]["value"] if r["state"] == "HALT" and r["stack"] and r["stack"][0]["type"] == "Integer" else "-"
    print(name, r["state"], r["gasconsumed"], top, r.get("exception") or "")
PY
}
neogo "$NEOGO_OLD" "$PORT" "$WORK/c-huyao.txt"
neogo "$NEOGO_NEW" "$((PORT + 10))" "$WORK/d-huyao.txt"

echo "== 2. Compare (name state gas top-of-stack; A = 3.11.3, B = $NEO_TAG, C = NeoGo $NEOGO_OLD, D = NeoGo $NEOGO_NEW)"
python3 - "$WORK" "$NEO_TAG" <<'PY'
import sys
w, tag = sys.argv[1:]
def load(f):
    return {l.split()[0]: l.split()[1:4] for l in open(f"{w}/{f}.txt") if l.strip()}
a0, b0, a1, b1, c1, d1 = (load(f) for f in ("a-pre", "b-pre", "a-huyao", "b-huyao", "c-huyao", "d-huyao"))
bad = 0
print(f"  {'script':20} {'pre A':>14} {'pre B':>14} | {'Huyao A':>14} {'Huyao B':>14} {'Huyao C':>14} {'Huyao D':>14}")
for n in a1:
    f = lambda d: "/".join(d.get(n, ["?"])[:2])
    print(f"  {n:20} {f(a0):>14} {f(b0):>14} | {f(a1):>14} {f(b1):>14} {f(c1):>14} {f(d1):>14}")
pre_same = all(a0[n] == b0[n] for n in a0 if not n.startswith("gasleft"))
print(("  ✅" if pre_same else "  ❌"), "before Huyao: A and B charge the same")
ac_same = all(a1[n][:2] == c1[n][:2] for n in a1)
print(("  ✅" if ac_same else "  ❌"), "after Huyao: A and C (older pair) charge the same")
bd_same = all(b1[n][:2] == d1[n][:2] for n in b1)
print(("  ✅" if bd_same else "  ❌"), "after Huyao: B and D (newer pair) charge the same")
diff = [n for n in a1 if a1[n][:2] != b1[n][:2]]
print("  ℹ️ ", f"after Huyao, {tag} differs from 3.11.3 on: {', '.join(diff) or 'nothing'}")
open(f"{w}/diff.txt", "w").write(" ".join(diff))
open(f"{w}/b-gas.txt", "w").write("".join(f"{n} {b1[n][1]}\n" for n in diff if b1[n][0] == "HALT" and not n.startswith("gasleft")))
sys.exit(0 if pre_same and ac_same and bd_same else 1)
PY
[ $? -eq 0 ] || FAILED=1

echo "== 3. A with B's estimate as the limit"
[ -s "$WORK/b-gas.txt" ] || pass "$NEO_TAG charges the same as 3.11.3 for a caught THROW: nothing to check"
while read -r NAME LIM; do
  LA="$(run a huyao "$LIM" 2>&1 | grep "^$NAME ")"; LB="$(run b huyao "$LIM" 2>&1 | grep "^$NAME ")"
  [[ "$LA" == "$NAME FAULT"* && "$LB" == "$NAME HALT"* ]] && pass "$NAME, limit $LIM: $NEO_TAG HALT, 3.11.3 FAULT (${LA#* * })" || fail "$NAME, limit $LIM: 3.11.3 '$LA', $NEO_TAG '$LB'"
done <"$WORK/b-gas.txt"
[ $FAILED -eq 0 ] && echo "ALL PASS" || echo "SOME CHECKS FAILED"
exit $FAILED
