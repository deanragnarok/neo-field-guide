// Headless end-to-end test: godot --headless --path game -- --test <test-config.json>
// Runs the three patterns against a real chain + the game server, prints PASS/FAIL lines, exits with the failure count.
using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;
using Godot;
using NeoGame.Shared;

namespace NeoGame.Tests;

public static class HeadlessTest
{
    static int fails, passes;
    static void Check(string name, bool ok, string detail = "")
    {
        if (ok) passes++; else fails++;
        GD.Print($"{(ok ? "PASS" : "FAIL")} {name}{(detail.Length > 0 ? " — " + detail : "")}");
    }

    static string Env(string name) => System.Environment.GetEnvironmentVariable(name) ?? throw new ArgumentException("env " + name + " not set");

    public static async Task<int> RunAsync(string configPath)
    {
        try
        {
            var t = JsonNode.Parse(File.ReadAllText(configPath))!.AsObject();
            GD.Print($"Godot {Engine.GetVersionInfo()["string"]}, .NET {System.Environment.Version}, test {configPath}");
            var server = new ServerApi((string)t["server"]!);
            var flow = new GameFlow(server);
            flow.Say += m => GD.Print("  [game] " + m);
            await flow.InitAsync();
            string chain = (string)t["chain"]!;
            bool expectLockedFirst = (bool?)t["expectLockedFirst"] ?? true, expectUnlockedAfter = (bool?)t["expectUnlockedAfter"] ?? true;

            if (chain == "n3")
            {
                var w = new N3FileWallet(flow.N3!, Env("GAME_TEST_N3_WALLET"), Env("GAME_TEST_N3_PASSWORD"), (string)t["player"]!);
                // Login refused when the signed response doesn't match (timestamp changed after signing)
                var c = (await server.PostAsync("/n3/challenge")).Deserialize<Nep20Challenge>()!;
                var bad = (await w.AuthenticateAsync(c)) with { timestamp = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 7 };
                Check("N3 login with a tampered response refused", await Status(() => server.PostAsync("/n3/login", bad)) == 401);
                var good = await w.AuthenticateAsync(c);
                Check("N3 challenge is single use", await Status(() => server.PostAsync("/n3/login", good)) == 401);
                await flow.LoginN3Async(w);
                Check("N3 login (NEP-20 signed in engine, checked by the server)", flow.Player == w.Address, flow.Player ?? "");
                await Patterns(flow, server, chain, expectLockedFirst, expectUnlockedAfter, () => flow.BuyN3Async(w));
                if (t["otherPlayer"] is JsonNode op)
                {
                    bool expect = (bool?)t["otherExpectUnlocked"] ?? false;
                    var (cnt, _, unl) = await flow.ItemsAsync("n3", (string)op!);
                    Check(expect ? "an account that holds the collection reads as unlocked" : "someone else's account stays locked", unl == expect, $"{op}: {cnt} token(s)");
                }
            }
            else
            {
                var x = flow.Config["neox"]!.AsObject();
                IEvmWallet w = t["castAccount"] is JsonNode acct
                    ? new CastWallet(GameFlow.RpcList(x["rpc"])[0], (string)acct!, Env("GAME_TEST_CAST_PASSWORD_FILE"))
                    : new EvmKeyWallet(GameFlow.RpcList(x["rpc"])[0], (long)x["chainId"]!, Env("GAME_TEST_EVM_KEY"));
                var c = await server.PostAsync("/neox/challenge", new { address = w.Address });
                string other = await w.SignMessageAsync((string)c["message"]! + "\nextra");
                Check("Neo X login with a signature over another message refused", await Status(() => server.PostAsync("/neox/login", new { nonce = (string)c["nonce"]!, signature = other })) == 401);
                await flow.LoginNeoXAsync(w);
                Check("Neo X login (SIWE, personal_sign, checked by the server)", string.Equals(flow.Player, w.Address, StringComparison.OrdinalIgnoreCase), flow.Player ?? "");
                await FeeProbe(flow.NeoX!);
                await Patterns(flow, server, chain, expectLockedFirst, expectUnlockedAfter, () => flow.BuyNeoXAsync(w));
            }
            Check("logged-out client can't order", await Status(() => new ServerApi((string)t["server"]!).OrderAsync()) == 401);
        }
        catch (Exception e) { Check("no unexpected error", false, e.GetType().Name + ": " + e.Message); }
        GD.Print($"{passes} passed, {fails} failed");
        return fails;
    }

    static async Task Patterns(GameFlow flow, ServerApi server, string chain, bool expectLockedFirst, bool expectUnlockedAfter, Func<Task<JsonObject>> buy)
    {
        var (count0, kinds0, unlocked0) = await flow.ItemsAsync(chain, flow.Player!);
        Check("read items before buying (no wallet)", unlocked0 == !expectLockedFirst, $"{count0} token(s) [{string.Join(",", kinds0)}]");
        var res = await buy();
        string orderId = (string)res["orderId"]!, payTx = (string)res["payTx"]!;
        Check("paid action granted by the server", (string?)res["state"] == "granted", $"token {res["tokenId"]}, pay {payTx}, grant {res["grantTx"]}");
        Check("same order can't be granted twice", await Status(() => server.FulfilAsync(orderId, payTx)) == 409);
        var order2 = await server.OrderAsync();
        Check("same payment can't pay for a second order", await Status(() => server.FulfilAsync((string)order2["orderId"]!, payTx)) == 409);
        var (count1, kinds1, unlocked1) = await flow.ItemsAsync(chain, flow.Player!);
        Check("item unlocked after the grant (read from chain)", unlocked1 == expectUnlockedAfter, $"{count1} token(s) [{string.Join(",", kinds1)}]");
        if (chain != "n3" || (string?)flow.Config["n3"]!["mode"] != "account")
            Check("one more item than before", count1 == count0 + 1, $"{count0} → {count1}");
    }

    // What Nethereum would pick for fees on its own (G7/G66): printed, not sent.
    static async Task FeeProbe(NeoXChain x)
    {
        try
        {
            var simple = await x.Web3.FeeSuggestion.GetSimpleFeeSuggestionStrategy().SuggestFeeAsync();
            GD.Print($"  [probe] Nethereum SimpleFeeSuggestion: tip {simple.MaxPriorityFeePerGas / NeoXChain.Gwei} gwei, max {simple.MaxFeePerGas / NeoXChain.Gwei} gwei");
            var tp = await x.Web3.FeeSuggestion.GetTimePreferenceFeeSuggestionStrategy().SuggestFeesAsync();
            if (tp.Length > 0) GD.Print($"  [probe] Nethereum TimePreference (fastest): tip {(decimal)tp[0].MaxPriorityFeePerGas!.Value / 1e9m} gwei, max {(decimal)tp[0].MaxFeePerGas!.Value / 1e9m} gwei");
            var (tip, cap) = await x.FeesAsync();
            GD.Print($"  [probe] game's own fees: tip {tip / NeoXChain.Gwei} gwei, max {cap / NeoXChain.Gwei} gwei");
        }
        catch (Exception e) { GD.Print("  [probe] fee suggestion failed: " + e.Message); }
    }

    static async Task<int> Status(Func<Task> call)
    {
        try { await call(); return 200; }
        catch (ServerApi.ServerError e) { GD.Print($"  [server] {e.Status}: {e.Message}"); return e.Status; }
    }
}
