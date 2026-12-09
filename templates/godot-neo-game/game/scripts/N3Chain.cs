using System.Numerics;
using Neo;
using Neo.Json;
using Neo.Network.P2P.Payloads;
using Neo.Network.RPC;
using Neo.SmartContract;
using Neo.SmartContract.Native;
using Neo.VM;
using Neo.Wallets;
using Neo.Extensions;

namespace NeoGame;

// N3 reads and payments with Neo's own .NET libraries (Neo.Network.RPC.RpcClient 3.11.3). Reads need no wallet.
// Several RPC nodes: every read fails over to the next node when one refuses the connection, times out or answers
// 5xx / not JSON, and keeps the one that answered (G181: public TestNet nodes drop out for minutes, mid-session too).
// An RpcException is the node's answer (unknown contract, unknown transaction) and is not retried elsewhere.
public sealed class N3Chain
{
    readonly RpcClient[] clients;
    int current;
    public RpcClient Rpc => clients[current];          // the node that last answered (a wallet sends through it)
    public readonly ProtocolSettings Settings;
    public readonly uint Network;

    public N3Chain(IEnumerable<string> rpcUrls, uint network)
    {
        Network = network;
        Settings = ProtocolSettings.Default with { Network = network, AddressVersion = 0x35 };
        clients = rpcUrls.Select(u => new RpcClient(new Uri(u), null, null, Settings)).ToArray();
        if (clients.Length == 0) throw new ArgumentException("no N3 RPC configured");
    }

