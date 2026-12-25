# Recipe: C# oracle contract on Neo-Express

**Status:** ✅ Tested end to end, 2026-12-09: all steps pass, response fees as in the table below.
**Tested on:** macOS arm64 · .NET SDK 11.0.100 (nccs with `DOTNET_ROLL_FORWARD=Major`, G24) · devpack packages + `nccs` **3.11.3** · Neo.Express **3.11.3** (local tool, node `/Neo:3.11.3/`, Huyao on).
**Automated check:** `bash scripts/verify_oracle_neoxp.sh` runs every step below in a temp folder (2–3 min, no internet needed after NuGet).
**Starts from:** `scripts/probes/csharp-oracle/` (request + callback + `last()` reader). Chain basics: `recipes/n3-neoexpress-deploy.md`. Concepts: `knowledge/concepts/n3-services.md` §1.

**What Neo-Express does and doesn't do:** it designates its consensus node as the Oracle and builds real `OracleResponse` transactions, but it **never fetches the URL**. You answer each request from a local JSON file with `neoxp oracle response`; Neo-Express applies the request's JSONPath filter to that file. Use a NeoGo privnet (`scripts/verify_go_privnet.sh oracle`) if you need a real HTTPS fetch.

## 1. Contract
The parts that matter (full file: `scripts/probes/csharp-oracle/OracleProbeCs.cs`):
```csharp
public static void Request(string url, string filter, long gasForResponse)
{
    // authorise HERE if needed (CheckWitness works in the request; it doesn't in the callback, G74)
    Storage.Put(Storage.CurrentContext, "requester", Runtime.Transaction.Sender);
    Oracle.Request(url, filter, "onOracleResponse", "probe", gasForResponse);
}

public static void OnOracleResponse(string url, object userData, OracleResponseCode code, string result)
{
    ExecutionEngine.Assert(Runtime.CallingScriptHash == Oracle.Hash, "only oracle");
    if (code != OracleResponseCode.Success) return;              // record the failure in real code
    object[] values = (object[])StdLib.JsonDeserialize(result);  // result is a JSON array (G55)
    Storage.Put(Storage.CurrentContext, "value", (string)values[0]);
}
```
- The C# method `OnOracleResponse` is `onOracleResponse` in the manifest (camelCase), which is the name you pass to `Oracle.Request`.
- No `[ContractPermission]` needed: nccs generates `Oracle.request` and `StdLib.jsonDeserialize` permissions itself.
- `Runtime.ScriptContainer` is obsolete (CS0618); use `Runtime.Transaction`.
- Starting from `dotnet new neocontractoracle` instead? Raise its `Oracle.MinimumResponseFee` (G72); a project made with template 3.10.x has mismatched packages, so bump them all to 3.11.3 (G25).

Build (with the probe's own tool manifest pinning nccs 3.11.3):
```bash
dotnet build -m:1
```
Output: `bin/sc/OracleProbeCs.nef` + `.manifest.json`.

## 2. Chain + oracle node
In a folder with a tool manifest that has Neo.Express installed (`recipes/n3-neoexpress-deploy.md` §1):
```bash
dotnet neoxp create -o chain.neo-express -f
```
```bash
dotnet neoxp run -i chain.neo-express -s 1
```
In a second terminal:
```bash
dotnet neoxp wallet create alice -i chain.neo-express
```
```bash
dotnet neoxp transfer 1000 gas genesis alice -i chain.neo-express
```
```bash
dotnet neoxp oracle enable genesis -i chain.neo-express
```
```bash
dotnet neoxp oracle list -i chain.neo-express
```
Expected: `Oracle Nodes (1):` and one public key.

## 3. Deploy and request
```bash
dotnet neoxp contract deploy bin/sc/OracleProbeCs.nef alice -i chain.neo-express
```
Check it's really there (G58): `dotnet neoxp contract list -i chain.neo-express` shows `OracleProbeCs (0x…)`.
```bash
dotnet neoxp contract run OracleProbeCs request https://api.github.com/repos/nspcc-dev/neo-go '$.name' 100000000 -a alice -i chain.neo-express
```
Run it with `--results` first: `contract run` sends even when its test run FAULTs and exits 0 (G172). `100000000` = 1 GAS for the response. With the minimum (0.1 GAS) the callback FAULTs at Neo-Express's default genesis fees (G72).
```bash
dotnet neoxp oracle requests -i chain.neo-express
```
Shows `request #0` with the original tx hash and URL.

## 4. Answer the request
Write the body the "server" would return, then submit it:
```bash
printf '{"name":"neo-go","full_name":"nspcc-dev/neo-go"}' > response.json
```
```bash
dotnet neoxp oracle response https://api.github.com/repos/nspcc-dev/neo-go response.json -i chain.neo-express
```
It prints the response tx hash. That tx is signed by the Oracle contract and the oracle node account. Check it HALTed (`getapplicationlog`), not just the request: a FAULTed response loses the answer.

Read the stored value:
```bash
dotnet neoxp contract run OracleProbeCs last --results -i chain.neo-express
```
Expected: `HALT` and an array of 4: `()` (code 0 = Success), `[\u000a  "neo-go"\u000a]` (the raw `result`: indented on Neo-Express; real oracle nodes, NeoGo and the C# OracleService plugin, send `["neo-go"]`, G55), `neo-go` (parsed value), `()` (witness 0, G74).

## 5. Measured (2026-12-09, Neo-Express 3.11.3, Huyao on)
| Policy | gasForResponse | Response tx sysfee + netfee | Callback |
|---|---|---|---|
| Genesis (Neo-Express default: ExecFeeFactor 30, FeePerByte 1000) | 0.1 GAS | 0.08667919 + 0.01332081 | **FAULT** `Insufficient GAS` (used 0.0916) |
| Genesis | 1 GAS | 0.98667919 + 0.01332081 | HALT, used 0.0906 GAS |
| MainNet (`neoxp policy sync MainNet --account genesis`) | 0.1 GAS | 0.09958863 + 0.00041137 | HALT, used 0.0018 GAS |

MainNet and TestNet have 4 oracle nodes, so the response netfee there is ≈ 0.00053 GAS (`n3-services.md` §1). With Huyao off (the prices before MainNet's fork of 2026-12-24; measured on Neo-Express 3.10.1): genesis netfee 0.0221165, 1 GAS callback used 0.116; MainNet policy netfee 0.00070455, callback used 0.0026 GAS.

Probe callback = `CheckWitness` + 4 storage writes + `JsonDeserialize`. One oracle node; MainNet has several, so its response netfee is higher than 0.0007.

`CheckWitness(request sender)` inside the callback, by the request's witness scope (`-w` on `contract run`): **None → false, CalledByEntry (default) → false, Global → true** (G74).

## Problems hit
- `neoxp create` **without `-o`** writes `~/.neo-express/default.neo-express` (not the current folder), and later commands without `-i` use that file. Keep `-o`/`-i` so each project has its own chain.
- `contract deploy` on 3.11.3 pads the system fee (~1.1 GAS more than used unless `--gas 0`, G58); the script keeps a fallback for Neo-Express 3.10.1, where a deploy can report success while it FAULTs.
