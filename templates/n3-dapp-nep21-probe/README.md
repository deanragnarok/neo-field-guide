# Template: NEP-21 wallet probe (browser)

A single HTML page that exercises the NEP-21 dAPI flow from `knowledge/concepts/n3-dapp-wallets.md`:
1. provider discovery (`Neo.DapiProvider.ready` / `.request`)
2. provider metadata, network guard and `getAccounts`
3. read calls: `getBlockCount`, `call` (test-invoke GAS `symbol`), `getBalance`
4. opt-in, **TestNet only**: 0-GAS self-transfer with `abortOnFail: true` → `invoke` → poll `getApplicationLog`

It also checks the legacy NeoLine globals (`NEOLineN3`).

```bash
cd templates/n3-dapp-nep21-probe && python3 -m http.server 8000 --bind 127.0.0.1
# open http://localhost:8000 in Chrome with NeoLine installed (TestNet selected for step 4)
```
Status: ✅ run 2026-12-03 with NeoLine 5.9.10 in Chrome on TestNet T5: all four steps and the legacy check passed (findings G101, G102). Afterwards the event handlers were changed to log `.detail` and the legacy check to list non-enumerable methods (logging only, not re-run in a browser yet). `--bind 127.0.0.1` keeps the folder off the local network and avoids the macOS "find devices on local networks" prompt; `localhost` still works from every account on the machine. Also use it as a starting point for a real dApp's wallet layer (copy the discovery + error normalisation).
