#!/usr/bin/env bash
# Verifies the NeoGo toolchain:
#   1. go + neo-go present
#   2. compile templates/n3-go-starter with the neo-go CLI
#   3. neotest unit tests + contract coverage
#   4. probes for compiler/VM behaviour the knowledge base relies on (G51, G52)
# Works in a temp folder; touches nothing else. ~30 s once Go modules are cached.
# Usage: bash scripts/verify_go.sh
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
TPL="$REPO/templates/n3-go-starter"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/neo-go-verify.XXXXXX")"
export PATH="$PATH:$HOME/go/bin"
FAILED=0
pass() { printf "  ✅ %s\n" "$1"; }
fail() { printf "  ❌ %s\n" "$1"; FAILED=1; }

echo "== 1. Toolchain"
command -v go >/dev/null || { echo "  ❌ Go not installed (macOS: brew install go)"; exit 1; }
pass "$(go version)"
if ! command -v neo-go >/dev/null; then
  echo "  ❌ neo-go not found. Install: go install github.com/nspcc-dev/neo-go/cli@v0.125.0 && mv ~/go/bin/cli ~/go/bin/neo-go"; exit 1
fi
pass "neo-go at $(command -v neo-go) (go.mod pins neo-go $(grep -oE 'neo-go v[0-9.]+' "$TPL/go.mod" | awk '{print $2}'))"

echo "== 2. Compile template"
cp -R "$TPL" "$WORK/t" && cd "$WORK/t" || exit 1
if neo-go contract compile -i mycontract.go -c mycontract.yml -o out.nef -m out.manifest.json >"$WORK/compile.log" 2>&1; then
  pass "neo-go contract compile ($(wc -c <out.nef | tr -d ' ') byte NEF)"
  python3 -c "import json;m=json.load(open('out.manifest.json'));print('    manifest:',m['name'],'| methods:',', '.join(x['name'] for x in m['abi']['methods']))"
else fail "compile"; tail -10 "$WORK/compile.log" | sed 's/^/    /'; fi

echo "== 3. neotest"
if go test ./tests/ -count=1 -v -coverprofile="$WORK/cover.out" >"$WORK/test.log" 2>&1; then pass "go test"; else fail "go test"; fi
grep -E '^(--- (PASS|FAIL))' "$WORK/test.log" | sed 's/^/    /'
grep -E 'Error:|expected|actual' "$WORK/test.log" | head -8 | sed 's/^/    /'
[ -s "$WORK/cover.out" ] && go tool cover -func="$WORK/cover.out" | grep -E 'total' | awk '{print "    contract coverage: "$NF}'

echo "== 4. Behaviour probes (expected values = what NeoGo v0.123.0 did on 2026-11-19)"
mkdir -p "$WORK/probe/tests" && cd "$WORK/probe" || exit 1
cp "$WORK/t/go.mod" "$WORK/t/go.sum" . && sed -i.bak 's/^module mycontract/module probe/' go.mod && rm -f go.mod.bak
cat > probe.go <<'EOF'
package probe

import (
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

// G51: unchecked assertion on a missing key
func Unchecked() int { return storage.Get(storage.GetReadOnlyContext(), "missing").(int) }
func UncheckedPlusOne() int { return Unchecked() + 1 }

// G52: closures capture nothing
func CaptureLocal() int {
	x := 5
	f := func() int { return x }
	return f()
}
func CaptureLoop() int {
	fs := []func() int{}
	for i := 0; i < 3; i++ {
		fs = append(fs, func() int { return i })
	}
	return fs[0]() + fs[1]() + fs[2]()
}

// Lambdas without captured variables work
func Lambda() int {
	f := func(x int) int { return x * 2 }
	s := 0
	for i := 0; i < 3; i++ {
		s += f(i)
	}
	return s
}
EOF
printf 'name: "Probe"\npermissions:\n  - methods: []\n' > probe.yml
cat > tests/probe_test.go <<'EOF'
package tests

import (
	"fmt"
	"testing"

	"github.com/nspcc-dev/neo-go/pkg/neotest"
	"github.com/nspcc-dev/neo-go/pkg/neotest/chain"
)

func TestProbe(t *testing.T) {
	bc, acc := chain.NewSingle(t)
	e := neotest.NewExecutor(t, bc, acc, acc)
	ctr := neotest.CompileFile(t, e.CommitteeHash, "../probe.go", "../probe.yml")
	e.DeployContract(t, ctr, nil)
	inv := e.CommitteeInvoker(ctr.Hash)
	expect := map[string]string{
		"unchecked":        "HALT <nil>",
		"uncheckedPlusOne": "FAULT",
		"captureLocal":     "HALT <nil>",
		"captureLoop":      "FAULT",
		"lambda":           "HALT 6",
	}
	for _, m := range []string{"unchecked", "uncheckedPlusOne", "captureLocal", "captureLoop", "lambda"} {
		got := "FAULT"
		if st, err := inv.TestInvoke(t, m); err == nil {
			got = fmt.Sprintf("HALT %v", st.Top().Item().Value())
		}
		mark := "same"
		if got != expect[m] {
			mark = "CHANGED (expected " + expect[m] + ")"
			t.Fail()
		}
		fmt.Printf("PROBE %-17s %-11s %s\n", m+"()", got, mark)
	}
}
EOF
if go test ./tests/ -count=1 -v >"$WORK/probe.log" 2>&1; then pass "probes match the knowledge base"; else fail "probe behaviour changed: update G51/G52"; fi
grep -E '^PROBE' "$WORK/probe.log" | sed 's/^PROBE /    /'
grep -E 'cannot|error' "$WORK/probe.log" | head -5 | sed 's/^/    /'

echo
if [ "$FAILED" = 0 ]; then echo "RESULT: ALL STEPS PASSED"; else echo "RESULT: SOME STEPS FAILED"; fi
echo "Work folder: $WORK  (safe to delete)"
exit "$FAILED"
