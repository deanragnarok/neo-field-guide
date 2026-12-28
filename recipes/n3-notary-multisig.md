# Recipe: a 2-of-2 multisig spend through the Notary service (NeoGo)

**Status:** ✅ Verified 2026-12-28 with `bash scripts/verify_notary.sh` on a single-node NeoGo v0.125.0 privnet (Go 1.27.4). That privnet has Huyao on from block 0 (G100), so its fees are post-Huyao. Code: `scripts/probes/go-notary/main.go`.
**Not usable on public MainNet/TestNet (TestNet checked 2026-12-28, MainNet 2026-12-07):** no P2PNotary nodes are designated there (G85). Use this on your own network, or collect signatures off-chain on public networks.

## 1. Run the whole thing
```bash
bash scripts/verify_notary.sh
```
Needs Go, the neo-go CLI and the neo-go module source (`recipes/n3-go-contract-setup.md` §1), port 30333 free. Takes ~1.5 min. It uses NeoGo's **public** privnet wallets (`wallet1_solo.json`/`one`, `wallet2.json`/`two`, `wallet3.json`/`three`); no keys are created.

## 2. Network setup (what the script does)
Start from NeoGo's `config/protocol.privnet.docker.single.yml` and change:
- `ProtocolConfiguration.P2PSigExtensions: true` (enables the attributes, the Notary contract and the P2P payload).
- `ApplicationConfiguration.P2PNotary.Enabled: true` with `UnlockWallet` pointing at a wallet holding the node key.
- After start, the committee designates that key: `RoleManagement.designateAsRole(32, [pubkey])`:
```bash
neo-go contract invokefunction -r http://127.0.0.1:30333 --wallet-config wc.yml -a NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP --force --await 49cf4e5378ffcd4dec034fd98a174c5491e395e2 designateAsRole 32 '[' key:02b3622bf4017bdfe317c58aed5f4c753f206b7db896046fa7d774bbc4bf7f8dc2 ']' -- NfgHwwTi3wHAS8aFAN243C5vGbkYDpqLHP:CalledByEntry
```

## 3. Client flow (Go, `pkg/rpcclient/notary`)
1. **Each party deposits** GAS to the Notary contract: `gas.New(act).Transfer(me, notary.Hash, amount, &notary.OnNEP17PaymentData{Till: h + 1000})`. First deposit ≥ 2 × FEE (FEE = 0.1 GAS). `Till` must be at or past the `ValidUntilBlock` of every request you'll send (G85).
2. **Each party builds a multisig account view** from its own key: load the account, `acc.ConvertMultisig(2, keys.PublicKeys{pubA, pubB})`.
3. **Each party makes a notary actor**: `notary.NewActor(c, []actor.SignerAccount{{Signer: transaction.Signer{Account: M, Scopes: transaction.CalledByEntry}, Account: myMultisigAcc}}, mySimpleAcc)`. It appends the Notary signer and the `NotaryAssisted` attribute.
4. **One party builds the unsigned tx once** and shares the bytes:
   ```go
   tx, _ := nA.MakeUnsignedCall(gas.Hash, "transfer", nil, M, to, amount, nil)
   tx.ValidUntilBlock += delta   // G84: MaxNotValidBeforeDelta, otherwise the tx lives validators+1 blocks
   ```
5. **Each party signs its own copy** (`transaction.NewTransactionFromBytes(bytes)`, then `nX.Sign(copy)`) and sends it: `nX.Notarize(copy, nil)`. Each request carries the party's own fallback tx.
6. **Wait**: `nA.WaitSuccess(mainHash, fbHash, vub, nil)`. `ErrFallbackAccepted` means the main tx didn't complete and your fallback was mined (paid from your deposit).
7. **Withdraw** after the lock expires: `notary.New(act).Withdraw(me, me)` (before expiry the contract returns false; NeoGo's helper ASSERTs, so the test run FAULTs).

## 4. Expected results (genesis policy, NeoGo v0.125.0 privnet, Huyao on)
| Step | Result |
|---|---|
| Deposit 0.1 GAS (first) | FAULT `first deposit can not be less than 20000000, got 10000000` |
| Top-up with a lower `till` | FAULT `` `till` shouldn't be less than the previous value `` |
| Half-signed main tx sent normally | rejected, `signature check failed` |
| Both requests | main tx HALT, 2 sigs in the multisig witness, netfee **0.31599041** GAS = 3 × FEE + 0.0160, sysfee 0.0903286 GAS, paid by the treasury, deposits untouched |
| Only one request | fallback mined at `NotValidBefore` (midpoint of the main tx's lifetime), sender = Notary contract, netfee **0.11375** GAS taken from the deposit, main tx never mined |
| Request without a deposit | refused: `fallback transaction is valid after deposit is unlocked` |
| Withdraw before / after expiry | `false` (HALT) / HALT, deposit returned |

## Notes
- On the single-node privnet the node key is also the committee member, so that account earns 0.5 GAS per block; don't measure fees from its balance (the script reads them from the transactions).
- Other SDKs: neow3j and neo3-boa have no Notary wrappers (G49); neo-mamba not checked. Only NeoGo has a client-side request builder.
