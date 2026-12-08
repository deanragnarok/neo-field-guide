# Gotchas: N3 Notary (multi-party signing)

Read this when the task involves Notary deposits, notary requests. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

<a id="g84"></a>
### G84 · Notary / Go SDK
**Gotcha:** **NeoGo's `notary.Actor.MakeUnsignedCall`/`MakeUnsignedRun` give the main tx a lifetime of only `validators + 1` blocks.** The notary actor adds `MaxNotValidBeforeDelta` (140) to `ValidUntilBlock` only on the signed paths (`MakeCall`, `MakeRun`, `MakeTunedCall`); the unsigned ones use the plain actor's `blockCount + validators + 1`. The unsigned path is exactly what a multi-party flow needs (one party builds the tx, every party signs its own copy), so on MainNet (7 validators, 3 s blocks) all parties would have ~24 s to submit before the main tx expires; the fallback then fires at the midpoint.

**Fix:** After `MakeUnsignedCall`, add the delta yourself before sharing the bytes: `tx.ValidUntilBlock += notary.NewReader(inv).GetMaxNotValidBeforeDelta()` (what the actor's `MainModifier` does). Every party must sign the **same** tx bytes (same nonce and VUB), so build once and distribute. Make sure each party's deposit lock covers the new VUB (G85 row on deposits).

**Confirmed:** `scripts/verify_notary.sh` 2026-11-26 (NeoGo v0.123.0 privnet: blockCount 9 → VUB 11; after `+= 140`, VUB 151 and both requests merged); source `pkg/rpcclient/actor/maker.go` `MakeUnsignedUncheckedRun`, `notary/actor.go` `NewDefaultActorOptions`

<a id="g85"></a>
### G85 · Notary
**Gotcha:** **Notary-assisted transactions don't work on public N3 MainNet or TestNet today.** The Notary native contract exists (`0xc1e14f19…ec3b`, `NotaryAssisted` attribute fee 0.1 GAS), but **no P2PNotary nodes are designated** (`RoleManagement.getDesignatedByRole(32, height)` returns an empty list on both), and C# nodes (seed1.neo.org, seed1t5) answer `submitnotaryrequest` with `Method not found`. A deposit would succeed and lock your GAS, but requests have no service to complete them. Separately, a request is refused unless the sender's **deposit lock (`till`) is at or past the fallback tx's `ValidUntilBlock`** (`fallback transaction is valid after deposit is unlocked`), which the KB didn't mention.

**Fix:** Collect signatures off-chain (partially signed tx / `ContractParametersContext`, within the ~4.8 h window, G17) for public networks. Use Notary only on your own network (NeoGo privnet with `P2PSigExtensions: true`, a `P2PNotary` service node and a committee `designateAsRole(32, …)`, see `scripts/verify_notary.sh`). Re-check the designation before relying on it: it's one committee tx away. Deposit with `till` ≥ current height + VUB increment (+ `MaxNotValidBeforeDelta`).

**Confirmed:** Read-only RPC 2026-11-26 on seed1.neo.org (MainNet) and seed1t5.neo.org (TestNet), both `/Neo:3.10.2/`; COZ endpoints not checked. Deposit-lock rule from the NeoGo v0.123.0 privnet run (`verify_notary.sh`) **Re-checked 2026-12-07** (`scripts/probes/neofs-rest/n3_side_checks.py`, via `testnet1`/`mainnet1.neo.coz.io`, NeoGo 0.124.0): `getDesignatedByRole(32)` still empty on both networks (Oracle 4, NeoFSAlphabet 7, StateValidator 4); COZ answers `submitnotaryrequest` with `Internal error` (no P2PSigExtensions).
