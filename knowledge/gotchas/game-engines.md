# Gotchas: game engines (Godot)

Read when building a game client that talks to N3 or Neo X: Godot (C# or GDScript), or any .NET game runtime. Recipe: `recipes/godot-neo-game.md`; template: `templates/godot-neo-game`; background: `knowledge/concepts/game-engines.md`.

<a id="g162"></a>
### G162 · Godot / .NET
**Gotcha:** **Godot's C# build can't export to the web, and its default .NET target is too old for Neo's client library.** (1) Godot 4.7.2 refuses a Web export of a C#/.NET project ("Exporting to Web is currently not supported in Godot 4 when using C#/.NET"); PR #106125 ("[.NET] Add web export support") is still open. (2) Godot 4.7 makes `net8.0` projects, but `Neo.Network.RPC.RpcClient` and `Neo` 3.11.3 target **net10.0 only** (3.7.5 was the last net8.0 build, too old for current hardforks). (3) On a machine with only .NET 11, a net10.0 game fails to load the runtime unless it rolls forward.

**Fix:** In the game's `.csproj` (Godot.NET.Sdk 4.7.2): `<TargetFramework>net10.0</TargetFramework>`, `<RollForward>Major</RollForward>`, `<EnableDynamicLoading>true</EnableDynamicLoading>`; Godot 4.8 requires net10.0 anyway. For the browser, write the web build in **GDScript** (standard Godot, not .NET) and reach the wallet through `JavaScriptBridge` + a small JS file (`templates/godot-neo-game/web/neo_bridge.js`); keep the game server shared. Export with the Web templates (`web_nothreads_release.zip`, from the 1.28 GB `export_templates.tpz`; extract only `templates/web*`), `variant/thread_support=false` so no COOP/COEP headers are needed. Host the web build on your own domain, not a shared NeoFS gateway origin, because `neo_bridge.js` connects the player's wallet there (G177).

**Confirmed:** 2026-12-08: Godot 4.7.2 .NET headless with net10.0 + RollForward ran `Neo.Network.RPC.RpcClient` 3.11.3 and Nethereum 7.1.0 on .NET 11.0.0 (`runtime 11.0.0` printed in-engine; `scripts/verify_godot_game.sh`). Web export: standard Godot 4.7.2 GDScript build ran in headless Chromium (SwiftShader WebGL 2) with stand-in NEP-21 and EIP-1193 wallets. C# web export state from the Godot source/docs and PR #106125 (research 2026-12-08, not tried).

<a id="g163"></a>
### G163 · Godot / GDScript JSON
**Gotcha:** **GDScript's `JSON.parse_string` turns every number into a float, and `JSON.stringify` then writes it back as `894710606.0`.** A wallet response passed through GDScript to a strict server fails: the template's C# server (System.Text.Json) answered `The JSON value could not be converted to System.UInt32. Path: $.network` to a NEP-20 login whose `network` and `timestamp` had made the round trip. Big integers (uint64 nonces, wei amounts above 2^53) also lose precision as floats.

**Fix:** Convert integer fields back with `int()` before `JSON.stringify` (`resp.network = int(resp.network)`), and keep nonces, token amounts and wei values as **strings** end to end (the NEP-20 nonce already is one, G123). Read hex quantities with `"0x…".hex_to_int()` (int64: fine for prices, not for arbitrary balances).

**Confirmed:** 2026-12-08, Godot 4.7.2 web build: `scripts/verify_godot_game.sh` step 4 (N3) failed with that server error; with the two `int()` conversions the login passed.
