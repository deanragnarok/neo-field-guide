# n3-rpc-iterator-client

Read **every item of an iterator** returned by an N3 contract method over JSON-RPC: NEP-11 `tokensOf` / `tokens`, `NEO.getAllCandidates`, any method returning `Iterator`. One file, Python standard library only, read-only (nothing is signed or sent).

**Status:** ✅ (macOS, Python 3.13.1):
- Neo-Express 3.11.3 (2026-12-09), NEP-11 `templates/n3-csharp-nep11`: `tokensOf(bob)` with 3 NFTs, `--page 2`, session and VM modes both return the 3 ids (`scripts/verify_csharp_nep11.sh`, last step).
- Public TestNet and MainNet, 2026-12-10, ContractManagement `getContractHashes` (TestNet 7,696 items, MainNet 758): `vm` and `auto` mode on all eight nodes in the table below return the full list, identical to a session read from the C# seed of the same network. Session mode works on the three nodes that still have sessions.
- Local NeoGo 0.124.0 privnet, 2026-12-14 (`scripts/verify_go_privnet.sh`): 250 storage items, `--page 50`, all three modes, with plain sessions, `SessionBackedByMPT`, `SessionExpansionEnabled` and both.
- `--selftest` (offline) includes `auto` mode with stubbed RPC answers: sessions switched off partway through (`traverseiterator` -601) and a replayed first page both fall back to `vm`; a FAULT does not. Live 2026-12-14: `getContractHashes` in `auto` mode returned 7,698 items from `testnet1.neo.coz.io` (sessions) and `testnet2.neo.coz.io` (fallback).

## Use
```bash
python3 iterate.py --selftest
```
```bash
python3 iterate.py http://127.0.0.1:50012 0x<nft-hash> tokensOf hash160:0x<owner> --page 100
```
```bash
python3 iterate.py https://testnet1.neo.coz.io:443 0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5 getAllCandidates
```
Args: `hash160:0x…` (big-endian, as displayed), `int:`, `str:`, `bytes:<base64>`, `bool:`. Output: JSON array of RPC stack items (`{"type":"ByteString","value":"<base64>"}` for NEP-11 tokenIds). From Python: `from iterate import iterate; iterate(url, hash, "tokensOf", [{"type":"Hash160","value":"0x…"}])`.

## An account's NNS names: `nns_names.py`
```bash
python3 nns_names.py https://testnet2.neo.coz.io:443 N… --max 20     # or a 0x script hash; --selftest offline
```
Reads at most `--max` (1–100) names of `tokensOf` inside the VM with one `invokescript` (this folder's window script, no sessions), then `properties` (expiry) and `resolve(name, 16)` (address record) per name, each its own call: an expired name is still listed by `tokensOf` but FAULTs both, and is reported as `"expired": true` instead of failing the list (G145). Output: JSON `[{name, expires, expired, txt, error}]`. Checked 2026-12-16 on TestNet (`testnet2.neo.coz.io`, `rpc.t5.n3.nspcc.ru`, `seed1t5.neo.org`), including an account whose only name has expired (`recipes/n3-nns.md` §5).

## How it works
| Mode | Calls | Works when |
|---|---|---|
| `session` | `invokefunction` → stack[0] `InteropInterface` with `id`, result has `session` → `traverseiterator(session, id, page)` until a short page → `terminatesession` (always, in `finally`) | Node has `SessionEnabled: true`, and paging advances (G70) |
| `vm` | `invokescript` with a script that calls the method, steps over the items already read and copies the next ≤ 500 into an Array inside the VM; one call per window until a short one (the window halves if it hits the VM's 2,048 stack items, G186) | Any node, any length. Each window re-runs the method, so its cost grows with the list; for tens of thousands of items use an indexer |
| `auto` (default) | `session`, and starts again with `vm` if anything on the session path fails: no sessions, a truncated inline expansion, sessions switched off partway through the read (`traverseiterator` error), or the first page returned again. Nothing from the failed session read is kept. A FAULT of the method itself is reported, not retried | Any node |

Every request gets a new JSON-RPC `id`. Some public endpoints cache responses by request body for ~2 s, so a fixed id makes every `traverseiterator` page look like the first one (G70).

## What the nodes actually do (checked 2026-12-13, G186)
| Node | `invokefunction` result | `traverseiterator` |
|---|---|---|
| Neo-Express 3.11.3 (local) | `session` + iterator `id` | pages correctly |
| `seed1t5.neo.org:20332` (TestNet), `seed1.neo.org:10332` (MainNet) (neo-cli 3.11.3 / 3.10.2) | `session` + iterator `id` | pages correctly |
| `mainnet1.neo.coz.io`, `testnet1.neo.coz.io` (NeoGo 0.124.0; `testnet1`: sessions off 2026-12-10, on 2026-12-13, off again 2026-12-16) | `session` + iterator `id` | pages correctly **only with a fresh request `id` per call**; an identical request within ~2 s gets the cached first page (G70) |
| `testnet2.neo.coz.io`, `mainnet2.neo.coz.io`, `rpc.t5.n3.nspcc.ru:20331`, `rpc10.n3.nspcc.ru:10331` (NeoGo 0.124.0) | no session; first 100 items inline under `"iterator"`, `"truncated": true` when there are more | `-601 Sessions disabled` |
| NeoGo privnet with `SessionExpansionEnabled: true` (local) | first 100 items inline under `"iterator"` **plus** `session` + `id` for the rest | pages correctly |

## Rules for client code
- Use a new JSON-RPC `id` on every request (G70).
- Never assume sessions: most public nodes have them off (G186). Handle the inline `iterator`/`truncated` form, and fall back to an in-VM read **in windows** (one Array for the whole list FAULTs past ~2,048 stack items).
- A session lives on the node that opened it: if your client fails over to another node (G181), start the read again there.
- Always `terminatesession`. Sessions are a limited pool (NeoGo default 20, 15 s lifetime).
- Use a page size ≤ the node's `MaxIteratorResultItems` (default 100 on both node types).
- Hash160 args: pass the big-endian `0x…` form to RPC; push **little-endian** bytes in scripts (G12).
