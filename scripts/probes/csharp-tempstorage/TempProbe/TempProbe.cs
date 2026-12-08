using System.ComponentModel;
using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Native;
using Neo.SmartContract.Framework.Services;

namespace TempProbe
{
    // Probe for TemporaryStorage (Huyao, Neo 3.11) and Storage.FindWithStart from C# (devpack 3.11.3).
    [DisplayName("TempProbe")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class TempProbe : SmartContract
    {
        public static void Put(ByteString key, ByteString value, ulong ttlMs) => TemporaryStorage.Put(key, value, Runtime.Time + ttlMs);
        public static void PutAt(ByteString key, ByteString value, ulong validTill) => TemporaryStorage.Put(key, value, validTill);
        public static void Renew(ByteString key, ulong ttlMs) => TemporaryStorage.Renew(key, Runtime.Time + ttlMs);
        public static void Delete(ByteString key) => TemporaryStorage.Delete(key);

        [Safe] public static ByteString? Get(ByteString key) => TemporaryStorage.Get(key);
        [Safe] public static ByteString? GetOf(UInt160 owner, ByteString key) => TemporaryStorage.Get(owner, key);
        [Safe] public static object Expiration(ByteString key) => TemporaryStorage.GetExpiration(key);
        [Safe] public static ulong Now() => Runtime.Time;
        [Safe] public static object MaxTtl() => Policy.GetTemporaryStorageMaxTTL();

        [Safe]
        public static List<ByteString> FindKeys(ByteString prefix)
        {
            var result = new List<ByteString>();
            var it = TemporaryStorage.Find(prefix, FindOptions.KeysOnly | FindOptions.RemovePrefix);
            while (it.Next()) result.Add((ByteString)it.Value);
            return result;
        }

        // Regular storage + FindWithStart (also Huyao).
        public static void PutPermanent(ByteString key, ByteString value) => Storage.Put(key, value);

        [Safe]
        public static List<ByteString> FindFrom(ByteString prefix, ByteString start, bool backwards)
        {
            var result = new List<ByteString>();
            var opts = FindOptions.KeysOnly | FindOptions.RemovePrefix;
            if (backwards) opts |= FindOptions.Backwards;
            var it = Storage.FindWithStart(prefix, start, opts);
            while (it.Next()) result.Add((ByteString)it.Value);
            return result;
        }
    }
}
