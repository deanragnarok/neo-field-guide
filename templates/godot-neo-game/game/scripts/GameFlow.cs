using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;
using Neo.Network.P2P.Payloads;
using NeoGame.Shared;

namespace NeoGame;

// The three patterns, with no UI: the scene (Main.cs) and the headless test (test/HeadlessTest.cs) both drive this.
//   1. LoginN3 / LoginNeoX : wallet login by signed message, checked by the game server
//   2. ItemsAsync         : read what the player owns from the chain (no wallet), unlock the item
//   3. BuyN3 / BuyNeoX    : the player pays; the game server checks the payment and grants the result
// `Say` reports every step in plain words, including what happens next off-chain (SKILL.md rule).
public sealed class GameFlow(ServerApi server)
{
    public JsonObject Config = new();
    public N3Chain? N3;
    public NeoXChain? NeoX;
    public string? Chain, Player;
    public event Action<string>? Say;
    void Tell(string s) => Say?.Invoke(s);

    public async Task InitAsync()
    {
        Config = await server.ConfigAsync();
        if (Config["n3"] is JsonObject n) N3 = new N3Chain(RpcList(n["rpc"]), (uint)n["network"]!);
        if (Config["neox"] is JsonObject x) NeoX = new NeoXChain(RpcList(x["rpc"])[0], (long)x["chainId"]!);
    }

    // "rpc" is one URL or a list of URLs (several nodes, G181).
    public static string[] RpcList(JsonNode? n) => n is JsonArray a ? a.Select(v => (string)v!).ToArray() : n is null ? [] : [(string)n!];

    JsonObject C(string chain) => Config[chain]!.AsObject();

    // ---- 1. login ------------------------------------------------------------------------------------
    public async Task LoginN3Async(IN3Wallet wallet)
    {
        Tell("Asking the game server for a login challenge…");
        var c = (await server.PostAsync("/n3/challenge")).Deserialize<Nep20Challenge>()!;
        Tell($"Sign the login message in your wallet. It proves you own {wallet.Address}; it costs nothing and sends no transaction.");
        var r = await wallet.AuthenticateAsync(c);
        var s = await server.PostAsync("/n3/login", r);
        server.SetSession((string)s["session"]!);
        Chain = "n3"; Player = (string)s["address"]!;
        Tell($"Logged in as {Player}. The server checked your signature; your items are read from the chain next.");
    }

    public async Task LoginNeoXAsync(IEvmWallet wallet)
    {
        Tell("Asking the game server for a login message…");
        var c = await server.PostAsync("/neox/challenge", new { address = wallet.Address });
        Tell($"Sign the login message in your wallet. It proves you own {wallet.Address}; it costs nothing and sends no transaction.");
        string sig = await wallet.SignMessageAsync((string)c["message"]!);
        var s = await server.PostAsync("/neox/login", new { nonce = (string)c["nonce"]!, signature = sig });
        server.SetSession((string)s["session"]!);
        Chain = "neox"; Player = (string)s["address"]!;
        Tell($"Logged in as {Player}. The server checked your signature; your items are read from the chain next.");
    }

    // ---- 2. read owned items (no wallet) --------------------------------------------------------------
    public async Task<(BigInteger count, List<string> kinds, bool unlocked)> ItemsAsync(string chain, string player)
    {
        var c = C(chain);
        if (chain == "n3")
        {
            string collection = (string?)c["unlockCollection"] ?? (string)c["items"]!;
            string? kind = (string?)c["unlockKind"];
            var (count, kinds) = await N3!.ItemsOfAsync(collection, player, kind is not null);
            bool unlocked = kind is null ? count > 0 : kinds.Contains(kind);
            Tell(unlocked ? $"Unlocked: you hold {(kind ?? "an item")} ({count} token(s) in {collection})." : $"Locked: you don't hold {(kind ?? "an item")} from {collection} yet.");
            return (count, kinds, unlocked);
        }
        else
        {
            string kind = (string)c["kind"]!;
            var (count, kinds) = await NeoX!.ItemsOfAsync((string)c["items"]!, player, true);
            bool unlocked = kinds.Contains(kind);
            Tell(unlocked ? $"Unlocked: you hold a {kind} ({count} item(s))." : $"Locked: you don't hold a {kind} yet.");
            return (count, kinds, unlocked);
        }
    }

