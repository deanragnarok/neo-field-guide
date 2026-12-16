# Same-block transfers probe (G199)

Checks whether NeoGo's transfer log (the data behind `getnep17transfers` and `getnep11transfers`) records
`Transfer` events from a contract deployed in the same block. Runs on NeoGo's in-process test chain
(`neotest`), no node, no network, no wallet.

```sh
cd scripts/probes/sameblock-transfers
go test ./tests/ -v -run TestSameBlockTransfers
```

Cases:
- **A**: mint inside `_deploy` (NEP-17 shape and NEP-11 shape), deploy alone in its block.
- **B**: deploy, then a mint in a second transaction of the same block.
- **C** (control): the same mints one block later.

The test passes either way and logs what it saw; it fails only if the control logs nothing. Result on
NeoGo v0.124.0 (2026-12-17): A and B log 0 of 1, C logs both, so the last line says "G199 present".
Go 1.26, module versions as in `templates/n3-go-starter`.
