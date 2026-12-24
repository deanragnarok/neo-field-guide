# Recipe: a single-node neo-cli privnet on Neo 3.11 (Huyao on or off) on a Mac

**Status:** ✅ Tested on macOS arm64 (.NET SDK 11.0.100 only, `DOTNET_ROLL_FORWARD=Major`). §2–§6 run in that order on **2026-12-24** on the **v3.11.6 tag** (`8183b51`) with **neo-go v0.125.0** as the client (another folder and other ports, otherwise as written): `/Neo:3.11.6/`, forks Aspidochelone…Huyao at 0, 12 natives ending in `TemporaryStorage`, the GAS transfer HALTs, `strLen` returns 2, Iara activates on chain without showing in `getversion`, `activateHardfork string:Huyao` FAULTs (*must be activated via ProtocolSettings configuration*). §7 (the OracleService plugin) step by step 2026-11-30; its script on v3.11.6 2026-12-24. `bash scripts/verify_neo311.sh` builds the v3.11.6 tag and does the same for three chains (3.10.2, 3.11.6 Huyao off, 3.11.6 Huyao on) and compares gas.
**Why:** to run Huyao (TemporaryStorage, new prices, `strLen` in code points, on-chain hardfork activation) on a real C# node with its plugins (OracleService, RpcServer), with Huyao on or off. For contract work alone, Neo-Express 3.11.3 and devpack Testing 3.11.3 also have Huyao (G9) and are quicker to set up.
**Local only.** The validator key is NeoGo's **public** test key (`wallet1_solo.json`, password `one`, shipped in the neo-go module). No keys are created.

## 1. The quick way
```bash
bash scripts/verify_neo311.sh
```
First run builds both node versions into `$TMPDIR/neo311-cache` (~3 min, needs NuGet/MyGet), then ~4 min for the chains. `bash scripts/verify_neo311.sh v311-on` runs only the Huyao chain.

The scripts build the **v3.11.6** tag by default (`NODE_REF`, `NEO311`; the cache is rebuilt when the commit changes) and take `RPC_PORT` (default 10332; P2P is one below) when that port is in use. **Run 2026-12-24 on v3.11.6:** `verify_neo311.sh`, `verify_oracle_csharp.sh`, `verify_tempstorage.sh` and `verify_fork_laggard.sh` pass, with every gas figure in this recipe the same as on v3.11.3. For another version, give it its own cache: `NEO311_CACHE=<folder> NODE_REF=832f61d NEO311=3.11.3 bash scripts/verify_neo311.sh`. macOS: `$TMPDIR` gets cleaned, so a half-deleted cache (`neo-cli.dll` gone) makes the scripts stop with "no cached build"; re-run `verify_neo311.sh` to rebuild.

**Official binary:** `NEO311_BIN=release bash scripts/verify_neo311.sh v311-off v311-on iara` downloads `neo-cli.v3.11.6-osx-arm64.tar.gz` and the three plugin zips (SHA-256 checked) instead of building. Run 2026-12-24 (the two Huyao chains and the `HF_Iara` check): same gas as the source build. It's a self-contained single-file binary: **no .NET runtime and no §2 build/copy steps** (G86 1 and 2 don't apply), run it as `./neo-cli --background </dev/null` instead of `dotnet neo-cli.dll`. G86 (3) still applies: it needs `--background` without a TTY and only `kill -9` stops it. Unzip each plugin zip in the node folder (`unzip -o RpcServer.zip`, it contains `Plugins/RpcServer/`), then edit the JSONs as in §3. The other `verify_*` scripts use the source build.

