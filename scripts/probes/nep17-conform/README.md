# NEP-17 conformance probes (G187)

Last compiled 2026-12-29 with nccs / Neo.SmartContract.Framework 3.11.6 (.NET SDK 11); the probe itself last run 2026-12-11, Python 3 standard library only.

## What nccs checks

Three hand-written NEP-17 contracts whose `transfer` throws on a missing witness or a low balance (NEP-17 says return `false`):

| Folder | `[SupportedStandards(Nep17)]` | read methods `[Safe]` | nccs 3.11.6 |
|---|---|---|---|
| `UnsafeNep17` | yes | no | refused: 4 × `NC3006 … it is not safe` |
| `ThrowingNep17` | yes | yes | compiles (the throwing `transfer` isn't checked) |
| `UndeclaredNep17` | no | no | compiles, no warning |

```sh
cd scripts/probes/nep17-conform
dotnet tool restore
for p in UnsafeNep17 ThrowingNep17 UndeclaredNep17; do dotnet tool run nccs $p/$p.csproj -o /tmp/nep17c-$p; done
python3 ../../review_n3.py . /tmp/nep17c-ThrowingNep17 /tmp/nep17c-UndeclaredNep17   # N3-TRANSFER-THROWS, N3-NEP-SAFE, N3-NEP-UNDECLARED
```

## Behaviour probe on a deployed token

`nep17_probe.py` runs the NEP-17 MUSTs as test runs (`invokefunction`/`invokescript`) with an unsigned signer: nothing is signed or sent, no wallet is read. Use any holder of the token.

```sh
python3 nep17_probe.py <rpc> <token 0x… (display order)> <holder N… address> [--receiver-contract 0x…]
```

**A pass isn't proof of good intent:** a contract can tell a test run from a real transaction (G214). The probe finds mistakes in a token, not a token built to deceive.

Exit 0 = every MUST passed (a failed SHOULD prints `WARN`), 1 = a MUST failed, 3 = node error.

Results 2026-12-11:
- TestNet DemoToken `0xd0f396d094bd56733ac27591fed9ce48410e8a6d` (`templates/n3-dapp-nep17`): 8/8 on COZ `testnet1` (NeoGo) and `seed1t5` (C#).
- TestNet GAS: 8/8.
- MainNet contract id 5 `0x1302152aa39cbe37048569b17fb50e5756fc54a4` (C# compiler 3.0.0): 4 MUST failures (no witness, balance+1 and amount 0 throw; self-transfer emits no `Transfer`) and a 19-byte `balanceOf` returns 0.
