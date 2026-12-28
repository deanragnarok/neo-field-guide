# Recipe: withdraw GAS from Neo X to N3 (TypeScript CLI)

**Status:** ✅ Tested 2026-12-28 with `NEOX_ACCOUNT=<keystore> BRIDGE_N3_TO=<N3 address> scripts/verify_bridge_withdraw.sh`: live T4 simulation (all revert paths), a real `withdrawNative` on an Anvil fork, and a **real 0.1 GAS withdrawal from T4 credited on N3 TestNet after about 15 s** (§5). The N3 side (crediting, byte order, contract claims) is run-verified on the local devnet: `recipes/neox-bridge-devnet.md`.
**Tested on:** macOS arm64 · Node 24 · viem **2.58.4** · @cityofzion/neon-core **5.10.1** · tsx 4.23.15 · TypeScript 7.0.2 · Foundry 1.11.0 (Anvil, cast) · neo-go v0.125.0 (address cross-check only).
**Automated check:** `bash scripts/verify_bridge_withdraw.sh` (~35 s after npm downloads; needs internet).
**Template:** `templates/neox-bridge-withdraw-cli/`. Background: `knowledge/concepts/bridge.md` §4, §4a.

## 1. Install
```bash
cd templates/neox-bridge-withdraw-cli
```
```bash
npm ci
```

## 2. Dry run on T4 (no account, no key)
```bash
npx tsx withdraw.ts --to Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --amount 0.5
```
Output (2026-11-24):
```
_to              0xb248508f4ef7088e10c48f14d04be3272ca29eee   (N3 script hash, display order; NOT 0xee9ea22c…48b2, G73)
bridge config    fee 0.01 GAS | min 0.1 | max 100000 | scaling 10^10 | withdrawal nonce 564
send             value 0.51 GAS = 0.5 to N3 + 0.01 bridge fee; _maxFee 0.01
N3 receives      50000000 datoshi (0.5 GAS)
N3 recipient     not a contract on https://testnet1.neo.coz.io:443 (normal account)
Neo X tx fees    tip 20 gwei, max 60 gwei
simulate         OK (dummy sender with a balance override)
to send with a Foundry keystore:
  cast send 0x1212…0004 'withdrawNative(address,uint256)' 0xb248…9eee 10000000000000000 --value 510000000000000000 --priority-gas-price 20000000000 --gas-price 60000000000 --rpc-url https://testnet.rpc.banelabs.org/ --account <your-keystore>
```
The printed `cast send` flags were checked on an Anvil T4 fork (`--unlocked --from` in place of `--account`): type 2, success, 61,819 gas.

## 3. What the simulation catches (live T4, 2026-11-24)
| Input | Result |
|---|---|
| `--amount 0.123456789123` | rounded to 0.12345678, simulate OK |
| same with `--no-round` | `InvalidAmount()` (G44, confirmed live) |
| `--amount 0.05` | `AmountBelowMinAmount(1e17, 5e16)` |
| `--amount 200000` | `AmountExceedsMaxAmount(1e23, 2e23)` |
| `--max-fee 0.005` | `MaxFeeExceeded(5e15, 1e16)` |
| `--to` = an N3 contract (GAS: `NepwUjd9GhqgNkrfXaxj9mmsFhFzGoFuWM`) | warning: GAS becomes a claimable on N3 (G43); the Neo X side doesn't revert |
| bad address checksum | rejected before any RPC |
| every run (T4 + `--n3-rpc` default) | `relay nothing waiting (Neo X withdrawal nonce 576 = N3 576). This doesn't show that the relay is running: …`, or `WARNING relay is N withdrawal(s) behind` when N3 lags |

Simulating without an account: `eth_call` with a **state override** that gives a dummy sender a balance. Leave the fee fields out of the simulation, as the CLI does, with a real sender too: with `maxFeePerGas` and no gas limit the node wants `value` **plus its gas cap × maxFeePerGas** (50,000,000 × 60 gwei = 3 GAS on T4) in the account and answers `insufficient funds` (G79).

