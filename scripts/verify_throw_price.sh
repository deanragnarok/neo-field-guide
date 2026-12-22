#!/usr/bin/env bash
# Does a caught THROW cost the same GAS on every N3 node after HF_Huyao? Runs the scripts in
# scripts/probes/throw-price/scripts.txt (TRY/CATCH/FINALLY, a SETITEM error, GasLeft after a catch) on:
#   A. Neo core 3.11.3 (NuGet, the version in neo-cli 3.11.3),
#   B. Neo core NEO_TAG (default v3.11.6) built from source (its NuGet 3.11.5 package doesn't restore: dependencies missing),
#   C. a NeoGo node (NEOGO_MOD, default v0.124.0), in-memory single-node privnet, `invokescript`.
# Each with Huyao on from block 0, and A/B also with Huyao off. Then runs the "catch" script on A with exactly B's
# figure as the GAS limit (what a transaction gets when its system fee comes from B's estimate).
# Local only: nothing signed, nothing sent anywhere. Needs .NET 10 SDK, go + neo-go module source, git, python3.
# Ports: PORT (default 21433) P2P, +2 RPC, +3 Prometheus.   Usage: bash scripts/verify_throw_price.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; PROBE="$HERE/probes/throw-price"
WORK="${OUT_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/throw-price.XXXXXX")}"; mkdir -p "$WORK"
NEO_TAG="${NEO_TAG:-v3.11.6}"; NEO_SRC="${NEO_SRC:-$HOME/neo-work/src/neo}"; PORT="${PORT:-21433}"
export PATH="$PATH:$HOME/go/bin" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
FAILED=0; NODE=""
pass() { printf "  ✅ %s\n" "$1"; }; fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }
cleanup() { [ -n "$NODE" ] && kill "$NODE" 2>/dev/null; wait 2>/dev/null
  [ -d "$WORK/neo-src" ] && git -C "$NEO_SRC" worktree remove --force "$WORK/neo-src" 2>/dev/null; rm -rf "$WORK"/a/bin "$WORK"/a/obj "$WORK"/b/bin "$WORK"/b/obj; }
trap cleanup EXIT
echo "work: $WORK"

echo "== 0. Builds"
[ -d "$NEO_SRC/.git" ] || git clone -q https://github.com/neo-project/neo "$NEO_SRC" || { echo "  ❌ clone failed"; exit 1; }
git -C "$NEO_SRC" fetch -q --tags origin 2>/dev/null
rm -rf "$WORK/neo-src"; git -C "$NEO_SRC" worktree prune; git -C "$NEO_SRC" worktree add -q --detach "$WORK/neo-src" "$NEO_TAG" \
  || { echo "  ❌ tag $NEO_TAG not found in $NEO_SRC"; exit 1; }
for d in a b; do mkdir -p "$WORK/$d"; cp "$PROBE"/Program.cs "$PROBE"/scripts.txt "$PROBE"/throw-price.csproj "$WORK/$d/"; done
( cd "$WORK/a" && dotnet build -c Release -p:NeoVersion=3.11.3 ) >"$WORK/build-a.log" 2>&1 && pass "A: Neo 3.11.3 (NuGet)" || { fail "A build"; tail "$WORK/build-a.log"; exit 1; }
( cd "$WORK/b" && dotnet build -c Release -p:NeoSrc="$WORK/neo-src" ) >"$WORK/build-b.log" 2>&1 && pass "B: Neo $NEO_TAG (source)" || { fail "B build"; tail "$WORK/build-b.log"; exit 1; }
run() { ( cd "$WORK/$1" && dotnet bin/Release/net10.0/throw-price.dll "${@:2}" ); }
for d in a b; do for m in pre huyao; do run $d $m >"$WORK/$d-$m.txt" 2>"$WORK/$d-$m.err" || { fail "$d $m run"; cat "$WORK/$d-$m.err"; }; done; done

