using System.Numerics;
using Neo;
using Neo.Json;
using Neo.Network.P2P.Payloads;
using Neo.Network.RPC;
using Neo.SmartContract.Native;
using Neo.VM;
using Neo.Wallets;
using Neo.Extensions;

namespace NeoGame;

// N3 reads and payments with Neo's own .NET libraries (Neo.Network.RPC.RpcClient 3.11.3). Reads need no wallet.
public sealed class N3Chain
{
    public readonly RpcClient Rpc;
    public readonly ProtocolSettings Settings;
    public readonly uint Network;

    public N3Chain(string rpcUrl, uint network)
    {
        Network = network;
        Settings = ProtocolSettings.Default with { Network = network, AddressVersion = 0x35 };
        Rpc = new RpcClient(new Uri(rpcUrl), null, null, Settings);
    }

    public UInt160 ToHash(string addressOrHash) => addressOrHash.StartsWith("0x") ? UInt160.Parse(addressOrHash) : addressOrHash.ToScriptHash(0x35);

    // Before paying anything: the node's network must be the one the game was built for.
    public async Task CheckNetworkAsync()
    {
        var v = await Rpc.GetVersionAsync();
        if (v.Protocol.Network != Network) throw new InvalidOperationException($"RPC node is on network {v.Protocol.Network}, the game expects {Network}");
    }

    async Task<JToken> InvokeRead(UInt160 contract, string method, params JToken[] args)
    {
        var res = await Rpc.RpcSendAsync("invokefunction", new JString(contract.ToString()), new JString(method), new JArray(args));
        if (res["state"]!.AsString() != "HALT") throw new InvalidOperationException($"{method} failed: {res["exception"]?.AsString()}");
        return res;
    }

    static JObject Hash160Arg(UInt160 h) => new() { ["type"] = "Hash160", ["value"] = h.ToString() };

    // Pattern 2: what does this player own? Count + the kinds (from NEP-11 properties) when the collection has them.
    public async Task<(BigInteger count, List<string> kinds)> ItemsOfAsync(string collection, string player, bool readKinds, int max = 50)
    {
        UInt160 c = ToHash(collection), p = ToHash(player);
        var bal = await InvokeRead(c, "balanceOf", Hash160Arg(p));
        BigInteger count = BigInteger.Parse(bal["stack"]![0]!["value"]!.AsString());
        var kinds = new List<string>();
        if (!readKinds || count == 0) return (count, kinds);
        // tokensOf returns an iterator: page it with traverseiterator (needs RPC sessions, on by default in NeoGo and neo-cli).
        var res = await InvokeRead(c, "tokensOf", Hash160Arg(p));
        string session = res["session"]!.AsString(), id = res["stack"]![0]!["id"]!.AsString();
        var items = (JArray)await Rpc.RpcSendAsync("traverseiterator", new JString(session), new JString(id), new JNumber(max));
        try { await Rpc.RpcSendAsync("terminatesession", new JString(session)); } catch { /* best effort */ }
        foreach (var it in items)
        {
            var props = await InvokeRead(c, "properties", new JObject { ["type"] = "ByteArray", ["value"] = it!["value"]!.AsString() });
            foreach (var kv in (JArray)props["stack"]![0]!["value"]!)
                if (Dec(kv!["key"]!["value"]!.AsString()) == "kind") kinds.Add(Dec(kv["value"]!["value"]!.AsString()));
        }
        return (count, kinds);
    }

    static string Dec(string b64) => System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(b64));

    // Rule from the KB (SKILL.md): ask the chain whether a payee is a contract before sending it anything.
    public async Task<bool> IsContractAsync(string hash)
    {
        try { await Rpc.GetContractStateAsync(hash); return true; }
        catch (RpcException) { return false; }
    }

    // Pattern 3, player side: GAS.transfer(player, payTo, amount, data) + ASSERT (= abortOnFail: a `false` FAULTs, G30).
    public static byte[] GasTransferScript(UInt160 from, UInt160 to, BigInteger amount, byte[]? data)
    {
        using var sb = new ScriptBuilder();
        sb.EmitDynamicCall(NativeContract.GAS.Hash, "transfer", from, to, amount, data);
        sb.Emit(OpCode.ASSERT);
        return sb.ToArray();
    }

    // Free test run on the node before the wallet signs (catches a wrong price, a used order id, an empty balance).
    public async Task<(string state, string? exception, long gas)> TestRunAsync(byte[] script, Signer[] signers)
    {
        var r = await Rpc.InvokeScriptAsync(script, signers);
        return (r.State.ToString(), r.Exception, r.GasConsumed);
    }

    public async Task<(string vmstate, JArray notifications)> WaitAppLogAsync(UInt256 tx, int seconds = 60)
    {
        for (int i = 0; i < seconds; i++)
        {
            try
            {
                var log = await Rpc.RpcSendAsync("getapplicationlog", new JString(tx.ToString()));
                var e = log["executions"]![0]!;
                return (e["vmstate"]!.AsString(), (JArray)e["notifications"]!);
            }
            catch (RpcException) { await Task.Delay(1000); }
        }
        throw new TimeoutException("transaction not in a block after " + seconds + " s");
    }
}
