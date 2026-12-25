# Template: Neo X → N3 GAS withdrawal CLI (TypeScript)

`withdraw.ts` withdraws native GAS from Neo X to an N3 address through the native bridge (`TokenBridge.withdrawNative` at `0x1212…0004`).

What it does, in order:
1. Validates the N3 address and converts it to `_to` = the N3 script hash in **display order** (`0x` + neon-core `getScriptHashFromAddress`), and prints the reversed (wrong) value next to it (G73).
2. Reads the live native-bridge config (`nativeBridge()`: fee, min, max, decimal scaling) and the pause flags (`bridgePaused`, `withdrawalsPaused`, native `paused`).
3. Rounds the amount **down** to 8 decimals (multiple of 10^10 wei, G44), warns about min/max, sends `value = amount + fee` with `_maxFee = fee` (or `--max-fee`).
4. Asks an N3 RPC node whether the recipient is a **contract** (`getcontractstate`), and warns that the GAS then becomes a claimable that someone must claim on N3 (G43). Then compares the N3 bridge's `nativeWithdrawalNonce` with Neo X's withdrawal nonce: a gap means the relay is behind, and if it doesn't close within minutes the relay is stalled and the withdrawal waits until it resumes (14 days on TestNet after Huyao; native withdrawals aren't lost, `concepts/bridge.md` §1 box). `--n3-bridge` overrides the N3 bridge hash.
5. Sets Neo X fees: tip ≥ 20 gwei, max = 2 × max(base, 20 gwei) + tip (G7, G60).
6. Simulates with `eth_call`. With no `--from` it uses a dummy sender and a **state override** for its balance, so no account is needed. Custom errors are decoded (`InvalidAmount`, `AmountBelowMinAmount`, `MaxFeeExceeded`, …).
7. `--send` signs **through the node** (`eth_sendTransaction`), which works with Anvil `--unlocked` dev accounts. Then it decodes `NativeWithdrawal` and checks `to` and `amount`. Without `--send` it prints the equivalent `cast send … --account <keystore>` command for a real T4 send. **`--keystore <name> --send`** sends for real with a Foundry keystore: it simulates with viem, then `cast send --account <name>` signs, with `--password-file ~/.foundry/password-files/<name>` (or `$NEOX_PASSWORD_DIR/<name>`) if that file exists, else cast prompts. **It never handles private keys or passwords.** Refuses `--send` on Neo X MainNet without `--allow-mainnet`.

| Status | Detail |
|---|---|
| ✅ Live T4 simulation | All revert paths decoded on live T4: `InvalidAmount` (unrounded), `AmountBelowMinAmount`, `AmountExceedsMaxAmount`, `MaxFeeExceeded`; contract-recipient warning; viem 2.58.4, neon-core 5.10.1, Node 24, 2026-11-24 |
| ✅ Anvil T4 fork send | `withdrawNative` from Anvil dev account 0: event `to`/`amount` checked, bridge withdrawal nonce +1, `withdrawalHash` recomputed. 61,819 gas |
| ✅ Real T4 → N3 TestNet withdrawal with this CLI | `--keystore t4-account --send`, 0.1 GAS, 2026-12-18: relay check: nothing waiting before sending, nonce 572 credited on N3 TestNet 9 s after its T4 block (`scripts/verify_bridge_withdraw.sh` step 6; `recipes/neox-bridge-withdraw.md`). A byte-reversed `_to` was only tried on the bridge devnet (`recipes/neox-bridge-devnet.md`, 2026-12-03: it went to another account) |

## Use
```bash
npm ci
```
Dry run on T4 (no account needed):
```bash
npx tsx withdraw.ts --to <N3 address> --amount 0.5
```
Options: `--rpc <Neo X RPC>` (default T4), `--n3-rpc <N3 RPC>` (default: COZ TestNet/MainNet node matching the chain id), `--max-fee <GAS>`, `--from <0x…>` (simulate from a real account), `--send` (node-signed accounts only), `--no-round`, `--allow-mainnet`.

Automated check: `scripts/verify_bridge_withdraw.sh`. Recipe: `recipes/neox-bridge-withdraw.md`.

**Paying a contract (2026-12-07):** before sending, the CLI checks there is code at the bridge address (`eth_getCode`): a call with value to an address without code would succeed and keep the GAS. After sending it requires the bridge's `NativeWithdrawal` event, not just `status: success`. `verify_bridge_withdraw.sh` step 4b runs it on an empty Anvil chain (refused before sending).
