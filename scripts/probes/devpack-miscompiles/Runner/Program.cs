using Neo.Extensions;
using Neo.SmartContract;
using Neo.SmartContract.Manifest;
using Neo.SmartContract.Testing;
using Neo.VM;
using Neo.VM.Types;

// Usage: Runner <label>=<folder with Cases.nef and Cases.manifest.json> ...
var cases = new (string Method, string Expect, object[] Args)[]
{
    ("methodArgs", "12", []), ("propertyArgs", "12", []), ("byteRoundTrip", "200", [200]),
    ("inlineCapture", "16", [3, 4]), ("checkedLambda", "FAULT", []), ("guardAfterCaughtThrow", "True", []),
    ("signOf", "-1", [-9]), ("findValueCast", "5", []), ("catchGuardedThrow;callGuarded", "True", []),
    ("catchLockedA;callLockedB", "True", []), ("catchAcrossCall;callGuarded", "True", []),
    ("catchGuardedThrow;methodLockLeft", "False", []), ("catchLockedA;sharedLockLeft", "False", []),
    ("itemKeyOf", "ByteString 0x20C800", [200]),
    ("garbageMatchesUnsetSigner", "True", []), ("garbageRefused", "False", []),
};
var rows = cases.ToDictionary(c => c.Method, _ => new List<string>());
foreach (var arg in args)
{
    var dir = arg[(arg.IndexOf('=') + 1)..];
    foreach (var c in cases)
    {
        var engine = new TestEngine(true);
        var nef = File.ReadAllBytes(Path.Combine(dir, "Cases.nef"));
        var hash = engine.Native.ContractManagement.Deploy(nef, File.ReadAllBytes(Path.Combine(dir, "Cases.manifest.json")))!.Hash;
        string got;
        try
        {
            StackItem r = StackItem.Null;
            foreach (var method in c.Method.Split(';'))   // "a;b" = two transactions, the last result counts
            {
                using var sb = new ScriptBuilder();
                sb.EmitDynamicCall(hash, method, c.Args);
                r = engine.Execute(sb.ToArray());
            }
            got = r is Neo.VM.Types.Boolean ? r.GetBoolean().ToString() : r is Integer ? r.GetInteger().ToString()
                : $"{r.Type} 0x{Convert.ToHexString(r.GetSpan())}";
        }
        catch (Exception e) { got = "FAULT"; if (c.Expect != "FAULT") got += " (" + (e.InnerException ?? e).Message.Split('\n')[0] + ")"; }
        rows[c.Method].Add((got == c.Expect ? "ok " : "WRONG ") + got);
    }
}
Console.WriteLine("method | C# gives | " + string.Join(" | ", args.Select(a => a[..a.IndexOf('=')])));
foreach (var c in cases) Console.WriteLine($"{c.Method} | {c.Expect} | {string.Join(" | ", rows[c.Method])}");

// An update from the first build to the last one: which records does the new code still find?
if (args.Length > 1)
{
    string Dir(string a) => a[(a.IndexOf('=') + 1)..];
    byte[] Nef(string a) => File.ReadAllBytes(Path.Combine(Dir(a), "Cases.nef"));
    byte[] Manifest(string a) => File.ReadAllBytes(Path.Combine(Dir(a), "Cases.manifest.json"));
    var engine = new TestEngine(true);
    var hash = engine.Native.ContractManagement.Deploy(Nef(args[0]), Manifest(args[0]))!.Hash;
    StackItem Call(string method, params object[] a)
    {
        using var sb = new ScriptBuilder();
        sb.EmitDynamicCall(hash, method, a);
        return engine.Execute(sb.ToArray());
    }
    foreach (var id in new[] { 5, 200 }) Call("putItem", id);
    var before = new[] { 5, 200 }.Select(id => Call("hasItem", id).GetBoolean()).ToArray();
    Call("update", Nef(args[^1]), System.Text.Encoding.UTF8.GetString(Manifest(args[^1])));
    var after = new[] { 5, 200 }.Select(id => Call("hasItem", id).GetBoolean()).ToArray();
    Console.WriteLine($"update: item 5 found before {before[0]}, after {after[0]}; item 200 found before {before[1]}, after {after[1]}");
}
