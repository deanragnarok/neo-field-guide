# Recipe: Build, test and deploy a Neo X ERC-20 with Foundry

**Status:** ✅ Tested end to end on a **local Anvil chain** (plain and forked from T4), 2026-11-19; `verify_neox.sh` re-run on **Foundry 1.10.1** 2026-11-28 with identical gas. **T4 broadcast (§6) ✅ 2026-12-03** with a Foundry keystore (`t4-account`), Foundry 1.10.1: deploy + transfer + low-tip refusal, 0.0227 GAS.
**Tested on:** macOS arm64 · Foundry 1.9.0 (`6056c58`, 2026-11-02) and **1.10.0** (`083e229`, 2026-11-19; re-run 2026-11-20, same results): forge, cast, anvil · solc 0.8.38 (`evmVersion: osaka`) · T4 RPC `https://neoxt4seed1.ngd.network`
**Automated check:** `scripts/verify_neox.sh` reproduces §2–§5 in a temp folder (steps 1, 1b, 2). `NEOX_ACCOUNT=<name>` adds §6.
**Time:** ~2 min including the Foundry install. The script itself runs in ~20 s.

Starts from `templates/neox-foundry-erc20/` (dependency-free ERC-20 with owner mint, custom errors, 8 tests incl. a fuzz test).

## 1. Install Foundry
```bash
curl -L https://foundry.paradigm.xyz | bash
```
```bash
~/.foundry/bin/foundryup
```
Open a new terminal (or `export PATH="$PATH:$HOME/.foundry/bin"`). `forge --version` should print 1.9.0 or later. foundryup verifies the binaries against an attestation.

## 2. Build and test
```bash
cp -R templates/neox-foundry-erc20 mytoken
```
```bash
cd mytoken && forge build && forge test -vv
```
Expected: `Compiler run successful`, then `8 passed; 0 failed`. The build uses solc 0.8.38, which defaults to **`evmVersion: osaka`**: correct for Neo X MainNet and T4 (G6). No `forge install` step: the template doesn't use forge-std.

## 3. Start a local chain
```bash
anvil --hardfork osaka --block-base-fee-per-gas 20000000000
```
Leave it running. RPC is `http://127.0.0.1:8545`, chain id 31337.

To test against real T4 state (system contracts, Multicall3, bridge) instead, fork it:
```bash
anvil --hardfork osaka --fork-url https://neoxt4seed1.ngd.network
```
The fork reports chain id **12227332**, and canonical Multicall3 (`0xcA11bde0…CA11`) answers `getChainId()`.

**Anvil doesn't enforce Neo X fees** (G60): its base fee drifts below 20 gwei and it accepts a 1 gwei tip. Pass the Neo X fee flags anyway so the same commands work on T4.

## 4. Deploy locally
Anvil's dev accounts are unlocked, so no key is needed: send with `--unlocked --from`.
```bash
forge create src/MyToken.sol:MyToken --rpc-url http://127.0.0.1:8545 --unlocked --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --broadcast --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000000000
```
- **`forge create` takes `--gas-price`, not `--with-gas-price`** (that one is `forge script` only). Foundry 1.9.0 rejects it: `error: unexpected argument '--with-gas-price' found` (G59).
- Expected output: `Deployed to: 0x5FbDB2315678afecb367f032d93F642f64180aa3` (first deploy on a fresh Anvil), receipt `status 1`, type 2, **gasUsed 517,483**.

## 5. Read and transfer
Set `T=<Deployed to address>` and `R=http://127.0.0.1:8545`.
```bash
cast call $T "symbol()(string)" --rpc-url $R
```
```bash
cast send $T "transfer(address,uint256)" 0x000000000000000000000000000000000000dEaD 1000000000000000000 --rpc-url $R --unlocked --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --priority-gas-price 20gwei --gas-price 40gwei
```
```bash
cast call $T "balanceOf(address)(uint256)" 0x000000000000000000000000000000000000dEaD --rpc-url $R
```
Expected: `"MYT"`, name `"MyToken"`, decimals 18, totalSupply `1000000000000000000000`; transfer `status 1`, **gasUsed 51,179**; balance `1000000000000000000`. Identical on the plain and the T4-forked chain.

