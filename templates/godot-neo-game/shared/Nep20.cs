using System.Text;
using Neo;
using Neo.Cryptography;
using Neo.Cryptography.ECC;
using Neo.SmartContract;
using Neo.Wallets;
using Neo.Extensions;

namespace NeoGame.Shared;

// NEP-20 "Sign in with Neo" (the payload NEP-21 `authenticate` and NeoLine >= 5.9.7 sign).
// Layout from knowledge/concepts/n3-dapp-wallets.md (NEP-20 PR #134, NeoLine neo3-sign-data.ts, OneGate):
//   uint64_le(nonce) | uint32_le(response.timestamp) | uint32_le(network) | UInt160 (serialised order)
//   | VarString(action) | VarString(domain), ECDSA P-256 over SHA-256, signature = base64(r||s).
public record Nep20Challenge(string action, string grant_type, string[] allowed_algorithms, string domain,
                             uint[] networks, string nonce, long timestamp);

public record Nep20Response(string algorithm, uint network, string pubkey, string address, string nonce,
                            long timestamp, string signature);

public static class Nep20
{
    public const byte AddressVersion = 0x35;

    public static Nep20Challenge NewChallenge(string domain, uint network, long now)
    {
        var nonce = BitConverter.ToUInt64(System.Security.Cryptography.RandomNumberGenerator.GetBytes(8));
        return new Nep20Challenge("Authentication", "Signature", ["ECDSA-P256"], domain, [network], nonce.ToString(), now);
    }

    static byte[] VarString(string s)
    {
        var b = Encoding.UTF8.GetBytes(s);
        using var ms = new MemoryStream();
        if (b.Length < 0xFD) ms.WriteByte((byte)b.Length);
        else if (b.Length <= 0xFFFF) { ms.WriteByte(0xFD); ms.Write(BitConverter.GetBytes((ushort)b.Length)); }
        else { ms.WriteByte(0xFE); ms.Write(BitConverter.GetBytes((uint)b.Length)); }
        ms.Write(b);
        return ms.ToArray();
    }

    public static byte[] SignData(string nonce, long timestamp, uint network, string address, string action, string domain)
    {
        UInt160 hash = address.ToScriptHash(AddressVersion);   // throws on a bad checksum or version
        using var ms = new MemoryStream();
        ms.Write(BitConverter.GetBytes(ulong.Parse(nonce)));    // decimal string: all 64 bits (G123)
        ms.Write(BitConverter.GetBytes((uint)timestamp));
        ms.Write(BitConverter.GetBytes(network));
        ms.Write(hash.ToArray());                               // serialised order = the 20 bytes inside the address
        ms.Write(VarString(action));
        ms.Write(VarString(domain));
        return ms.ToArray();
    }

    public static string AddressOf(ECPoint pubkey) =>
        Contract.CreateSignatureContract(pubkey).ScriptHash.ToAddress(AddressVersion);

    // What a wallet does. Used by the in-engine stand-in wallet in tests; real players sign in their wallet.
    public static Nep20Response Sign(Nep20Challenge c, uint network, KeyPair key, long now)
    {
        string address = AddressOf(key.PublicKey);
        byte[] data = SignData(c.nonce, now, network, address, c.action, c.domain);
        byte[] sig = Crypto.Sign(data, key.PrivateKey);         // SHA-256 + P-256, 64 bytes r||s
        return new Nep20Response("ECDSA-P256", network, key.PublicKey.EncodePoint(true).ToHexString(), address,
                                 c.nonce, now, Convert.ToBase64String(sig));
    }

    // Server side: throws unless `r` answers the challenge `c` that the server issued and stored.
    // The caller must also look `c` up by nonce, refuse unknown/expired/used nonces and delete it after one use.
    public static void Verify(Nep20Challenge c, Nep20Response r, long now, int maxSkew = 300)
    {
        if (r.algorithm != "ECDSA-P256" || !c.allowed_algorithms.Contains(r.algorithm)) throw new ArgumentException("algorithm not allowed");
        if (r.nonce != c.nonce) throw new ArgumentException("nonce mismatch");
        if (!c.networks.Contains(r.network)) throw new ArgumentException("network not offered in the challenge");
        if (Math.Abs(now - r.timestamp) > maxSkew) throw new ArgumentException("response timestamp outside the allowed window");
        ECPoint pub;
        try { pub = ECPoint.Parse(r.pubkey, ECCurve.Secp256r1); } catch { throw new ArgumentException("bad pubkey"); }
        if (AddressOf(pub) != r.address) throw new ArgumentException("pubkey does not belong to address");
        byte[] data = SignData(c.nonce, r.timestamp, r.network, r.address, c.action, c.domain);
        byte[] sig;
        try { sig = Convert.FromBase64String(r.signature); } catch { throw new ArgumentException("signature not base64"); }
        if (sig.Length != 64 || !Crypto.VerifySignature(data, sig, pub)) throw new ArgumentException("bad signature");
    }
}
