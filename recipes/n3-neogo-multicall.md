# Recipe: several contract calls in one N3 transaction, signed by the neo-go CLI

**Status:** ✅ Tested end to end on N3 TestNet, 2026-12-09.
**Tested with:** neo-go v0.124.0 (CLI, `--wallet-config`), Python 3 stdlib, `scripts/n3_multicall.py`, TestNet RPC `https://n3seed1.ngd.network:20332` (Neo 3.11.3).
**Gotchas:** G183 (the CLI sends one call per tx), G182 (network fee without the wallet's verification script), G181 (RPC failover; retry the same transaction, never build a new one), G30/G129 (`abortOnFail` on calls that return a bool), G12 (hash byte order).

**When:** a script or agent must send what a dApp page sends as one NEP-21 `invoke` with several invocations. Typical case: "transfer GAS to the contract, then call it" (stake + create game, deposit + action), all or nothing. `neo-go contract invokefunction` makes one call per transaction; two transactions aren't atomic and cost two fees.

**Also for headless page tests:** a test's stand-in wallet can hand each transaction the page asks for to this recipe, so TestNet games run with a throwaway wallet whose key never leaves neo-go (SKILL.md, *Headless page tests*).

## 1. Write the calls
`calls.json`: a list, in order. `args` are `invokefunction` parameters (`Hash160` as `0x…` display order, big integers as strings, `{"type": "Any"}` for null). Set `"abortOnFail": true` on a call that returns a bool (a NEP-17 `transfer`), so a `false` FAULTs the whole transaction instead of letting the next call run.
```json
[{"contract": "0xd2a4cff31913016155e38e474a2c06d08be276cf", "method": "transfer", "abortOnFail": true,
  "args": [{"type": "Hash160", "value": "0x<from hash>"}, {"type": "Hash160", "value": "0x<game contract hash>"},
           {"type": "Integer", "value": "10000000"}, {"type": "Any"}]},
 {"contract": "0x<game contract hash>", "method": "createGame", "args": [ … ]}]
```
GAS sent to a contract goes to its **hash** here (no address conversion, so no G141 trap). The contract's `onNEP17Payment` runs inside the first call, and the second sees the credit.

## 2. Build the transaction (free, nothing signed)
```bash
R=https://n3seed1.ngd.network:20332
python3 scripts/n3_multicall.py $R <from N-address> calls.json --out ctx.json
```
It test-runs the whole script with the sender as the only signer (`CalledByEntry`), stops with "Nothing written" if that FAULTs, and prints the fees and the transaction hash. Tested output (two GAS transfers):
```
tx 0x27b885895f7901dbe0d7572943f62140368a697720e073ae942b220dc9d4260c (2 calls, signer N… CalledByEntry, valid until block 21713003)
test run HALT, events Transfer, Transfer
fees: system 0.00368861 + network 0.00009351 = 0.00378212 GAS
context → ctx.json; sign and send with:
  neo-go wallet sign --wallet-config <cfg.yml> -a N… --in ctx.json -r <rpc> --await
```
- **System fee:** the test run's `gasconsumed` (`--extra-sysfee` adds a margin if state may change before the block).
- **Network fee:** `calculatenetworkfee`, priced with a stand-in single-signature signer of the same size (G182), so no wallet file is read. It's exact for a standard account; a multi-signature or contract sender needs more, and the node refuses the transaction (nothing spent).
- **ValidUntilBlock:** height + 1000 (`--blocks`), ≈ 50 min at 3 s blocks.
- `<rpc>` may be a comma-separated list. The script fails over to the next node, and then to the known public nodes of the same network (`--no-backups` turns that off).

`ctx.json` is neo-go's `ParameterContext`: `{"type": "Neo.Network.P2P.Payloads.Transaction", "network": 894710606, "hash": "0x…", "data": "<unsigned tx, base64>", "items": {}}`. `items` stays empty: neo-go adds the account's verification script from the wallet when it signs.

## 3. Sign and send with neo-go
```bash
neo-go wallet sign --wallet-config <cfg.yml> -a <from N-address> --in ctx.json -r $R --await
```
Tested output:
```
27b885895f7901dbe0d7572943f62140368a697720e073ae942b220dc9d4260c
OnChain:	true
VMState:	HALT
```
- The key stays inside neo-go (`--wallet-config` = `Path` + `Password` file; never read or print it).
- neo-go recomputes the hash from `data` and refuses a mismatch: `hash parameter doesn't match calculated verifiable hash`.
- **Retrying is safe:** running the same command on the same `ctx.json` re-sends the same transaction (same hash), so an RPC that drops out can't make you pay twice. Building a new context makes a new transaction. Do that only once the old one's ValidUntilBlock has passed and no node has it (G181).
- Without `-r` and with `--out signed.json`, neo-go only signs, and nothing is sent.

## 4. Check the result
```bash
curl -s -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getapplicationlog","params":["0x<hash>"]}' $R
```
Look for `vmstate` HALT and each call's events. Tested: HALT, `Transfer` × 2, sysfee 368,861 (= the test run), netfee 9,351 = 20 × 351 bytes + 2,331 (the formula in G182). When the transaction paid a contract, use `python3 scripts/n3_contract.py check-event $R 0x<hash> <contract> <Event>`. Exit 3 means "unknown, don't send again", not "failed".

## Failure modes
- **"test run FAULT … Nothing written":** a call fails now (balance, a contract rule, a `false` with `abortOnFail`). Fix the calls; nothing was sent.
- **`tx signers don't contain provided account`:** `-a` isn't the address the context was built for.
- **The node refuses the signed transaction** (neo-go prints the node's error; nothing is spent): the sender isn't a standard single-signature account (network fee too low), or holds too little GAS for both fees.
- **Witness scope:** the tool signs with `CalledByEntry` only. A contract that moves the sender's tokens from inside its own call needs `CustomContracts` (G42), which this tool doesn't build. Use a page or an SDK for that.

## Tests
`python3 scripts/tests/test_n3_multicall.py` (offline: byte layout and hash against a vector neo-go signed, build path on a fake RPC, a FAULTing test run writes nothing, neo-go accepts the context and refuses a wrong hash), `--live` (builds the same calls on TestNet; checks the netfee formula).
