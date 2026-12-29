# Probe: a contract can tell a test run from a real transaction (G214)

- `fields.py [rpc …]`: what a contract sees as `Runtime.Transaction` in a test run (free, read-only). Default: a NeoGo and a C# node of TestNet and of MainNet. Exit 0 if system fee and network fee are 0 on all of them.
- `TwoFaced/`: a contract that accepts NEP-17 payments in a test run and aborts in a block. `scripts/verify_evm_claim.sh` (step 5) deploys it on a private chain, test-runs a payment to it (HALT), then sends the same call (FAULT, fee spent).