## 4. Send on an Anvil fork of T4
```bash
anvil --port 8545 --fork-url https://testnet.rpc.banelabs.org/ --hardfork osaka
```
In a second terminal (Anvil dev account 0 is public and unlocked; no key involved):
```bash
npx tsx withdraw.ts --to Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn --amount 0.5 --rpc http://127.0.0.1:8545 --from 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --send
```
```
sent             0x32c2…9cef status success gasUsed 61819 effectiveGasPrice 37.5 gwei
NativeWithdrawal nonce 565 to 0xb248508F4ef7088E10c48f14D04bE3272cA29eee amount 50000000 datoshi from 0xf39F…2266
```
- Event `amount` is in **N3 datoshi** (wei ÷ 10^10), not wei.
- `withdrawalHash` in the event = `keccak256(uint256 nonce ‖ _to ‖ uint256 amountDatoshi)` with `_to` bytes as written: the EVM half of `bridge.md` §4a, checked by the script.
- The sender paid 0.51231821 GAS: 0.5 + 0.01 bridge fee + 61,819 gas at 37.5 gwei. On Neo X the base fee stays ≥ 20 gwei, so expect ≥ 40 gwei → **≈ 0.0025 GAS** tx cost (Anvil lets it drift down, G60).

## 5. Real T4 send (run 2026-12-03)
With a Foundry keystore holding T4 GAS (`cast wallet import <name> --interactive`):
```bash
npx tsx withdraw.ts --to <N3 address> --amount 0.1 --keystore <name> --send
```
It simulates first, then `cast send --account <name>` signs (with `--password-file ~/.foundry/password-files/<name>` if present, else cast prompts). Scripted: `NEOX_ACCOUNT=<name> bash scripts/verify_bridge_withdraw.sh` (step 6 polls the N3 balance for 15 min).

**Run 2026-12-03** (`t4-account` → `<maintainer's NeoLine address>`, 0.1 GAS): tx `(tx omitted)`, block 11,418,831, 61,819 gas at 40 gwei = 0.00247276 GAS, plus 0.1 + 0.01 bridge fee = **0.11247276 GAS** spent; event nonce 565, `to` `0xec0e4523…e0c8`, 10,000,000 datoshi. **Credited on N3 TestNet 14 days later**, in block 21,923,721 (2026-12-17 03:39 UTC, tx `(tx omitted)`): events `NativeWithdrawalRootUpdate` (565), GAS `Transfer` bridge → `<maintainer's NeoLine address>` 10,000,000 datoshi, `NativeWithdrawal` (565, same account, same amount). A plain account is paid directly; nothing to claim. The wait was the post-Huyao relay stall (`bridge.md` §1 box). Watch `nativeWithdrawalNonce` on N3 NeoXBridge `0x2ba94444d43c9a084a5660982a9f95f43f07422e` rather than assuming 1–2 minutes.

**Run 2026-12-28** (0.1 GAS, nonce 578): T4 tx `0x43dcc49b3a0cf94ee6f3fef0de1b1525ddd63ecce545343bcd0aea4d7ad06881`, 61,819 gas at 40 gwei, **0.11247276 GAS** total; credited on N3 TestNet after about 15 s.

**Run 2026-12-18** (`t4-account` → `<agent N3 address>`, 0.1 GAS; relay in sync before: 571 = 571): T4 tx `0x8781ada5f52f10b7749f2492739c4232be5b79a6d85a31481532644f70d2a64a`, block 11,669,846 (23:31:38 UTC, 2026-12-17), 61,819 gas at 40 gwei, same **0.11247276 GAS** total; nonce 572. N3 TestNet block 21,946,151 at 23:31:47 (tx `0x5b9e4e110187231d120fe783c9e208098d140a14f427d2db58b550a8a3ae6c8d`, sent by the relayer account `NSsMzYzdLsXG6mjp4MHyGZHuKssakqpv3g`): GAS `Transfer` of 10,000,000 datoshi straight to the account. **9 s end to end.** Check the relay before sending: `bash scripts/check_bridge_relay.sh` (every nonce pair, both directions; exit 2 on a gap).

## Not verified
- `claimNative(nonce)` on N3 for a contract recipient.
