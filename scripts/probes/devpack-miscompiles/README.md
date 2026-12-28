# Compiler results before and after devpack 3.11.6 (G213)

`Cases/Cases.cs` is one contract whose methods say what C# gives. `run.sh` compiles it with nccs/Framework **3.11.3** and
**3.11.6** and runs both contracts in the same `Neo.SmartContract.Testing` 3.11.6 engine, so only the compiler differs.
Local, no chain, no keys. Needs the .NET 11 SDK (G24).

```bash
bash scripts/probes/devpack-miscompiles/run.sh
```

Last run 2026-12-29 (.NET SDK 11.0.100): 12 of 16 cases differ from C# on 3.11.3, none on 3.11.6.
The last line updates the 3.11.3 build to the 3.11.6 one: item 5 is still found, item 200 isn't, because its storage key changed.
The two `garbage…` cases aren't compiler bugs: they show that an invalid signature equals a signer that isn't stored (G211). `a;b` in the first column
means two transactions. To check a later release, add its version to the loop in `run.sh`; it exits 1 if the last version gets a case wrong.
