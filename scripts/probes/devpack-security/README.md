# devpack security probes (G158, G159)

Probes for `nccs --security-analysis` (G158) and for code examples from the devpack's security docs (G159).
Last run 2026-12-29: nccs / Framework / Testing **3.11.6** (tag `v3.11.6`, `716ae20`), .NET SDK 11.0.100.

| Project | What it shows | Result |
|---|---|---|
| `Probe` | Ledger, CryptoLib and GAS calls before a write | 3 re-entrancy reports, framework locations (only GAS is real) |
| `Probe2` | `onNEP17Payment`, `onOracleResponse` with correct caller checks | no report |
| `Probe3` | the same callbacks without caller checks | both named by the callback check |
| `Probe4` | oracle callbacks with other names (`onPrice` guarded, `onRate` not) | only `onRate` |
| `Probe5` | seven ways to guard a write, a payment callback with the wrong check, an owner `Verify` | lists `badNone`, `badDropped`, `badInverted`, `badOneBranch`; silent about `badCallerNamesWitness`, the callback and `Verify` |
| `DocExamples` (+ `.Tests`) | examples as they stood in the docs up to 3.11.3 (pause, commit-reveal, "secure" random), and `int` wrap | 4 tests show the bugs |
| `SecureRandomVerbatim` | the old `SecureRandomContract`, verbatim | doesn't compile (3 errors) |
| `DocExamplesMerged` (+ `.Tests`) | the corrected examples, identical to the 3.11.6 docs | 5 tests pass |

```bash
cd scripts/probes/devpack-security && dotnet tool restore
# G158
for p in Probe Probe2 Probe3 Probe4 Probe5; do dotnet tool run nccs $p/$p.csproj --security-analysis -o /tmp/$p; done
# G159, old examples
dotnet tool run nccs SecureRandomVerbatim/SecureRandomVerbatim.csproj -o /tmp/p3      # exit 1
mkdir -p sc && dotnet tool run nccs DocExamples/DocExamples.csproj --generate-artifacts Source -o sc
dotnet test DocExamples.Tests                                                          # 4 tests
# G159, current examples
mkdir -p sc-merged && dotnet tool run nccs DocExamplesMerged/DocExamplesMerged.csproj --generate-artifacts Source -o sc-merged
dotnet test DocExamplesMerged.Tests                                                    # 5 tests
```

The commit-reveal test computes the commitment off-chain as the guide describes:
`SHA256(BinarySerializer.Serialize(Array[Integer value, Integer nonce]))`, Neo's encoding for `StdLib.Serialize`.