echo "== 1. NeoGo node (Huyao at 0)"
MOD="$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@${NEOGO_MOD:-v0.124.0}"
[ -f "$MOD/config/protocol.privnet.docker.single.yml" ] || { echo "  ❌ neo-go module source not in GOMODCACHE"; exit 1; }
for p in 0 2 3; do nc -z 127.0.0.1 $((PORT + p)) 2>/dev/null && { echo "  ❌ port $((PORT + p)) in use (set PORT)"; exit 1; }; done
for w in wallet1_solo wallet1 notary_wallet; do cp "$MOD/.docker/wallets/$w.json" "$WORK/" 2>/dev/null; done; chmod u+w "$WORK"/*.json
sed -e "s#\"/wallet1_solo.json#\"$WORK/wallet1_solo.json#" -e "s#\"/wallet1.json#\"$WORK/wallet1.json#" -e "s#\"/notary_wallet.json#\"$WORK/notary_wallet.json#" \
    -e 's#Type: "leveldb"#Type: "inmemory"#' -e "s#- node_single:20333#- 127.0.0.1:$PORT#" -e "s#- \":20333\"#- \"127.0.0.1:$PORT\"#" \
    -e "s#- \":30333\"#- \"127.0.0.1:$((PORT + 2))\"#" -e "s#- \":20001\"#- \"127.0.0.1:$((PORT + 3))\"#" -e 's#- ":20011"#- "127.0.0.1:1"#' \
    "$MOD/config/protocol.privnet.docker.single.yml" >"$WORK/neogo.yml"
neo-go node --config-file "$WORK/neogo.yml" >"$WORK/neogo.log" 2>&1 & NODE=$!
python3 - "$PROBE/scripts.txt" "http://127.0.0.1:$((PORT + 2))" >"$WORK/c-huyao.txt" <<'PY' || { fail "NeoGo invokescript"; tail "$WORK/neogo.log"; }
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

echo "== 2. Compare (name state gas top-of-stack; A = 3.11.3, B = $NEO_TAG, C = NeoGo)"
python3 - "$WORK" "$NEO_TAG" <<'PY'
import sys
w, tag = sys.argv[1:]
def load(f):
    return {l.split()[0]: l.split()[1:4] for l in open(f"{w}/{f}.txt") if l.strip()}
a0, b0, a1, b1, c1 = (load(f) for f in ("a-pre", "b-pre", "a-huyao", "b-huyao", "c-huyao"))
bad = 0
print(f"  {'script':20} {'pre A':>14} {'pre B':>14} | {'Huyao A':>14} {'Huyao B':>14} {'Huyao C':>14}")
for n in a1:
    f = lambda d: "/".join(d.get(n, ["?"])[:2])
    print(f"  {n:20} {f(a0):>14} {f(b0):>14} | {f(a1):>14} {f(b1):>14} {f(c1):>14}")
pre_same = all(a0[n] == b0[n] for n in a0 if not n.startswith("gasleft"))
print(("  ✅" if pre_same else "  ❌"), "before Huyao: A and B charge the same")
ac_same = all(a1[n][:2] == c1[n][:2] for n in a1)
print(("  ✅" if ac_same else "  ❌"), "after Huyao: 3.11.3 and NeoGo charge the same")
diff = [n for n in a1 if a1[n][:2] != b1[n][:2]]
print("  ℹ️ ", f"after Huyao, {tag} differs from 3.11.3/NeoGo on: {', '.join(diff) or 'nothing'}")
open(f"{w}/diff.txt", "w").write(" ".join(diff))
open(f"{w}/b-catch-gas.txt", "w").write(b1["catch"][1])
sys.exit(0 if pre_same and ac_same else 1)
PY
[ $? -eq 0 ] || FAILED=1

echo "== 3. A with B's estimate as the limit (catch script)"
LIM="$(cat "$WORK/b-catch-gas.txt")"
if grep -qw catch "$WORK/diff.txt"; then
  run a huyao "$LIM" >"$WORK/a-limit.txt" 2>&1
  L="$(grep '^catch ' "$WORK/a-limit.txt")"; echo "    3.11.3, limit $LIM: $L"
  [[ "$L" == "catch FAULT"* ]] && pass "a system fee taken from $NEO_TAG's estimate runs out of GAS on 3.11.3" || fail "expected FAULT with limit $LIM"
else
  pass "$NEO_TAG charges the same as 3.11.3 for a caught THROW: nothing to check"
fi
[ $FAILED -eq 0 ] && echo "ALL PASS" || echo "SOME CHECKS FAILED"
exit $FAILED