    // ---- 3. paid action through the game server ---------------------------------------------------------
    public async Task<JsonObject> BuyN3Async(IN3Wallet wallet)
    {
        await N3!.CheckNetworkAsync();
        var order = await server.OrderAsync();
        string payTo = (string)order["payTo"]!, orderId = (string)order["orderId"]!;
        BigInteger price = BigInteger.Parse((string)order["price"]!);
        bool accountMode = (string?)C("n3")["mode"] == "account";
        if (!accountMode && !await N3.IsContractAsync(payTo)) throw new InvalidOperationException($"{payTo} is not a contract on this network: not paying it");
        var from = N3.ToHash(wallet.Address);
        byte[] script = N3Chain.GasTransferScript(from, N3.ToHash(payTo), price, Convert.FromHexString(orderId));
        var signers = new[] { new Signer { Account = from, Scopes = WitnessScope.CalledByEntry } };   // narrowest scope
        var (state, exc, sysfee) = await N3.TestRunAsync(script, signers);
        if (state != "HALT") throw new InvalidOperationException($"The test run fails ({exc}): the payment would FAULT and still cost its fees. Not sending.");
        long netfee = await N3.NetworkFeeAsync(script);
        Tell($"Approve the payment of {Gas(price)} GAS in your wallet (order {orderId[..8]}…). Fee about {Gas(sysfee + netfee)} GAS (system {Gas(sysfee)} + network {Gas(netfee)}); your wallet shows the exact amount.");
        var tx = await wallet.InvokeAsync(script, signers);
        Tell($"Payment sent ({tx}). Waiting for the next block (about 15 s on N3)…");
        var log = await N3.WaitAppLogAsync(tx);
        if (log is null)
            throw new InvalidOperationException($"Outcome unknown: don't pay again. Your transaction is {tx}; check it in an explorer (wait past its ValidUntilBlock: a transaction not in a block by then never will be).");
        if (log.Value.vmstate != "HALT")
            throw new InvalidOperationException($"The payment failed on chain ({log.Value.vmstate}: {log.Value.exception}). Nothing was bought; the transaction fee was still spent. Transaction {tx}.");
        Tell("Payment confirmed. The game server now checks it and creates your item; that takes one more block.");
        var res = await server.FulfilAsync(orderId, tx.ToString());
        Tell($"{res["next"]} (server tx {res["grantTx"]}).");
        return res;
    }

    public async Task<JsonObject> BuyNeoXAsync(IEvmWallet wallet)
    {
        await NeoX!.CheckChainAsync();
        var order = await server.OrderAsync();
        string payTo = (string)order["payTo"]!, orderId = (string)order["orderId"]!;
        BigInteger price = BigInteger.Parse((string)order["price"]!);
        if (!await NeoX.HasCodeAsync(payTo)) throw new InvalidOperationException($"{payTo} has no code on this chain: not paying it");
        byte[] id32 = new byte[32]; Convert.FromHexString(orderId).CopyTo(id32, 0);
        string data = NeoXChain.PayCallData(id32);
        await NeoX.SimulateAsync(wallet.Address, payTo, price, data);
        var (tip, cap) = await NeoX.FeesAsync();
        Tell($"Approve the payment of {Gas(price, 18)} GAS in your wallet (fee tip {tip / NeoXChain.Gwei} gwei, max {cap / NeoXChain.Gwei} gwei).");
        string tx = await wallet.SendTransactionAsync(payTo, price, data, tip, cap);
        Tell($"Payment sent ({tx}). Waiting for the block (a few seconds on Neo X)…");
        var rc = await NeoX.WaitReceiptAsync(tx)
            ?? throw new InvalidOperationException($"Outcome unknown: don't pay again. Your transaction is {tx}; check it in an explorer.");
        if (rc.Status.Value != 1) throw new InvalidOperationException($"The payment reverted on chain. Nothing was bought; the gas fee was still spent. Transaction {tx}.");
        Tell("Payment confirmed. The game server now checks it and creates your item; that takes one more block.");
        var res = await server.FulfilAsync(orderId, tx);
        Tell($"{res["next"]} (server tx {res["grantTx"]}).");
        return res;
    }

    static string Gas(BigInteger v, int decimals = 8) => ((decimal)v / (decimal)BigInteger.Pow(10, decimals)).ToString("0.########");
}
