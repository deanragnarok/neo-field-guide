using Neo.SmartContract.Framework;
using Neo.SmartContract.Framework.Attributes;
using Neo.SmartContract.Framework.Services;
using System;
using System.ComponentModel;
using System.Numerics;
using System.Runtime.CompilerServices;

namespace Cases
{
    // Each method's comment says what C# gives. run.sh compiles this with two devpack versions and runs both.
    [DisplayName("Cases")]
    [ContractPermission(Permission.Any, Method.Any)]
    public class Cases : SmartContract
    {
        private static int _n;
        private static int Next => ++_n;                       // a getter that changes state
        private static int Pair(int first, int second) => first * 10 + second;

        // 12: arguments run left to right
        public static int PropertyArgs() { _n = 0; return Pair(Next, Next); }
        // 12
        public static int MethodArgs() { _n = 0; return Pair(Step(), Step()); }
        private static int Step() { _n++; return _n; }

        // 200
        public static BigInteger ByteRoundTrip(byte b) => (BigInteger)(ByteString)b.ToByteArray();

        // 16 for (3, 4): (3*2+1) + (4*2+1)
        public static int InlineCapture(int a, int b) => DoublePlusOne(a) + DoublePlusOne(b);
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        private static int DoublePlusOne(int x) { int y = x * 2; Func<int> f = () => y + 1; return f(); }

        // FAULT: checked overflow
        public static int CheckedLambda() { checked { Func<int, int> add = n => n + 1; return add(int.MaxValue); } }

        // true: after a throw that is caught, the guard is released and the method can run again in the same transaction
        [NoReentrantMethod]
        private static void Guarded(bool fail) { if (fail) throw new Exception("x"); }
        public static bool GuardAfterCaughtThrow() { try { Guarded(true); } catch { } Guarded(false); return true; }

        // -1
        public static int SignOf(int x) => int.Sign(x);

        // 5
        public static int FindValueCast()
        {
            Storage.Put(Storage.CurrentContext, new byte[] { 0x20, 0x01 }, 5);
            Iterator it = Storage.Find(Storage.CurrentContext, new byte[] { 0x20 }, FindOptions.ValuesOnly);
            it.Next();
            return (int)it.Value;
        }

        // Two transactions: the first catches a throw from the guarded method and HALTs; the second must still get in (true).
        public static bool CatchGuardedThrow() { try { Guarded(true); } catch { } return true; }
        public static bool CallGuarded() { Guarded(false); return true; }

        // The same with [NoReentrant], which has one lock for every method that carries it: the second method must get in (true).
        [NoReentrant]
        private static void LockedA() { throw new Exception("x"); }
        [NoReentrant]
        private static void LockedB() { }
        public static bool CatchLockedA() { try { LockedA(); } catch { } return true; }
        public static bool CallLockedB() { LockedB(); return true; }

        // The throw is caught across a contract call: the callee's storage changes are dropped with it, so no lock stays (true).
        public static bool ThrowGuarded() { Guarded(true); return true; }
        public static bool CatchAcrossCall()
        {
            try { Contract.Call(Runtime.ExecutingScriptHash, "throwGuarded", CallFlags.All); } catch { }
            return true;
        }
    }
}