## 6. Deploy to Neo X TestNet T4 (✅ run 2026-12-03)
Needs a Foundry keystore account with T4 GAS. Import it yourself; never paste a key into a chat or a file:
```bash
cast wallet import deployer --interactive
```
Then (prompts for the keystore password; for unattended runs add `--password-file <file>`, a file only you can read, `chmod 600`):
```bash
forge create src/MyToken.sol:MyToken --rpc-url https://neoxt4seed1.ngd.network --account deployer --broadcast --priority-gas-price 20gwei --gas-price 40gwei --constructor-args 1000000000000000000000
```
**Keep `--constructor-args` last:** it takes every word after it, flags included (a trailing `--json` became a constructor argument and deployed without an error, G184). For JSON output put `--json` before it.

Or run the scripted version: `NEOX_ACCOUNT=deployer bash scripts/verify_neox.sh` (uses `NEOX_PASSWORD_FILE`, else `~/.foundry/password-files/<account>` if it exists, via `--password-file`; never reads it).

**Real run on T4, 2026-12-03** (`NEOX_ACCOUNT=t4-account`, Foundry 1.10.1, block ≈ 11,418,716):
| Step | Tx | gasUsed | Cost (effective 40 gwei) |
|---|---|---|---|
| Deploy `MyToken` → `0x20284ABD916a4bbf2fe0c1943869ED07A450b81F` | `0x25fc7689728ed090de5d834461e5b3162925ab2b8f29eba9e01a16155d1778b4` | 517,483 | 0.02069932 GAS |
| `transfer` 1 MYT to `0x…dEaD` | `0xfda04b55f3318bc583ff4b977131e71ddf10c6637d9ba9946bca8c0d0e540c9a` | 51,179 | 0.00204716 GAS |
| Same transfer with tip 1 gwei, cap 21 gwei | refused by the RPC, nothing spent | | 0 |

Total 0.02274648 GAS. gasUsed is identical to Anvil (§4–§5), and the effective price was exactly 40 gwei (base 20 + tip 20). The low-tip refusal text on T4 (2026-12-03) is `transaction gas price below minimum: policy minGasTipCap (including Envelope fee for Envelopes) needed 20000000000, baseFee needed 20000000000, gasTipCap 1000000000, gasFeeCap 21000000000` (G7: match on `minGasTipCap`, not `underpriced`).

**With `forge script` instead** (Foundry ≥ 1.10): pass **both** fee flags. Without them, its default `--estimate market` takes the tip from `eth_feeHistory`, which is 0 on Neo X's mostly empty blocks, so it picks a **1 wei tip** and T4 rejects the tx (G66, **refusal seen live 2026-12-03**, nothing spent). After a refused broadcast, re-run with `--start-fresh` (G103). A dry run (no `--broadcast`, no key) shows what it would send:
```bash
forge script script/Deploy.s.sol --rpc-url https://neoxt4seed1.ngd.network --priority-gas-price 20gwei --with-gas-price 40gwei
```
Dry run of a one-line deploy script for this token on T4 (2026-11-20): `Estimated gas price: 40 gwei`, 672,727 gas (= 517,483 × forge's 1.3 buffer), 0.0269 GAS required. Without the flags: `Estimated max priority fee per gas: 0.000000001 gwei`.

**Expected cost on Neo X** (gas used × 40 gwei, from §4–§5): deploy ≈ **0.0207 GAS**, transfer ≈ **0.0020 GAS**. 0.1 T4 GAS covers several runs.

Live T4 values read 2026-11-19 by the script: chain id 12227332, `eth_gasPrice` 40 gwei, base fee 20 gwei.

## Failure modes
| Symptom | Cause | Fix |
|---|---|---|
| `unexpected argument '--with-gas-price' found` | Wrong flag for `forge create` | Use `--gas-price` (G59) |
| `transaction gas price below minimum: policy minGasTipCap … needed 20000000000` (T4 2026-12-03; older nodes say `transaction underpriced: policy minGasTipCap needed …`) | Tip < 20 gwei | `--priority-gas-price 20gwei --gas-price 40gwei` (G7) |
| `forge script` on T4 picks a 1 wei tip and the broadcast is refused | Its `--estimate` preset reads `eth_feeHistory` (0 on Neo X) | `--priority-gas-price 20gwei --with-gas-price 40gwei` (G66) |
| `previous broadcast … has unfinished operations` on the next `forge script --broadcast` | An earlier broadcast was refused (e.g. G66) | `--start-fresh` (G103); `--resume` would resend the same tx |
| Works on Anvil with low fees, fails on T4 | Anvil doesn't apply Neo X fee policy | Always pass the Neo X fee flags (G60) |
| `invalid opcode` on another chain | Built for `osaka` | Neo X supports Osaka (G6). For other chains set `evm_version` in `foundry.toml` |
