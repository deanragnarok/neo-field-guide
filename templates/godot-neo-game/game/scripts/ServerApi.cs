using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace NeoGame;

public sealed class ServerApi(string baseUrl)
{
    readonly HttpClient http = new() { BaseAddress = new Uri(baseUrl), Timeout = TimeSpan.FromSeconds(120) };
    public string? Session { get; private set; }

    public sealed class ServerError(int status, string msg) : Exception(msg) { public int Status = status; }

    public async Task<JsonObject> PostAsync(string path, object? body = null)
    {
        var res = await http.PostAsJsonAsync(path, body ?? new { });
        var json = JsonNode.Parse(await res.Content.ReadAsStringAsync())!.AsObject();
        if (!res.IsSuccessStatusCode) throw new ServerError((int)res.StatusCode, (string?)json["error"] ?? res.StatusCode.ToString());
        return json;
    }

    public async Task<JsonObject> ConfigAsync() => await PostAsync("/config");
    public void SetSession(string s) => Session = s;
    public Task<JsonObject> OrderAsync() => PostAsync("/order", new { session = Session });
    public Task<JsonObject> FulfilAsync(string orderId, string txid) => PostAsync("/fulfil", new { session = Session, orderId, txid });
}
