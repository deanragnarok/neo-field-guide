using System.Numerics;
using Nethereum.ABI.FunctionEncoding.Attributes;
using Nethereum.Contracts;
using Nethereum.Hex.HexTypes;
using Nethereum.RPC.Eth.DTOs;
using Nethereum.Web3;

namespace NeoGame;

[Function("pay")]
public class PayFunction : FunctionMessage { [Parameter("bytes32", "orderId", 1)] public byte[] OrderId { get; set; } = []; }
[Function("balanceOf", "uint256")]
public class BalanceOfFunction : FunctionMessage { [Parameter("address", "owner", 1)] public string Owner { get; set; } = ""; }
[Function("kindOf", "string")]
public class KindOfFunction : FunctionMessage { [Parameter("uint256", "tokenId", 1)] public BigInteger TokenId { get; set; } }
[Function("ownerOf", "address")]
public class OwnerOfFunction : FunctionMessage { [Parameter("uint256", "tokenId", 1)] public BigInteger TokenId { get; set; } }

// Neo X reads and payments with Nethereum. Reads need no wallet.
public sealed class NeoXChain(string rpcUrl, long chainId)
{
    public readonly Web3 Web3 = new(rpcUrl);
    public readonly long ChainId = chainId;
    public static readonly BigInteger Gwei = 1_000_000_000;

    // Neo X MainNet 47763, T4 12227332. Refuse to pay on anything else.
    public async Task CheckChainAsync()
    {
        var id = (await Web3.Eth.ChainId.SendRequestAsync()).Value;
        if (id != ChainId) throw new InvalidOperationException($"RPC is on chain {id}, the game expects {ChainId}");
    }

    public async Task<bool> HasCodeAsync(string address) => (await Web3.Eth.GetCode.SendRequestAsync(address)).Length > 2;

    // Pattern 2: count + kinds of the player's items (token ids are sequential in GameItems; for other ERC-721s
    // use balanceOf only, or an indexer: ERC-721 has no tokensOf without the Enumerable extension).
    public async Task<(BigInteger count, List<string> kinds)> ItemsOfAsync(string collection, string player, bool readKinds, BigInteger? maxTokenId = null)
    {
        var count = await Web3.Eth.GetContractQueryHandler<BalanceOfFunction>().QueryAsync<BigInteger>(collection, new BalanceOfFunction { Owner = player });
        var kinds = new List<string>();
        if (!readKinds || count == 0) return (count, kinds);
        var next = await Web3.Eth.GetContract("[{\"inputs\":[],\"name\":\"nextTokenId\",\"outputs\":[{\"type\":\"uint256\"}],\"stateMutability\":\"view\",\"type\":\"function\"}]", collection)
            .GetFunction("nextTokenId").CallAsync<BigInteger>();
        for (BigInteger id = 1; id < next && (maxTokenId is null || id <= maxTokenId); id++)
        {
            var owner = await Web3.Eth.GetContractQueryHandler<OwnerOfFunction>().QueryAsync<string>(collection, new OwnerOfFunction { TokenId = id });
            if (string.Equals(owner, player, StringComparison.OrdinalIgnoreCase))
                kinds.Add(await Web3.Eth.GetContractQueryHandler<KindOfFunction>().QueryAsync<string>(collection, new KindOfFunction { TokenId = id }));
        }
        return (count, kinds);
    }

    // Neo X fees (G7, G66): tip >= 20 gwei, cap >= base fee + tip (>= 40 gwei). Libraries that estimate the tip
    // from fee history get ~0 on Neo X, so set both explicitly.
    public async Task<(BigInteger tip, BigInteger cap)> FeesAsync()
    {
        var block = await Web3.Eth.Blocks.GetBlockWithTransactionsHashesByNumber.SendRequestAsync(BlockParameter.CreateLatest());
        BigInteger baseFee = block.BaseFeePerGas?.Value ?? 20 * Gwei;
        BigInteger tip = BigInteger.Max(20 * Gwei, (await Web3.Eth.GasPrice.SendRequestAsync()).Value - baseFee);
        BigInteger cap = BigInteger.Max(40 * Gwei, 2 * baseFee + tip);
        return (tip, cap);
    }

    public static string PayCallData(byte[] orderId32) => new PayFunction { OrderId = orderId32 }.GetCallData().ToHexCompact();

    // Simulate first: a revert (wrong price, order already paid) shows up here, nothing is spent.
    public async Task SimulateAsync(string from, string to, BigInteger value, string data) =>
        await Web3.Eth.Transactions.Call.SendRequestAsync(new CallInput(data, to) { From = from, Value = new HexBigInteger(value) });

    // null = no receipt after the wait (or the RPC unreachable): the outcome is UNKNOWN, never "failed" (G181).
    public async Task<TransactionReceipt?> WaitReceiptAsync(string tx, int seconds = 90)
    {
        for (int i = 0; i < seconds; i++)
        {
            try { if (await Web3.Eth.Transactions.GetTransactionReceipt.SendRequestAsync(tx) is { } r) return r; }
            catch (HttpRequestException) { }
            catch (Nethereum.JsonRpc.Client.RpcClientUnknownException) { }
            await Task.Delay(1000);
        }
        return null;
    }
}

static class HexExt
{
    public static string ToHexCompact(this byte[] b) => "0x" + Convert.ToHexString(b).ToLowerInvariant();
}
