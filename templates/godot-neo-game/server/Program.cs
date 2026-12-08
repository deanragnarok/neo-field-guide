// Game server for the Godot template: logs players in by signed message (N3: NEP-20, Neo X: SIWE),
// hands out order ids, and grants the result of a paid action after checking the payment on chain.
// Players only sign to log in and to pay; the server is the only one that calls Grant (it owns the contract).
//
//   dotnet run --project server -- <config.json>        (see config.example.json)
//   dotnet run --project server -- --selftest           (NEP-20 + SIWE checks, no network)
//
// The server never holds a key: it signs through neo-go (--wallet-config) and cast (--account/--password-file,
// or --unlocked on a local Anvil), so the key stays in the wallet file the operator controls.
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using NeoGame.Shared;

if (args.Length > 0 && args[0] == "--selftest") return SelfTest.Run();
if (args.Length != 1) { Console.Error.WriteLine("usage: GameServer <config.json> | --selftest"); return 2; }
var cfg = JsonNode.Parse(File.ReadAllText(args[0]))!.AsObject();
var server = new GameServer(cfg);
await server.RunAsync();
return 0;

sealed class GameServer(JsonObject cfg)
{
    static readonly JsonSerializerOptions J = new() { WriteIndented = false };
    readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(30) };
    readonly ConcurrentDictionary<string, (Nep20Challenge c, DateTimeOffset exp)> n3Challenges = new();
    readonly ConcurrentDictionary<string, (string msg, string address, DateTimeOffset exp)> evmChallenges = new();
    readonly ConcurrentDictionary<string, (string chain, string address)> sessions = new();
    readonly ConcurrentDictionary<string, Order> orders = new();
    readonly ConcurrentDictionary<string, bool> usedTx = new();
    readonly SemaphoreSlim signLock = new(1, 1);   // one server transaction at a time (nonces, neo-go wallet)

    sealed class Order { public required string Id, Chain, Player; public string State = "open"; public string? PayTx, GrantTx, TokenId; }

    JsonObject? N3 => cfg["n3"]?.AsObject();
    JsonObject? NeoX => cfg["neox"]?.AsObject();
    long Now => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    public async Task RunAsync()
    {
        var listener = new HttpListener();
        string prefix = (string?)cfg["listen"] ?? "http://127.0.0.1:18080/";
        listener.Prefixes.Add(prefix);
        listener.Start();
        Console.WriteLine($"game server on {prefix} (n3: {N3 is not null}, neox: {NeoX is not null})");
        while (true)
        {
            var ctx = await listener.GetContextAsync();
            _ = Task.Run(() => Handle(ctx));
        }
    }

    async Task Handle(HttpListenerContext ctx)
    {
        int status = 200; object body;
        try
        {
            var path = ctx.Request.Url!.AbsolutePath;
            ctx.Response.Headers["Access-Control-Allow-Origin"] = "*";   // the web export calls from another origin
            ctx.Response.Headers["Access-Control-Allow-Headers"] = "content-type";
            if (ctx.Request.HttpMethod == "OPTIONS") { ctx.Response.StatusCode = 204; ctx.Response.Close(); return; }
            JsonObject req = ctx.Request.HasEntityBody
                ? JsonNode.Parse(await new StreamReader(ctx.Request.InputStream).ReadToEndAsync())?.AsObject() ?? new()
                : new();
            body = path switch
            {
                "/health" => new { ok = true },
                "/config" => PublicConfig(),
                "/n3/challenge" => N3Challenge(),
                "/n3/login" => N3Login(req),
                "/neox/challenge" => EvmChallenge(req),
                "/neox/login" => EvmLogin(req),
                "/order" => NewOrder(req),
                "/fulfil" => await Fulfil(req),
                _ => throw new Http(404, "no such endpoint")
            };
        }
        catch (Http e) { status = e.Status; body = new { error = e.Message }; }
        catch (Exception e) { status = 400; body = new { error = e.Message }; }
        var bytes = JsonSerializer.SerializeToUtf8Bytes(body, J);
        ctx.Response.StatusCode = status;
        ctx.Response.ContentType = "application/json";
        await ctx.Response.OutputStream.WriteAsync(bytes);
        ctx.Response.Close();
        Console.WriteLine($"{DateTime.UtcNow:HH:mm:ss} {ctx.Request.HttpMethod} {ctx.Request.Url!.AbsolutePath} -> {status}");
    }

    sealed class Http(int status, string msg) : Exception(msg) { public int Status = status; }

    object PublicConfig() => new
    {
        n3 = N3 is null ? null : new { rpc = (string?)N3["rpc"], network = (uint?)N3["network"], mode = (string?)N3["mode"], items = (string?)N3["items"], payTo = PayToN3(), price = (string?)N3["price"], kind = (string?)N3["kind"], unlockCollection = (string?)N3["unlockCollection"] ?? (string?)N3["items"], unlockKind = (string?)N3["unlockKind"] },
        neox = NeoX is null ? null : new { rpc = (string?)NeoX["rpc"], chainId = (long?)NeoX["chainId"], items = (string?)NeoX["items"], price = (string?)NeoX["price"], kind = (string?)NeoX["kind"] }
    };

    string? PayToN3() => (string?)N3?["mode"] == "account" ? (string?)N3?["serverAccount"] : (string?)N3?["items"];

    // ---- login -------------------------------------------------------------------------------------
    object N3Challenge()
    {
        if (N3 is null) throw new Http(404, "N3 not configured");
        var c = Nep20.NewChallenge((string)N3["domain"]!, (uint)N3["network"]!, Now);
        n3Challenges[c.nonce] = (c, DateTimeOffset.UtcNow.AddMinutes(5));   // NEP-20: 5 min
        return c;
    }

    object N3Login(JsonObject req)
    {
        var r = req.Deserialize<Nep20Response>() ?? throw new Http(400, "no response");
        // Single use: remove first, whatever the outcome (NEP-33). Nonce compared as a string (G123).
        if (!n3Challenges.TryRemove(r.nonce?.ToString() ?? "", out var entry) || entry.exp < DateTimeOffset.UtcNow)
            throw new Http(401, "unknown, used or expired challenge");
        try { Nep20.Verify(entry.c, r, Now); }
        catch (ArgumentException e) { throw new Http(401, "login refused: " + e.Message); }
        return NewSession("n3", r.address);
    }

    object EvmChallenge(JsonObject req)
    {
        if (NeoX is null) throw new Http(404, "Neo X not configured");
        string address = (string?)req["address"] ?? throw new Http(400, "address needed");
        if (!Nethereum.Util.AddressUtil.Current.IsValidEthereumAddressHexFormat(address)) throw new Http(400, "not an address");
        string nonce = Siwe.NewNonce();
        string msg = Siwe.Message((string)NeoX["domain"]!, (string)NeoX["uri"]!, address, (long)NeoX["chainId"]!, nonce, DateTimeOffset.UtcNow, TimeSpan.FromMinutes(5));
        evmChallenges[nonce] = (msg, address, DateTimeOffset.UtcNow.AddMinutes(5));
        return new { nonce, message = msg };
    }

    object EvmLogin(JsonObject req)
    {
        string nonce = (string?)req["nonce"] ?? "";
        if (!evmChallenges.TryRemove(nonce, out var e) || e.exp < DateTimeOffset.UtcNow) throw new Http(401, "unknown, used or expired challenge");
        try { Siwe.Verify(e.msg, (string?)req["signature"] ?? "", e.address); }
        catch (ArgumentException ex) { throw new Http(401, "login refused: " + ex.Message); }
        return NewSession("neox", e.address);
    }

    object NewSession(string chain, string address)
    {
        string token = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
        sessions[token] = (chain, address);
        Console.WriteLine($"  login {chain} {address}");
        return new { session = token, chain, address };
    }

    (string chain, string address) Session(JsonObject req) =>
        sessions.TryGetValue((string?)req["session"] ?? "", out var s) ? s : throw new Http(401, "log in first");

    // ---- paid action ---------------------------------------------------------------------------------
    object NewOrder(JsonObject req)
    {
        var (chain, address) = Session(req);
        // 16 random bytes; Neo X uses it as bytes32 (zero-padded on the right by the client: same 32 bytes here).
        string id = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        orders[id] = new Order { Id = id, Chain = chain, Player = address };
        var c = chain == "n3" ? N3! : NeoX!;
        return new
        {
            orderId = id, chain, price = (string?)c["price"], kind = (string?)c["kind"],
            payTo = chain == "n3" ? PayToN3() : (string?)c["items"],
            next = chain == "n3" && (string?)N3!["mode"] == "account"
                ? "Pay the price in GAS to the game server's account, then send the transaction id to /fulfil."
                : "Pay the price to the items contract with this order id, then send the transaction id to /fulfil."
        };
    }

    async Task<object> Fulfil(JsonObject req)
    {
        var (chain, address) = Session(req);
        string id = ((string?)req["orderId"] ?? "").ToLowerInvariant();
        string tx = (string?)req["txid"] ?? throw new Http(400, "txid needed");
        if (!orders.TryGetValue(id, out var o) || o.Player != address) throw new Http(404, "no such order for this player");
        lock (o)
        {
            if (o.State != "open") throw new Http(409, $"order already {o.State}");
            o.State = "checking";
        }
        try
        {
            if (!usedTx.TryAdd(tx.ToLowerInvariant(), true)) throw new Http(409, "this payment was already used");
            await signLock.WaitAsync();
            try
            {
                if (chain == "n3") await FulfilN3(o, tx); else await FulfilNeoX(o, tx);
            }
            finally { signLock.Release(); }
            o.State = "granted";
            return new { orderId = o.Id, payTx = o.PayTx, grantTx = o.GrantTx, tokenId = o.TokenId, state = o.State,
                         next = "Done: the item is yours on chain. The game reads it from the chain, no wallet needed." };
        }
        catch (Exception)
        {
            if (o.State == "checking") o.State = o.PayTx is null ? "open" : "failed";   // unpaid: may retry with another tx
            if (o.PayTx is null) usedTx.TryRemove(tx.ToLowerInvariant(), out _);
            throw;
        }
    }

    // N3 ------------------------------------------------------------------------------------------------
    async Task<JsonNode> N3Rpc(string method, params object[] p)
    {
        var body = JsonSerializer.Serialize(new { jsonrpc = "2.0", id = Random.Shared.Next(), method, @params = p });
        var req = new HttpRequestMessage(HttpMethod.Post, (string)N3!["rpc"]!) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        req.Headers.UserAgent.ParseAdd("neo-field-guide-godot-server/1.0");   // COZ nodes refuse library default agents (G15)
        var res = JsonNode.Parse(await (await http.SendAsync(req)).Content.ReadAsStringAsync())!;
        if (res["error"] is JsonNode err) throw new Http(502, $"{method}: {err["message"]}");
        return res["result"]!;
    }

    async Task<JsonNode> N3AppLog(string tx)
    {
        for (int i = 0; i < 40; i++)
        {
            try { return (await N3Rpc("getapplicationlog", tx))["executions"]![0]!; }
            catch (Http) { await Task.Delay(1500); }   // not in a block yet
        }
        throw new Http(504, "payment transaction not found on chain");
    }

    static string Hash160Hex(string address) =>   // display order (0x…) of an N3 address' script hash
        Neo.Wallets.Helper.ToScriptHash(address, Nep20.AddressVersion).ToString();

    static string B64ToHexRev(string b64) { var b = Convert.FromBase64String(b64); Array.Reverse(b); return "0x" + Convert.ToHexString(b).ToLowerInvariant(); }
    static string B64ToHex(string b64) => Convert.ToHexString(Convert.FromBase64String(b64)).ToLowerInvariant();

    async Task FulfilN3(Order o, string tx)
    {
        const string GAS = "0xd2a4cff31913016155e38e474a2c06d08be276cf";
        var exec = await N3AppLog(tx);
        if ((string?)exec["vmstate"] != "HALT") throw new Http(402, "payment transaction failed (" + exec["vmstate"] + ")");
        var notes = exec["notifications"]!.AsArray();
        string player = Hash160Hex(o.Player), price = (string)N3!["price"]!;
        if ((string?)N3["mode"] == "account")
        {
            // No contract of our own (TestNet budget): the player pays GAS to the server's account.
            // Bound to the order only by the txid (used once) and the payer: fine for a demo, see README.
            string to = Hash160Hex((string)N3["serverAccount"]!);
            bool paid = notes.Any(n => (string?)n!["contract"] == GAS && (string?)n["eventname"] == "Transfer"
                && n["state"]!["value"]!.AsArray() is var v && v[0]!["value"] is JsonNode f && B64ToHexRev((string)f!) == player
                && B64ToHexRev((string)v[1]!["value"]!) == to && (string?)v[2]!["value"] == price);
            if (!paid) throw new Http(402, "no GAS transfer of the price from you to the game server in that transaction");
            o.PayTx = tx;
            // Reward: the server calls the reward token's transfer (a contract it doesn't own needs no deploy).
            // Test run first; then neo-go sends it; then require stack `true` AND the Transfer event (G30).
            string reward = (string)N3["rewardToken"]!, amount = (string)N3["rewardAmount"]!, srv = (string)N3["serverAccount"]!;
            var t = await N3Rpc("invokefunction", reward, "transfer",
                new object[] { new { type = "Hash160", value = Hash160Hex(srv) }, new { type = "Hash160", value = player },
                               new { type = "Integer", value = amount }, new { type = "Any" } },
                new object[] { new { account = Hash160Hex(srv), scopes = "CalledByEntry" } });
            if ((string?)t["state"] != "HALT" || (string?)t["stack"]![0]!["value"]?.ToString() != "true")
                throw new Http(500, "reward transfer would fail: " + (t["exception"] ?? t["stack"]));
            var log = await Run("neo-go", ["contract", "invokefunction", "-r", (string)N3["rpc"]!, "--wallet-config", (string)N3["walletConfig"]!,
                "-a", srv, "--force", "--await", reward.Replace("0x", ""), "transfer", srv, o.Player, amount, "nil", "--", srv + ":CalledByEntry"]);
            string grantTx = ParseNeoGoTx(log);
            var g = await N3AppLog(grantTx);
            bool sent = (string?)g["vmstate"] == "HALT" && g["stack"]?[0]?["value"]?.ToString() == "true"
                && g["notifications"]!.AsArray().Any(n => (string?)n!["eventname"] == "Transfer" && ((string)n["contract"]!).Equals(reward, StringComparison.OrdinalIgnoreCase));
            if (!sent) throw new Http(500, "reward transfer did not go through: " + grantTx);
            o.GrantTx = grantTx; o.TokenId = "reward " + amount + " of " + reward;
            return;
        }
        string items = (string)N3["items"]!;
        bool orderPaid = notes.Any(n => (string?)n!["contract"] == items && (string?)n["eventname"] == "OrderPaid"
            && n["state"]!["value"]!.AsArray() is var v && B64ToHex((string)v[0]!["value"]!) == o.Id
            && B64ToHexRev((string)v[1]!["value"]!) == player);
        if (!orderPaid) throw new Http(402, "no OrderPaid event for this order and player in that transaction");
        o.PayTx = tx;
        // Free test run first (the node runs it, nothing is sent), then send through neo-go.
        string owner = (string)N3["serverAccount"]!;
        var test = await N3Rpc("invokefunction", items, "grant",
            new object[] { new { type = "ByteArray", value = Convert.ToBase64String(Convert.FromHexString(o.Id)) }, new { type = "String", value = (string)N3["kind"]! } },
            new object[] { new { account = Hash160Hex(owner), scopes = "CalledByEntry" } });
        if ((string?)test["state"] != "HALT") throw new Http(500, "grant would fail: " + test["exception"]);
        var outp = await Run("neo-go", ["contract", "invokefunction", "-r", (string)N3["rpc"]!, "--wallet-config", (string)N3["walletConfig"]!,
            "-a", owner, "--force", "--await", items, "grant", "bytes:" + o.Id, "string:" + (string)N3["kind"]!, "--", owner + ":CalledByEntry"]);
        string gtx = ParseNeoGoTx(outp);
        var ge = await N3AppLog(gtx);
        var granted = ge["notifications"]!.AsArray().FirstOrDefault(n => (string?)n!["contract"] == items && (string?)n["eventname"] == "ItemGranted");
        if ((string?)ge["vmstate"] != "HALT" || granted is null) throw new Http(500, "grant failed on chain: " + gtx + " " + ge["exception"]);
        o.GrantTx = gtx; o.TokenId = B64ToHex((string)granted["state"]!["value"]![2]!["value"]!);
    }

    static string ParseNeoGoTx(string output)
    {
        foreach (var line in output.Split('\n'))
        {
            var t = line.Trim();
            if (t.StartsWith("Sent invocation transaction ")) return "0x" + t["Sent invocation transaction ".Length..].Trim().TrimStart('0', 'x');
            if (t.Length == 64 && t.All(Uri.IsHexDigit)) return "0x" + t;
        }
        var m = System.Text.RegularExpressions.Regex.Match(output, "(?:Hash|hash|transaction)[^0-9a-f]*([0-9a-f]{64})");
        if (m.Success) return "0x" + m.Groups[1].Value;
        throw new Http(500, "could not read the transaction id from neo-go: " + output[..Math.Min(400, output.Length)]);
    }

    // Neo X ---------------------------------------------------------------------------------------------
    static readonly string OrderPaidTopic = "0x" + Convert.ToHexString(Nethereum.Util.Sha3Keccack.Current.CalculateHash(Encoding.UTF8.GetBytes("OrderPaid(bytes32,address,uint256)"))).ToLowerInvariant();
    static readonly string ItemGrantedTopic = "0x" + Convert.ToHexString(Nethereum.Util.Sha3Keccack.Current.CalculateHash(Encoding.UTF8.GetBytes("ItemGranted(bytes32,address,uint256,string)"))).ToLowerInvariant();

    async Task<JsonNode?> EvmRpc(string method, params object[] p)
    {
        var body = JsonSerializer.Serialize(new { jsonrpc = "2.0", id = Random.Shared.Next(), method, @params = p });
        var res = JsonNode.Parse(await (await http.PostAsync((string)NeoX!["rpc"]!, new StringContent(body, Encoding.UTF8, "application/json"))).Content.ReadAsStringAsync())!;
        if (res["error"] is JsonNode err) throw new Http(502, $"{method}: {err["message"]}");
        return res["result"];
    }

    async Task<JsonNode> EvmReceipt(string tx)
    {
        for (int i = 0; i < 40; i++)
        {
            var r = await EvmRpc("eth_getTransactionReceipt", tx);
            if (r is not null) return r;
            await Task.Delay(1500);
        }
        throw new Http(504, "payment transaction not found on chain");
    }

    async Task FulfilNeoX(Order o, string tx)
    {
        string items = ((string)NeoX!["items"]!).ToLowerInvariant();
        var rc = await EvmReceipt(tx);
        if ((string?)rc["status"] != "0x1") throw new Http(402, "payment transaction reverted");
        string orderTopic = "0x" + o.Id.PadRight(64, '0');
        string playerTopic = "0x" + o.Player[2..].ToLowerInvariant().PadLeft(64, '0');
        bool paid = rc["logs"]!.AsArray().Any(l => ((string)l!["address"]!).ToLowerInvariant() == items
            && l["topics"]!.AsArray() is var t && t.Count == 3 && (string?)t[0] == OrderPaidTopic
            && (string?)t[1] == orderTopic && ((string)t[2]!).ToLowerInvariant() == playerTopic);
        if (!paid) throw new Http(402, "no OrderPaid event for this order and player in that transaction");
        o.PayTx = tx;
        var signer = NeoX["castAccount"] is JsonNode acct
            ? new[] { "--account", (string)acct!, "--password-file", (string)NeoX["castPasswordFile"]! }
            : new[] { "--unlocked", "--from", (string)NeoX["serverAddress"]! };   // local Anvil only
        string rpc = (string)NeoX["rpc"]!, kind = (string)NeoX["kind"]!;
        // Simulate first (decoded revert in the error), then send with Neo X fees: tip >= 20 gwei, cap >= 40 (G7, G66).
        await Run("cast", ["call", items, "grant(bytes32,string)(uint256)", orderTopic, kind, "--from", (string)NeoX["serverAddress"]!, "--rpc-url", rpc]);
        var outp = await Run("cast", ["send", items, "grant(bytes32,string)", orderTopic, kind, "--rpc-url", rpc,
            "--priority-gas-price", "20gwei", "--gas-price", "40gwei", "--json", .. signer]);
        var j = JsonNode.Parse(outp)!;
        var data = j["schema_version"] is not null ? j["data"]! : j;   // Foundry 1.10 envelope (G104)
        string gtx = (string)data["transactionHash"]!;
        var gr = await EvmReceipt(gtx);
        var log = gr["logs"]!.AsArray().FirstOrDefault(l => ((string)l!["address"]!).ToLowerInvariant() == items && (string?)l["topics"]![0] == ItemGrantedTopic);
        if ((string?)gr["status"] != "0x1" || log is null) throw new Http(500, "grant failed on chain: " + gtx);
        o.GrantTx = gtx;
        o.TokenId = new System.Numerics.BigInteger(Convert.FromHexString(((string)log["data"]!)[2..66]), isUnsigned: true, isBigEndian: true).ToString();
    }

    static async Task<string> Run(string file, string[] args)
    {
        var psi = new ProcessStartInfo(file) { RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        var so = p.StandardOutput.ReadToEndAsync(); var se = p.StandardError.ReadToEndAsync();
        await p.WaitForExitAsync();
        string all = (await so) + (await se);
        if (p.ExitCode != 0) throw new Http(500, $"{file} failed: {all[..Math.Min(600, all.Length)]}");
        return all;
    }
}

