// Runs small NeoVM scripts on a Neo core library with HF_Huyao active from block 0 (Iara not) and prints
// state and GAS used (datoshi), so two core versions (and a NeoGo node, see scripts/verify_throw_price.sh) can be compared.
// Usage: dotnet run -- <pre|huyao> [gas-limit-datoshi]
// The genesis validator key is random and thrown away: no wallet, nothing stored, nothing leaves the process.
using System.Collections.Immutable;
using Neo;
using Neo.SmartContract;

var mode = args.Length > 0 ? args[0] : "huyao";
long limit = args.Length > 1 ? long.Parse(args[1]) : 20_00000000;
var last = mode == "pre" ? Hardfork.HF_Gorgon : Hardfork.HF_Huyao;
var hf = Enum.GetValues<Hardfork>().Where(h => h <= last).ToImmutableDictionary(h => h, h => 0u);
var key = new Neo.Wallets.KeyPair(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
var settings = ProtocolSettings.Default with { Hardforks = hf, Network = 0x4E454F58,
    StandbyCommittee = new[] { key.PublicKey }, ValidatorsCount = 1, SeedList = Array.Empty<string>() };
using var system = new NeoSystem(settings, (string?)null);

foreach (var line in File.ReadAllLines(Path.Combine(AppContext.BaseDirectory, "scripts.txt")))
{
    if (line.Trim().Length == 0 || line.StartsWith('#')) continue;
    var parts = line.Split(' ', 2);
    var script = Convert.FromHexString(parts[1].Replace(" ", ""));
    using var snapshot = system.GetSnapshotCache();
    using var engine = ApplicationEngine.Run(script, snapshot, settings: settings, gas: limit);
    var top = engine.State == Neo.VM.VMState.HALT && engine.ResultStack.Count > 0 ? engine.ResultStack.Peek().GetInteger().ToString() : "-";
    Console.WriteLine($"{parts[0]} {engine.State} {engine.FeeConsumed} {top} {engine.FaultException?.Message}");
}
