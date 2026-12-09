# devpack security probes (G158, G159)

Probes for `nccs --security-analysis` (G158) and the code examples in the devpack's security docs (G159).
Three versions are covered: the latest release, **3.11.3**; `neo-devpack-dotnet` **`master-n3` `df72862d`**, which has the
fixes merged on 2026-12-08 (PRs #2452–#2457); and **`master-n3` `ad3100b1`**, which adds PR #2460 (oracle callbacks with
other names) and PR #2461 (`GetRandomBytes`), merged 2026-12-09. None of the fixes is in a release yet.
Last run 2026-12-10 (`ad3100b1`; 3.11.3 and `df72862d` on 2026-12-09) with .NET SDK 10.0.404 (the devpack repo pins 10.0.400); nccs / Neo.SmartContract.Testing 3.11.3 from NuGet.

| Project | What it shows | 3.11.3 | `master-n3` `df72862d` | `master-n3` `ad3100b1` |
|---|---|---|---|---|
| `Probe` | Ledger, CryptoLib and GAS calls before a write | 3 reentrancy reports, framework locations | same | same |
| `Probe2` | `onNEP17Payment`, `onOracleResponse` with correct caller checks | told to add CheckWitness | no report | no report |
| `Probe3` | the same callbacks without caller checks | callback check names only `onNEP17Payment`; both told to add CheckWitness | both named by the callback check | same |
| `Probe4` | oracle callbacks with other names (`onPrice` guarded, `onRate` not) | both told to add CheckWitness | same | only `onRate`, named by the callback check |
| `DocExamples` (+ `.Tests`) | the 3.11.3 doc examples (pause, commit-reveal, "secure" random, `int` wrap) | 4 tests show the bugs | n/a | n/a |
| `SecureRandomVerbatim` | 3.11.3 `SecureRandomContract`, verbatim | doesn't compile (3 errors) | n/a | n/a |
| `DocExamplesMerged` (+ `.Tests`) | the `master-n3` examples, copied verbatim by line range (the randomness page from `ad3100b1`) | n/a | pause persists, commit-reveal only takes the committed pair, `GetRandom` differs within a tx; `GetRandomBytes` FAULTed above 48 bytes | 5 tests pass: the same, and `GetRandomBytes` gives every length 1–64 |

```bash
cd scripts/probes/devpack-security && dotnet tool restore
# G158 with nccs 3.11.3
for p in Probe Probe2 Probe3 Probe4; do dotnet tool run nccs $p/$p.csproj --security-analysis -o /tmp/$p; done
# G158 with nccs from master-n3: build it once, then run the same loop with it
git clone --branch master-n3 https://github.com/neo-project/neo-devpack-dotnet && \
  dotnet publish neo-devpack-dotnet/src/Neo.Compiler.CSharp -c Release -o nccs-master
for p in Probe Probe2 Probe3 Probe4; do dotnet nccs-master/nccs.dll $p/$p.csproj --security-analysis -o /tmp/$p-m; done

# G159, 3.11.3 docs
dotnet tool run nccs SecureRandomVerbatim/SecureRandomVerbatim.csproj -o /tmp/p3      # exit 1
mkdir -p sc && dotnet tool run nccs DocExamples/DocExamples.csproj --generate-artifacts Source -o sc
dotnet test DocExamples.Tests                                                          # 4 tests
# G159, master-n3 docs
mkdir -p sc-merged && dotnet tool run nccs DocExamplesMerged/DocExamplesMerged.csproj --generate-artifacts Source -o sc-merged
dotnet test DocExamplesMerged.Tests                                                    # 5 tests
```

The commit-reveal test computes the commitment off-chain as the `master-n3` guide describes:
`SHA256(BinarySerializer.Serialize(Array[Integer value, Integer nonce]))`, Neo's encoding for `StdLib.Serialize`.

Templates from `master-n3` were checked by packing `src/Neo.SmartContract.Template` (`dotnet pack -o pkg`), installing it with
`dotnet new install pkg/Neo.SmartContract.Template.3.11.3.nupkg --debug:custom-hive <absolute dir>` (so the released templates stay installed),
then `dotnet new neocontractnep17|neocontractnep11|neocontract --debug:custom-hive <dir>` and `dotnet build` / `dotnet test`.