## 2. Build neo-cli and three plugins on Neo 3.11.6
If `mkdir` says the folder exists, a node from an earlier run may still be running in it (`lsof -a -c dotnet -d cwd` shows each one's folder): stop that node first or use another folder.
```bash
mkdir /tmp/neocli-recipe && cd /tmp/neocli-recipe
```
```bash
git clone -q https://github.com/neo-project/neo-node src && git -C src checkout -q v3.11.6
```
The v3.11.6 tag already references `Neo` 3.11.6, so the next command changes nothing there; it's needed only for a neo-node commit that pins a Neo CI build (G86).
```bash
sed -i '' -E 's#Include="Neo" Version="[^"]+"#Include="Neo" Version="3.11.6"#' src/src/Neo.CLI/Neo.CLI.csproj src/plugins/Directory.Build.props
```
```bash
dotnet publish src/src/Neo.CLI -c Release -o cli
```
```bash
for p in DBFTPlugin RpcServer ApplicationLogs; do dotnet build src/plugins/$p -c Release -o b-$p && mkdir -p cli/Plugins/$p && cp b-$p/$p.dll b-$p/$p.json cli/Plugins/$p/; done
```
The publish output lacks `System.ServiceProcess.ServiceController.dll`, so neo-cli would die at startup (G86). Add the version this tag was built with (11.0.1 for v3.11.6, 10.0.9 for v3.11.3) and drop `deps.json`:
```bash
cp ~/.nuget/packages/system.serviceprocess.servicecontroller/11.0.1/lib/net10.0/System.ServiceProcess.ServiceController.dll cli/ && mv cli/neo-cli.deps.json cli/neo-cli.deps.json.off
```
The plugins' default JSON is fine for a local node: RpcServer on `127.0.0.1:10332`, ApplicationLogs (needed for `--await` in neo-go) using the node's storage engine.

## 3. Config: one validator, every fork at 0, Huyao on
```bash
cp "$(go env GOMODCACHE)/github.com/nspcc-dev/neo-go@v0.125.0/.docker/wallets/wallet1_solo.json" wallet.json && chmod u+w wallet.json
```
```bash
cat > cli/config.json <<'EOF'
{
  "ApplicationConfiguration": {
    "Logger": { "Path": "Logs", "ConsoleOutput": true, "Active": true },
    "Storage": { "Engine": "MemoryStore", "Path": "Data_{0}" },
    "P2P": { "Port": 10331, "MinDesiredConnections": 0, "MaxConnections": 10 },
    "UnlockWallet": { "Path": "/tmp/neocli-recipe/wallet.json", "Password": "one", "IsActive": true },
    "Plugins": { "DownloadUrl": "https://127.0.0.1:1/none" }
  },
  "ProtocolConfiguration": {
    "Network": 56753, "AddressVersion": 53, "MillisecondsPerBlock": 1000,
    "MaxTransactionsPerBlock": 512, "MemoryPoolMaxTransactions": 50000, "MaxTraceableBlocks": 2102400,
    "Hardforks": { "HF_Aspidochelone": 0, "HF_Basilisk": 0, "HF_Cockatrice": 0, "HF_Domovoi": 0, "HF_Echidna": 0, "HF_Faun": 0, "HF_Gorgon": 0, "HF_Huyao": 0 },
    "InitialGasDistribution": 5200000000000000, "ValidatorsCount": 1,
    "StandbyCommittee": [ "02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2" ], "SeedList": []
  }
}
EOF
```
- For the rules before Huyao, set `"HF_Huyao": 100000000` instead. Gas is then identical to Neo 3.10.2 (checked to the datoshi).
- Don't add `HF_Iara`/`HF_Jackalope`: the node refuses to start (G69). Activate them on chain (§6).
- `MemoryStore` needs no native LevelDB; the chain is gone when the node stops.

## 4. Start, check, stop
```bash
cd /tmp/neocli-recipe/cli
```
```bash
DOTNET_ROLL_FORWARD=Major dotnet neo-cli.dll --background </dev/null > ../node.log 2>&1 & echo $! > ../node.pid
```
Keep the `cd` on its own line: with `cd … && dotnet … &`, bash saves the PID of a subshell, and killing that leaves the node running.
`--background` is needed because the interactive console throws without a TTY (G86). `DOTNET_ROLL_FORWARD=Major` only if you have no .NET 10 runtime.
```bash
curl -s -X POST http://127.0.0.1:10332 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getversion","params":[]}'
```
Expect `"useragent":"/Neo:3.11.6/"` and hardforks `Aspidochelone … Huyao` at 0. `getnativecontracts` lists 12 natives, the last being `TemporaryStorage`.

## 5. Use it from neo-go
```bash
cd /tmp/neocli-recipe && printf 'Path: "/tmp/neocli-recipe/wallet.json"\nPassword: "one"\n' > wc.yml
```
Fund the single-sig account from the committee multisig. `neo-go wallet nep17 transfer` needs TokensTracker on a C# node (G86), so call `GAS.transfer` directly:
```bash
neo-go contract invokefunction -r http://127.0.0.1:10332 --wallet-config wc.yml -a NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP --force --await 0xd2a4cff31913016155e38e474a2c06d08be276cf transfer NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn 100000000000 any -- NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP:CalledByEntry
```
Expect `VMState: HALT`. Deploys and calls work the same way (`neo-go contract deploy -r http://127.0.0.1:10332 …`, see `n3-go-contract-setup.md` §7). Code-point `strLen` (Huyao) returns 2 here, 1 before Huyao:
```bash
neo-go contract testinvokefunction -r http://127.0.0.1:10332 0xacce6fd80d44e1796aa0c2c625e9e4e0ce39efc0 strLen "string:$(printf 'e\xcc\x81')"
```

## 6. Activate a post-Huyao fork on chain (committee)
```bash
neo-go contract invokefunction -r http://127.0.0.1:10332 --wallet-config wc.yml -a NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP --force --await 0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b activateHardfork string:Iara 5 -- NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP:CalledByEntry
```
```bash
neo-go contract testinvokefunction -r http://127.0.0.1:10332 0xcc5e4edd9f5f8dba8bb65734541df7a1c081c67b getHardforkActivationHeight string:Iara
```
Returns the persisting block + 5. **`getversion` will not show Iara** (G87). `activateHardfork string:Huyao …` FAULTs: config-managed forks can't be activated this way.

**Stop the node when you're done** (`--background` ignores SIGTERM and closing the terminal, and a forgotten one-validator node keeps a CPU core busy for days):
```bash
kill -9 "$(cat /tmp/neocli-recipe/node.pid)"; sleep 1; curl -s -m 2 http://127.0.0.1:10332 >/dev/null && echo "still running" || echo stopped
```

## 7. A real C# oracle node (OracleService plugin)
Run 2026-11-30, literally, on a fresh `/tmp/neocli-recipe` (§2, §3, then this section's install steps, then §4, §5). The node fetches real URLs, so it needs internet. `bash scripts/verify_oracle_csharp.sh` runs the full set of checks on 3.10.2 and 3.11.6.

Install the plugin **before starting the node** (§4). It brings NuGet deps (gRPC, protobuf, `Neo.FileStorage.API`); copy only DLLs neo-cli doesn't already have. A second `RpcServer.dll` in the plugin folder is loaded as a second RpcServer and the node dies with `Failed to bind to address http://127.0.0.1:10332: address already in use`.
```bash
cd /tmp/neocli-recipe && DOTNET_ROLL_FORWARD=Major dotnet build src/plugins/OracleService -c Release -o b-OracleService
```
```bash
cd /tmp/neocli-recipe && mkdir -p cli/Plugins/OracleService && for f in b-OracleService/*.dll; do [ -n "$(find cli -name "$(basename "$f")" -print -quit)" ] || cp "$f" cli/Plugins/OracleService/; done
```
`AutoStart: true` starts the service with the wallet from `UnlockWallet` once the node key is designated. `Nodes` stays empty: with one oracle its own signature is enough.
```bash
cd /tmp/neocli-recipe && sed 's/"AutoStart": false/"AutoStart": true/' b-OracleService/OracleService.json > cli/Plugins/OracleService/OracleService.json
```
Start the node and fund the account (§4, §5). Until the next step the log repeats `The oracle service is unavailable`. Designate the node key as Oracle (role 8), signed by the committee:
```bash
cd /tmp/neocli-recipe && neo-go contract invokefunction -r http://127.0.0.1:10332 --wallet-config wc.yml -a NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP --force --await 0x49cf4e5378ffcd4dec034fd98a174c5491e395e2 designateAsRole 8 [ key:02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2 ] -- NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP:CalledByEntry
```
Compile and deploy the probe (from the repo root). The log then shows `Oracle started`.
```bash
cd scripts/probes/go-oracle2 && neo-go contract compile -i oracle2.go -c oracle2.yml -o /tmp/neocli-recipe/probe.nef -m /tmp/neocli-recipe/probe.manifest.json
```
```bash
cd /tmp/neocli-recipe && neo-go contract deploy -r http://127.0.0.1:10332 --wallet-config wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn -i probe.nef -m probe.manifest.json --force --await
```
Prints `Contract: 09104d76979896592b389f9e4a8d34ddc6f326bc` (same deployer and NEF give the same hash). Request with 1 GAS for the response:
```bash
cd /tmp/neocli-recipe && neo-go contract invokefunction -r http://127.0.0.1:10332 --wallet-config wc.yml -a Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --force --await 09104d76979896592b389f9e4a8d34ddc6f326bc request string:https://api.github.com/repos/nspcc-dev/neo-go 'string:$.name' string:t1 100000000 -- Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn:CalledByEntry
```
About a second later:
```bash
cd /tmp/neocli-recipe && neo-go contract testinvokefunction -r http://127.0.0.1:10332 09104d76979896592b389f9e4a8d34ddc6f326bc get string:t1
```
Expect `[ByteString "" (code 0 = Success), ByteString "WyJuZW8tZ28iXQ=="]`, i.e. `["neo-go"]`, **compact** (Neo-Express indents it, G55). `node.log` shows `Process oracle request end: … responseCode:Success` and `Built response tx`.

What the full script found (both node versions unless noted): integer → `[119681680]`; object → compact `[{…}]`; no match → `[]` with Success; HTTP 404 → `0x14`; `text/html` → `0x1f`; `https://127.0.0.1` → `0x18`; absolute https redirect followed. **3.10.2 only:** relative redirect → `0x16` Timeout, and a bad filter makes later requests for the same URL fail too (G96). Response netfee with one oracle node: 0.0220765 GAS (3.10.2) / 0.0133 (Huyao on) at genesis policy, 0.0000482 with `setExecFeeFactor 1` (**pico 1, not MainNet policy**, G65; the real MainNet value is 0.00070375, corrected from source 2026-11-30, G72). **Re-run 2026-12-01** with the script fixed to `setExecFeeFactor 10000` (pico read back 10000) and FeePerByte 20: **0.00070375** on 3.10.2 exactly, **0.00041057** with Huyao on. Live MainNet/TestNet have 4 oracle nodes: 0.00173419 for an 8-byte result (`n3-services.md` §1).

## Measured (genesis policy: ExecFeeFactor 30, StoragePrice 100000)
See the table in `knowledge/concepts/n3-core.md` (hardfork section). In short, Huyao on vs off: `mint` sysfee −51 %, netfee −73…76 %, read-only calls up to −82 %, deploy only −0.1 % (the 10 GAS deploy fee dominates).

## Failure modes
- `Could not load file or assembly 'System.ServiceProcess.ServiceController'` → §2 copy step (G86).
- `Cannot read keys when … console input has been redirected` → add `--background` (G86).
- `CS7036 … IIterator.Value(out int)` while building → you built the `v3.10.2` tag; use the `v3.10.2` branch or override the Neo version (G86).
- `Hardfork HF_Iara cannot be configured in ProtocolSettings` → remove it from config (G69).
- `Method not found - getnep17balances` from neo-go → §5 (G86).
- `Failed to bind to address http://127.0.0.1:10332: address already in use` right after adding OracleService, with nothing else on the port → a copy of `RpcServer.dll` in `Plugins/OracleService` (§7).
- `nohup: can't detach from console` in `node.log` (no controlling terminal, e.g. run from a script) → start without `nohup` as in §4.
