// Stand-in wallets for headless runs ONLY (excluded from exported release builds, see NeoGame.csproj).
// N3: only NeoGo's PUBLIC test accounts, whose keys are published in the neo-go repo (.docker/wallets): on N3 TestNet
// only Nhfg3… (SKILL.md headless-test rule), on a local private network also the other published accounts. Any other
// account, and MainNet, is refused before the wallet file is opened, so this code never decrypts a real key.
// Neo X: Anvil's published dev key (local only) or a Foundry keystore through `cast` (--password-file, key never read).
using System.Diagnostics;
using System.Numerics;
using System.Text.Json.Nodes;
using Nethereum.Hex.HexTypes;
using Nethereum.RPC.Eth.DTOs;
using Neo.Network.P2P.Payloads;
using Neo.Network.RPC;
using Neo.Wallets;
using Neo.Wallets.NEP6;
using NeoGame.Shared;

namespace NeoGame.Tests;

public sealed class N3FileWallet : IN3Wallet
{
    readonly KeyPair key;
    readonly N3Chain chain;
    public string Address { get; }

    public const string PublicTestAccount = "Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn";   // NeoGo wallet1.json / wallet1_solo.json
    static readonly string[] PrivnetOnly = ["NMUedC8TSV2rE17wGguSvPk9XcmHSaT275", "NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo"];   // wallet2, wallet3
    const uint MainNet = 860833102, TestNet = 894710606;

    public N3FileWallet(N3Chain chain, string walletPath, string password, string address)
    {
        bool allowed = chain.Network != MainNet
            && (address == PublicTestAccount || (chain.Network != TestNet && PrivnetOnly.Contains(address)));
        if (!allowed)
            throw new ArgumentException($"the stand-in wallet signs only for NeoGo's public test accounts ({PublicTestAccount} on TestNet), never on MainNet; refused {address} on network {chain.Network}");
        this.chain = chain;
        var w = new NEP6Wallet(walletPath, password, chain.Settings);
        var acct = w.GetAccount(address.ToScriptHash(0x35)) ?? throw new ArgumentException("account not in wallet");
        key = acct.GetKey() ?? throw new ArgumentException("no key for account");
        Address = address;
    }

    public Task<Nep20Response> AuthenticateAsync(Nep20Challenge c)
    {
        if (!c.networks.Contains(chain.Network)) throw new InvalidOperationException("challenge is for another network");
        return Task.FromResult(Nep20.Sign(c, chain.Network, key, DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
    }

    public async Task<Neo.UInt256> InvokeAsync(byte[] script, Signer[] signers)
    {
        var tm = await new TransactionManagerFactory(chain.Rpc).MakeTransactionAsync(script, signers);
        var tx = await tm.AddSignature(key).SignAsync();
        return await chain.Rpc.SendRawTransactionAsync(tx);
    }
}

public sealed class EvmKeyWallet : IEvmWallet
{
    readonly Nethereum.Web3.Web3 web3;
    readonly Nethereum.Signer.EthECKey key;
    public string Address { get; }

    public EvmKeyWallet(string rpc, long chainId, string privateKey)
    {
        key = new Nethereum.Signer.EthECKey(privateKey);
        Address = key.GetPublicAddress();
        web3 = new Nethereum.Web3.Web3(new Nethereum.Web3.Accounts.Account(privateKey, chainId), rpc);
    }

    public Task<string> SignMessageAsync(string message) => Task.FromResult(new Nethereum.Signer.EthereumMessageSigner().EncodeUTF8AndSign(message, key));

    public Task<string> SendTransactionAsync(string to, BigInteger value, string data, BigInteger tip, BigInteger cap) =>
        web3.Eth.TransactionManager.SendTransactionAsync(new TransactionInput
        {
            From = Address, To = to, Value = new HexBigInteger(value), Data = data, Type = new HexBigInteger(2),
            MaxPriorityFeePerGas = new HexBigInteger(tip), MaxFeePerGas = new HexBigInteger(cap), Gas = new HexBigInteger(200_000)
        });
}

public sealed class CastWallet(string rpc, string account, string passwordFile) : IEvmWallet
{
    string? address;
    public string Address => address ??= Run("wallet", "address", "--account", account, "--password-file", passwordFile).Trim();

    public Task<string> SignMessageAsync(string message) =>
        Task.FromResult(Run("wallet", "sign", "--account", account, "--password-file", passwordFile, message).Trim());

    public Task<string> SendTransactionAsync(string to, BigInteger value, string data, BigInteger tip, BigInteger cap)
    {
        var outp = Run("send", to, data, "--value", value.ToString(), "--rpc-url", rpc, "--account", account, "--password-file", passwordFile,
            "--priority-gas-price", tip.ToString(), "--gas-price", cap.ToString(), "--json");
        var j = JsonNode.Parse(outp)!;
        var d = j["schema_version"] is not null ? j["data"]! : j;   // Foundry 1.10 envelope (G104)
        return Task.FromResult((string)d["transactionHash"]!);
    }

    static string Run(params string[] args)
    {
        var psi = new ProcessStartInfo("cast") { RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        string o = p.StandardOutput.ReadToEnd(), e = p.StandardError.ReadToEnd();
        p.WaitForExit();
        if (p.ExitCode != 0) throw new InvalidOperationException("cast " + args[0] + " failed: " + e + o);
        return o;
    }
}
