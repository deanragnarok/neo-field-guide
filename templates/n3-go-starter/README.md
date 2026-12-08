# Template: N3 contract in Go (NeoGo) with neotest

Minimal NeoGo contract: owner recorded at deploy (from the tx sender, G53), owner-only `mint` with a `Mint` event, nil-safe `balanceOf` (G51). Four `neotest` tests run it on an in-process chain.

| Status | Detail |
|---|---|
| ✅ Compiles | `neo-go contract compile`, NeoGo v0.123.0 (built with `go install`), Go 1.27.4, macOS arm64, 2026-11-19; **NeoGo v0.124.0, 2026-12-02** (same 313-byte NEF size, tests pass, Neo-Express deploy passes) |
| ✅ Tests | 4 tests pass, contract coverage 96.8% (`neotest`, same run) |
| ✅ Automated | `scripts/verify_go.sh` (also re-checks the G51/G52 compiler behaviour) |

## Use
Needs Go and the `neo-go` CLI. Install the CLI once:
```bash
go install github.com/nspcc-dev/neo-go/cli@v0.124.0
```
```bash
mv ~/go/bin/cli ~/go/bin/neo-go
```
Then, in this folder:
```bash
neo-go contract compile -i mycontract.go -c mycontract.yml -o mycontract.nef -m mycontract.manifest.json
```
```bash
go test ./tests/ -v -coverprofile=cover.out
```
```bash
go tool cover -func=cover.out
```
`go test -cover` alone prints `coverage: [no statements]` (the test package has no Go statements). The contract coverage is in the profile.

## Files
- `mycontract.go`: the contract. Exported functions become ABI methods with a lower-case first letter (`BalanceOf` → `balanceOf`).
- `mycontract.yml`: manifest config (name, safe methods, events, permissions). The compiler checks emitted events against it.
- `tests/`: a separate package (contract `init()` would otherwise leak into the test binary).
- `go.mod`: pins `github.com/nspcc-dev/neo-go v0.124.0` and `pkg/interop` `v0.0.0-20261202125046-48225b62a467` (the tag's commit).

## Watch out for
- `Owner()` returns a **Buffer** stack item, not a ByteString (G62). Tests compare with `stackitem.NewBuffer(...)`.
- **Don't use closures.** They compile, but captured variables read as Null on chain (G52). Pass values as lambda parameters.
- Hardforks: `neotest`'s chain enables all stable forks up to Gorgon (not Huyao).
