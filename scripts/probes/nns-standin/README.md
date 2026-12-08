# NameService stand-in (local chains only)

The N3 NNS contract's source, copied from `neo-project/non-native-contracts` `src/NameService/` at `8d72b92` (2022-09-28; MIT, © The Neo Project) on 2026-12-07, so local chains can have the same name service as MainNet/TestNet (`0x50ac1c37690cc2cfc594472833cf57505d5f46de`).

Changes so it builds on devpack 3.11.3 (`dotnet build`, .NET SDK 11 with `DOTNET_ROLL_FORWARD=Major`, G24): removed `using Neo.Cryptography.ECC;` (ECPoint is in the framework namespace now) and added `using Neo.SmartContract.Framework;` to `NameState.cs`/`RecordState.cs`. Logic unchanged; the bytecode differs from the deployed one (compiled by 3.4.0), so the local hash differs too: pass it to pages as `config.nns`.

Deploying needs no committee: `_deploy` adds the `neo` root and pre-registers `neo.neo` and `ngd.neo`. Used by `scripts/verify_dapp_nep17.sh` §3b. Facts and prices: `knowledge/concepts/n3-services.md` §4.
