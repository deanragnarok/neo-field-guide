# devpack security probes (G158, G159)

Run 2026-12-08 with nccs / Neo.SmartContract.Testing **3.11.3** and nccs built from
`neo-devpack-dotnet` `master-n3` `4824489` (same output). .NET SDK 10.0.404 (the repo pins 10.0.400).

```bash
cd scripts/probes/devpack-security && dotnet tool restore
# G158: analyzer output (Probe: one case per method; Probe2: callbacks with correct caller checks only)
dotnet tool run nccs Probe/Probe.csproj   --security-analysis -o /tmp/p1
dotnet tool run nccs Probe2/Probe2.csproj --security-analysis -o /tmp/p2
# G159: doc examples; the verbatim security-guide random/commit-reveal block does not compile (3 errors)
dotnet tool run nccs SecureRandomVerbatim/SecureRandomVerbatim.csproj -o /tmp/p3     # exit 1
mkdir -p sc && dotnet tool run nccs DocExamples/DocExamples.csproj --generate-artifacts Source -o sc
dotnet test DocExamples.Tests      # 4 tests: pause doesn't persist, commit-reveal accepts a different value,
                                   # the docs' "secure" random is the same twice in one tx, int wraps
```
