using Godot;

namespace NeoGame;

// The scene: a tiny shop screen. With `-- --test <config>` on the command line it runs the headless test instead
// (test/HeadlessTest.cs, not in exported release builds).
public partial class Main : Control
{
    Label status = null!;
    GameFlow? flow;

    public override async void _Ready()
    {
        var args = OS.GetCmdlineUserArgs();
#if GAME_TESTS
        int t = Array.IndexOf(args, "--test");
        if (t >= 0)
        {
            int code = await Tests.HeadlessTest.RunAsync(args[t + 1]);
            GetTree().Quit(code);
            return;
        }
#endif
        var box = new VBoxContainer { Position = new Vector2(24, 24) };
        AddChild(box);
        box.AddChild(new Label { Text = "Neo Item Shop" });
        status = new Label { Text = "Start the game server, then connect a wallet.", AutowrapMode = TextServer.AutowrapMode.WordSmart, CustomMinimumSize = new Vector2(640, 0) };
        box.AddChild(status);
        var info = new Label
        {
            Text = "Desktop builds need a wallet app: connect one over WalletConnect (see README). In a browser, use the web build,\n" +
                   "which talks to NeoLine or MetaMask. Reading what you own needs no wallet.",
            AutowrapMode = TextServer.AutowrapMode.WordSmart, CustomMinimumSize = new Vector2(640, 0)
        };
        box.AddChild(info);
        string serverUrl = Array.IndexOf(args, "--server") is var s and >= 0 ? args[s + 1] : "http://127.0.0.1:18080/";
        flow = new GameFlow(new ServerApi(serverUrl));
        flow.Say += m => CallDeferred(nameof(SetStatus), m);
        try { await flow.InitAsync(); SetStatus("Connected to the game server. Connect a wallet to log in."); }
        catch (Exception e) { SetStatus("Game server not reachable: " + e.Message); }
    }

    void SetStatus(string m) { status.Text = m; GD.Print(m); }
}
