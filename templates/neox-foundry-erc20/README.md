# Template: Neo X ERC-20 with Foundry

A dependency-free ERC-20 (owner mint, custom errors) plus 8 Foundry tests, including a fuzz test. There's no `forge install` step: tests use a minimal cheatcode interface instead of forge-std.

| Status | Detail |
|---|---|
| ✅ Compiles | solc 0.8.38 (solc-js, 2026-11-18): token + tests, `evmVersion: osaka` by default |
| ✅ `forge test` | 8 tests pass, Foundry 1.9.0 (2026-11-19) and 1.10.0 (2026-11-20) |
| ✅ Local deploy | Anvil (plain + T4 fork): deploy gasUsed 517,483, transfer 51,179. See `recipes/neox-foundry-deploy.md` |
| ✅ TestNet deploy | T4 2026-12-03 with a Foundry keystore: deploy 517,483 gas (0.0207 GAS), transfer 51,179. `NEOX_ACCOUNT=<keystore> bash scripts/verify_neox.sh` |

## Use
```bash
forge build && forge test -vv
# deploy to Neo X TestNet T4 (keystore account created with `cast wallet import deployer --interactive`)
forge create src/MyToken.sol:MyToken --rpc-url neox_t4 --account deployer --broadcast \
  --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000000000
```
Neo X specifics: GAS is the native coin; tip ≥ 20 gwei, max fee ≥ 40 gwei (G7); single-block finality; Multicall3 isn't at the canonical address (G35). See `knowledge/concepts/neox-core.md`.
