using Nethereum.Signer;

namespace NeoGame.Shared;

// Sign-In with Ethereum (EIP-4361) message for Neo X wallets (personal_sign). The server keeps the exact text
// it issued and checks the recovered signer; it never parses a message the client made up.
public static class Siwe
{
    public static string Message(string domain, string uri, string address, long chainId, string nonce, DateTimeOffset issued, TimeSpan ttl) =>
        $"{domain} wants you to sign in with your Ethereum account:\n{address}\n\n" +
        "Sign in to the game. This costs nothing and sends no transaction.\n\n" +
        $"URI: {uri}\nVersion: 1\nChain ID: {chainId}\nNonce: {nonce}\n" +
        $"Issued At: {issued.UtcDateTime:yyyy-MM-ddTHH:mm:ssZ}\nExpiration Time: {(issued + ttl).UtcDateTime:yyyy-MM-ddTHH:mm:ssZ}";

    public static string NewNonce() => Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(12)).ToLowerInvariant();

    // Throws unless `signature` (0x… 65 bytes) over `message` was made by `address`.
    public static void Verify(string message, string signature, string address)
    {
        string signer;
        try { signer = new EthereumMessageSigner().EncodeUTF8AndEcRecover(message, signature); }
        catch { throw new ArgumentException("bad signature"); }
        if (!string.Equals(signer, address, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("signature is not from this address");
    }
}
