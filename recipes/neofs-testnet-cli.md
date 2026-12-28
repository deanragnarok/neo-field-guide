# Recipe: NeoFS on N3 TestNet with neofs-cli (deposit, container, object, fees)

**Status:** ✅ Tested end to end, 2026-12-28 (wallet `neofs-account` = `<agent NeoFS address>`).
**Tested on:** `neofs-cli` v0.59.0 (built from `nspcc-dev/neofs-node` tag v0.59.0: `go build -o ~/go/bin/neofs-cli ./cmd/neofs-cli`; prints `Version: dev`), neo-go v0.125.0, TestNet storage nodes st1–st4.t5 (neofs-node 0.59.0), REST gateway `rest.t5.fs.neo.org`, N3 RPC `https://rpc.t5.n3.nspcc.ru:20331`.
**Background:** `knowledge/concepts/n3-services.md` §3. **Gotchas:** G141 (addendum), G144, G147, G148.

## 0. One unlock file for both tools
neo-go's `--wallet-config` reads `Path` and `Password` and ignores other keys; `neofs-cli -c` reads `wallet`, `address` and `password` (viper, case-insensitive). So one YAML file serves both:
```yaml
Path: "/Users/you/.neo-go/wallets/neofs-account.json"
Password: "…"
wallet: "/Users/you/.neo-go/wallets/neofs-account.json"
```
Checked with the public privnet wallet (`wallet1_solo.json`, password `one`) and a wrong password: neo-go → `password mismatch`, neofs-cli → `can't fetch private key: invalid password for the encrypted key`; the right one gets both to "connection refused" on a closed port. Never pass the password with a flag or the `NEOFS_CLI_PASSWORD` environment variable (it works, but leaks into process lists and shell history).

## 1. Deposit (N3 side, paid)
Deposit = a GAS transfer to the NeoFS contract (`data` null = credit yourself). Get the contract's address **from the chain** with the helper (SKILL.md rule; never from `util convert`, whose BE line `NRQXZ5…RmC2` cost 0.9 GAS here, G141 addendum), and check for the contract's own **`Deposit`** event afterwards:
```bash
RPCS=https://rpc.t5.n3.nspcc.ru:20331,https://n3seed1.ngd.network:20332,https://testnet1.neo.coz.io:443   # helpers fail over between these (G181)
R=${RPCS%%,*}   # neo-go takes one node; if it refuses connections, pick the next one
TO="$(python3 scripts/n3_contract.py address "$RPCS" 0x3c3f4b84773ef0141576e48c3ff60e5078235891)"   # NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV (NeoFS)
neo-go wallet nep17 transfer -r $R --wallet-config ~/.neo-go/wallets/neofs-account.yml --from <address> --to "$TO" --token GAS --amount 0.05 --force --await | tee deposit.log
python3 scripts/n3_contract.py check-event "$RPCS" "$(grep -Eo '^[0-9a-f]{64}' deposit.log | head -1)" 0x3c3f4b84773ef0141576e48c3ff60e5078235891 Deposit   # ok: Deposit; exit 3 = unknown
```
**If the outcome is unclear, don't run the deposit again.** A connection error after neo-go sent, an `--await` that times out, or check-event exit 3 all mean *unknown*, not failed: a re-run builds a new transaction and pays twice (G181). Look the txid up with `check-event "$RPCS" …` (or `getapplicationlog` on another node) and send again only after the tx's ValidUntilBlock has passed with no node holding it. For a send you may have to retry, build it with `scripts/n3_multicall.py` first (`recipes/n3-neogo-multicall.md`): the hash is known before sending, and re-running `neo-go wallet sign` on the same `ctx.json` re-sends the same transaction.
On the lost transfer (`0xb11e8cf3…bd68`) the same check exits 1: `HALTed but 0x3c3f… emitted no Deposit (events: Transfer from 0xd2a4…)`. Tx `0xd15b61d164d4745623a42ee74598fb710208d0d71b1fb11d967c2fecc1886dbf`: sysfee 0.00187052 + netfee 0.00007311. FS-chain credit within ≈ 7–15 s:
```bash
curl -s https://rest.t5.fs.neo.org/v1/accounting/balance/<address>     # {"precision":12,"value":"50000000000"}
neofs-cli -c ~/.neo-go/wallets/neofs-account.yml accounting balance -r grpcs://st1.t5.fs.neo.org:8082   # 0.05
```

## 2. Container (FS side, paid from the NeoFS balance)
```bash
neofs-cli -c ~/.neo-go/wallets/neofs-account.yml --address <address> container create -r grpcs://st1.t5.fs.neo.org:8082 --name neodevkb-c8 --policy 'REP 2' --basic-acl public-read -t 120s
```
→ `container creation request accepted for processing`, ID `GrsHZ65hXqDAXdsf6GGQQNVSrZm6mfarQtyRCgoNf26p` (9 s); `container get` found it ≈ 10 s later (owner = the wallet). **Cost 0.035 GAS** (0.05 → 0.015; the same 2026-12-28): 0.005 per alphabet node × 7 (G147).

## 3. Object put / get (free beyond storage per epoch)
```bash
neofs-cli -c ~/.neo-go/wallets/neofs-account.yml --address <address> object put -r grpcs://st1.t5.fs.neo.org:8082 --cid <cid> --file hello.txt --attributes Content-Type=text/plain
```
Don't add `FileName=` yourself: the CLI sets it and refuses (`can't override default filename attribute, use '--disable-filename' flag`). → OID `795Snc9ypT5kPQD7y8Mtzf5iThG2BxEA6PAv4ZohotvR`, stored on 2 nodes (`object nodes`: st4 + another). Read back identical from a different node (`object get -r grpcs://st3.t5.fs.neo.org:8082 … --file out.txt`) and from the REST gateway with no wallet: `GET https://rest.t5.fs.neo.org/v1/objects/<cid>/by_id/<oid>` (`content-type: text/plain`, `x-owner-id` = the wallet, unlike REST-gateway uploads, which the gateway owns).

## 4. Withdraw (not run: costs 7 GAS)
`withdraw(user, amount)` on the N3 contract: `amount` in **whole GAS**, signer scope `CalledByEntry, CustomContracts` with `allowedcontracts: [GAS]` (G148), and it pays 1 GAS to each of 7 alphabet nodes (G147). Test runs only: `python3 scripts/probes/neofs-rest/withdraw_dryrun.py`.

## Spend
`n3-account` → `neofs-account` 1 GAS (`0x82e7faee…e9f1`). Of that: 0.9 GAS lost to the wrong address (`0xb11e8cf3…bd68`), 0.05 GAS deposited (0.015 left in NeoFS after the container), ≈ 0.004 GAS N3 fees; `neofs-account` holds 0.04613895 GAS on N3. `n3-account` 37.84499298 → 36.84307556.