static class SelfTest
{
    public static int Run()
    {
        int fails = 0;
        void Check(string name, bool ok) { Console.WriteLine((ok ? "PASS " : "FAIL ") + name); if (!ok) fails++; }
        bool Throws(Action a) { try { a(); return false; } catch (ArgumentException) { return true; } }
        // NeoLine v5.9.10 neo3-sign-data.spec.ts acceptance vector (key = P-256 generator, private key 1: public test key)
        var data = Nep20.SignData("1234567890123456789", 1710000001, 894710606, "NVHt5YtAnadMwntAVAJLUy36M2nLYKHUeK", "Authentication", "test.nexo.example");
        Check("NEP-20 sign data = NeoLine vector", Convert.ToHexString(data).ToLowerInvariant() ==
            "1581e97df41022118187ec654e33543566de052617e55519358c3885e049e3d3e07efe7e0e41757468656e7469636174696f6e11746573742e6e65786f2e6578616d706c65");
        var c = new Nep20Challenge("Authentication", "Signature", ["ECDSA-P256"], "test.nexo.example", [894710606], "1234567890123456789", 1710000000);
        var r = new Nep20Response("ECDSA-P256", 894710606, "036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296",
            "NVHt5YtAnadMwntAVAJLUy36M2nLYKHUeK", "1234567890123456789", 1710000001,
            "SQulFepdhnVtCN5tebiE0/lMHPESOyCo9noxrmBDi+Nbw6WURIR3WfnPKo6I/2r7QXeV8numITL7RJUCuG3XJA==");
        Check("NeoLine vector signature verifies", !Throws(() => Nep20.Verify(c, r, 1710000001)));
        Check("other domain refused", Throws(() => Nep20.Verify(c with { domain = "evil.example" }, r, 1710000001)));
        Check("other timestamp refused", Throws(() => Nep20.Verify(c, r with { timestamp = 1710000002 }, 1710000002)));
        Check("network not offered refused", Throws(() => Nep20.Verify(c, r with { network = 860833102 }, 1710000001)));
        Check("other address refused", Throws(() => Nep20.Verify(c, r with { address = "NeE74mYMVjMmF7pCo78ohvT9G8j8qTiVxU" }, 1710000001)));
        Check("stale response refused", Throws(() => Nep20.Verify(c, r, 1710000001 + 301)));
        // Round trip with a key made here (private key 1 again: public test key, never for anything real)
        var key = new Neo.Wallets.KeyPair(Convert.FromHexString("0000000000000000000000000000000000000000000000000000000000000001"));
        var c2 = Nep20.NewChallenge("game.example", 894710606, 1710000000);
        var r2 = Nep20.Sign(c2, 894710606, key, 1710000005);
        Check("in-engine NEP-20 signature verifies", !Throws(() => Nep20.Verify(c2, r2, 1710000005)));
        Check("signer address = vector address", r2.address == "NVHt5YtAnadMwntAVAJLUy36M2nLYKHUeK");
        // SIWE with Anvil's first published dev key (local only)
        var k = new Nethereum.Signer.EthECKey("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
        string addr = k.GetPublicAddress();
        string msg = Siwe.Message("game.example", "https://game.example", addr, 12227332, Siwe.NewNonce(), DateTimeOffset.UtcNow, TimeSpan.FromMinutes(5));
        string sig = new Nethereum.Signer.EthereumMessageSigner().EncodeUTF8AndSign(msg, k);
        Check("SIWE signature verifies", !Throws(() => Siwe.Verify(msg, sig, addr)));
        Check("SIWE other message refused", Throws(() => Siwe.Verify(msg + " ", sig, addr)));
        Check("SIWE other address refused", Throws(() => Siwe.Verify(msg, sig, "0x70997970C51812dc3A010C7d01b50e0d17dc79C8")));
        Console.WriteLine($"{(fails == 0 ? "all" : (11 - fails).ToString())} passed, {fails} failed");
        return fails == 0 ? 0 : 1;
    }
}