    async Task<T> Read<T>(Func<RpcClient, Task<T>> call)
    {
        Exception? last = null;
        for (int k = 0; k < clients.Length; k++)
        {
            int i = (current + k) % clients.Length;
            try { var r = await call(clients[i]); current = i; return r; }
            catch (RpcException) { current = i; throw; }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or FormatException) { last = e; }
        }
        throw new HttpRequestException("no N3 RPC node answered: " + last?.Message, last);
    }

    public UInt160 ToHash(string addressOrHash) => addressOrHash.StartsWith("0x") ? UInt160.Parse(addressOrHash) : addressOrHash.ToScriptHash(0x35);

    // Before paying anything: the node's network must be the one the game was built for.
    public async Task CheckNetworkAsync()
    {
        var v = await Read(c => c.GetVersionAsync());
        if (v.Protocol.Network != Network) throw new InvalidOperationException($"RPC node is on network {v.Protocol.Network}, the game expects {Network}");
    }

    async Task<JToken> InvokeRead(UInt160 contract, string method, params JToken[] args)
    {
        var res = await Read(c => c.RpcSendAsync("invokefunction", new JString(contract.ToString()), new JString(method), new JArray(args)));
        if (res["state"]!.AsString() != "HALT") throw new InvalidOperationException($"{method} failed: {res["exception"]?.AsString()}");
        return res;
    }

    static JObject Hash160Arg(UInt160 h) => new() { ["type"] = "Hash160", ["value"] = h.ToString() };

    // Pattern 2: what does this player own? Count + the kinds (from NEP-11 properties) when the collection has them.
    public async Task<(BigInteger count, List<string> kinds)> ItemsOfAsync(string collection, string player, bool readKinds, int max = 50)
    {
        UInt160 c = ToHash(collection), p = ToHash(player), c0 = c;
        var bal = await InvokeRead(c, "balanceOf", Hash160Arg(p));
        BigInteger count = BigInteger.Parse(bal["stack"]![0]!["value"]!.AsString());
        var kinds = new List<string>();
        if (!readKinds || count == 0) return (count, kinds);
        // tokensOf returns an iterator. Read up to `max` ids inside the VM with one invokescript, not with RPC sessions:
        // public NeoGo nodes have sessions off and return only the first 100 items inline (G186), and a session lives
        // on one node, which failover can't move.
        var res = await Read(c => c.RpcSendAsync("invokescript", new JString(Convert.ToBase64String(TokensOfScript(c0, p, max)))));
        if (res["state"]!.AsString() != "HALT") throw new InvalidOperationException($"tokensOf failed: {res["exception"]?.AsString()}");
        var items = (JArray)res["stack"]![0]!["value"]!;
        foreach (var it in items)
        {
            var props = await InvokeRead(c, "properties", new JObject { ["type"] = "ByteArray", ["value"] = it!["value"]!.AsString() });
            foreach (var kv in (JArray)props["stack"]![0]!["value"]!)
                if (Dec(kv!["key"]!["value"]!.AsString()) == "kind") kinds.Add(Dec(kv["value"]!["value"]!.AsString()));
        }
        return (count, kinds);
    }

    // collection.tokensOf(owner), then copy at most `max` items of the iterator into an Array, all in the VM
    // (same loop as templates/n3-rpc-iterator-client/iterate.py). Keep `max` in the hundreds: the result Array
    // counts against the VM's 2048 stack items.
    public static byte[] TokensOfScript(UInt160 collection, UInt160 owner, int max)
    {
        using var sb = new ScriptBuilder();
        sb.EmitDynamicCall(collection, "tokensOf", owner);       // [it]
        sb.Emit(OpCode.NEWARRAY0); sb.Emit(OpCode.SWAP);         // [arr, it]
        sb.EmitPush(max);                                       // [arr, it, n]
        sb.Emit(OpCode.DUP); sb.Emit(OpCode.JMPIFNOT, [23]);     // loop: n == 0 -> done
        sb.Emit(OpCode.OVER); sb.EmitSysCall(ApplicationEngine.System_Iterator_Next); sb.Emit(OpCode.JMPIFNOT, [15]);
        sb.Emit(OpCode.OVER); sb.EmitSysCall(ApplicationEngine.System_Iterator_Value);   // [arr, it, n, id]
        sb.Emit(OpCode.PUSH3); sb.Emit(OpCode.PICK); sb.Emit(OpCode.SWAP); sb.Emit(OpCode.APPEND);
        sb.Emit(OpCode.DEC); sb.Emit(OpCode.JMP, [unchecked((byte)-22)]);
        sb.Emit(OpCode.DROP); sb.Emit(OpCode.DROP);              // done: [arr]
        return sb.ToArray();
    }

    static string Dec(string b64) => System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(b64));

    // Rule from the KB (SKILL.md): ask the chain whether a payee is a contract before sending it anything.
    public async Task<bool> IsContractAsync(string hash)
    {
        try { await Read(c => c.GetContractStateAsync(hash)); return true; }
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
        var r = await Read(c => c.InvokeScriptAsync(script, signers));
        return (r.State.ToString(), r.Exception, r.GasConsumed);
    }

    // Fee before the wallet opens (G182): system fee = test run of the exact script with the player as signer; network
    // fee = calculatenetworkfee of the same script signed by a stand-in single-signature account (the page has no
    // verification script of the player's account; a key's value doesn't change the price).
    static readonly byte[] FeeProbeVerification = Convert.FromBase64String("DCEDaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZBVuezJw==");
    public async Task<long> NetworkFeeAsync(byte[] script)
    {
        var tx = new Transaction
        {
            Version = 0, Nonce = 1, SystemFee = 0, NetworkFee = 0, ValidUntilBlock = 0, Script = script, Attributes = [],
            Signers = [new Signer { Account = Neo.SmartContract.Helper.ToScriptHash(FeeProbeVerification), Scopes = WitnessScope.CalledByEntry }],
            Witnesses = [new Witness { InvocationScript = ReadOnlyMemory<byte>.Empty, VerificationScript = FeeProbeVerification }],
        };
        var r = await Read(c => c.RpcSendAsync("calculatenetworkfee", new JString(Convert.ToBase64String(tx.ToArray()))));
        return long.Parse(r["networkfee"]!.AsString());
    }

    // null = no application log yet (or no node reachable): the outcome is UNKNOWN, never "failed" (G181).
    public async Task<(string vmstate, string? exception, JArray notifications)?> WaitAppLogAsync(UInt256 tx, int seconds = 90)
    {
        var t0 = DateTime.UtcNow;
        while ((DateTime.UtcNow - t0).TotalSeconds < seconds)
        {
            try
            {
                var log = await Read(c => c.RpcSendAsync("getapplicationlog", new JString(tx.ToString())));
                var e = log["executions"]![0]!;
                return (e["vmstate"]!.AsString(), e["exception"]?.AsString(), (JArray)e["notifications"]!);
            }
            catch (Exception ex) when (ex is RpcException or HttpRequestException) { await Task.Delay(1000); }
        }
        return null;
    }
}
