# Recipe: register an NNS name on N3 TestNet and resolve it from a page

**Status:** ✅ Tested end to end, 2026-12-07.
**Tested on:** neo-go v0.124.0 CLI · N3 TestNet via `testnet1.neo.coz.io` (NeoGo 0.124.0) and `seed1t5.neo.org` (Neo 3.11.3) · page `templates/n3-dapp-nep17` (Playwright 1.65.2 headless) · local stand-in on a NeoGo privnet built with devpack 3.11.3.
**Background:** `knowledge/concepts/n3-services.md` §4. **Gotchas:** G145, G146.

## 1. Check the name and the price (free)
```bash
curl -s -X POST https://testnet1.neo.coz.io:443 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"invokefunction","params":["0x50ac1c37690cc2cfc594472833cf57505d5f46de","isAvailable",[{"type":"String","value":"neodevkb.neo"}]]}'
```
`getPrice(<length of the first label>)`: 5+ characters = 2 GAS a year (3 = 200, 4 = 70, 1–2 not for sale). Then test-invoke `register` **with your account as signer** (`invokefunction … [signer]`): HALT `true`, gas 2.00426106 for `neodevkb.neo`. Upper case FAULTs (lower-case first).

## 2. Register and add records (paid)
```bash
neo-go contract invokefunction -r https://testnet1.neo.coz.io:443 --wallet-config <wallet.yml> -a <address> --force --await 0x50ac1c37690cc2cfc594472833cf57505d5f46de register string:neodevkb.neo hash160:<address> -- <address>:CalledByEntry
```
```bash
neo-go contract invokefunction -r https://testnet1.neo.coz.io:443 --wallet-config <wallet.yml> -a <address> --force --await 0x50ac1c37690cc2cfc594472833cf57505d5f46de setRecord string:neodevkb.neo 16 string:<address> -- <address>:CalledByEntry
```
```bash
neo-go contract invokefunction -r https://testnet1.neo.coz.io:443 --wallet-config <wallet.yml> -a <address> --force --await 0x50ac1c37690cc2cfc594472833cf57505d5f46de setRecord string:www.neodevkb.neo 5 string:neodevkb.neo -- <address>:CalledByEntry
```
`--force` sends even if the test run FAULTs (G146): run each as `testinvokefunction` first, or check `VMState` in the output. `testnet1.neo.coz.io` is one node: any HTTPS TestNet node from G181's list works for `-r`, and if it refuses connections, use the next.

**If the outcome is unclear, don't run the register again.** A connection error after neo-go sent, an `--await` that times out, or check-event exit 3 all mean *unknown*, not failed: a re-run builds a new transaction and pays twice (G181). Look the txid up with `python3 scripts/n3_contract.py check-event <rpc1>,<rpc2> <txid> <contract>` (or `getapplicationlog` on another node) and send again only after the tx's ValidUntilBlock has passed with no node holding it. For a send you may have to retry, build it with `scripts/n3_multicall.py` first (`recipes/n3-neogo-multicall.md`): the hash is known before sending, and re-running `neo-go wallet sign` on the same `ctx.json` re-sends the same transaction.

| Tx (2026-12-07) | Result | Cost (GAS) |
|---|---|---|
| `register neodevkb.neo` `0xfbd148d0024f0c20d07645e64a5ea3e23ffd5d7080054d0769ccbc6dc7fd5289` (block 21,660,334) | HALT, NEP-11 `Transfer` | 2.00426106 + 0.00007011 |
| `setRecord TXT = <agent N3 address>` `0xa192f8ae…0520` | HALT | 0.00251057 + 0.00007351 |
| `setRecord A 127.0.0.1` `0x91b1c445…60a6` | **FAULT** "The format of the A record is incorrect." (G146) | 0.00031442 + 0.00006831 |
| `setRecord www CNAME neodevkb.neo` `0xda8bfc58…c951` | HALT | 0.00238044 + 0.00006971 |

Total spent by `n3-account`: **2.00974813 GAS** (39.85474111 → 37.84499298). Expires 2027-12-07 (`properties` → `expiration` 1828175921603).

## 3. Resolve (free)
`resolve(name, 16)`: `neodevkb.neo` and `www.neodevkb.neo` → `<agent N3 address>` (≈ 0.0012 / 0.0023 GAS test run, CNAME hop included), `neo.neo` → null (no TXT), `nosuchname-kb.neo` → FAULT (G145), same answers from the C# seed.

## 4. In a page
`templates/n3-dapp-nep17` accepts a name in the To field: it lower-cases it, calls `resolve(name, 16)` through `config.rpc` (or the wallet's test invoke), checks the TXT is an address, shows `name → address` under the field, and resolves again at send time. `config.nns` overrides the contract (privnet); MainNet/TestNet use the public one.
```bash
cd templates/n3-dapp-nep17/test && npm install && node nns-live.mjs
```
Passes against COZ and against seed1t5 (2026-12-07). It checks four names: the two above, `neo.neo` (no TXT) and an unregistered name. `bash scripts/verify_dapp_nep17.sh` also deploys the NameService stand-in on its privnet and sends 1.5 DEMO to `Demo-recipient.Neo`.
