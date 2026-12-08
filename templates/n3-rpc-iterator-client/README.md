# n3-rpc-iterator-client

Read **every item of an iterator** returned by an N3 contract method over JSON-RPC: NEP-11 `tokensOf` / `tokens`, `NEO.getAllCandidates`, any method returning `Iterator`. One file, Python standard library only, read-only (nothing is signed or sent).

**Status:** ✅ run 2026-11-21 (macOS, Python 3.13.1):
- Neo-Express 3.11.3 (2026-12-09), NEP-11 `templates/n3-csharp-nep11`: `tokensOf(bob)` with 3 NFTs, `--page 2`, session and VM modes both return the 3 ids (`scripts/verify_csharp_nep11.sh`, last step).
- Public TestNet, `NEO.getAllCandidates` (35 items), `--page 7`: identical results (same digest) from `seed1t5.neo.org` (neo-cli), `testnet1.neo.coz.io` and `testnet2.neo.coz.io` (both NeoGo 0.123.0) in every mode that the node supports (see below).
- **2026-11-22:** unique JSON-RPC id per call (G70 fix). Session mode now pages correctly on `testnet1` (35) and `mainnet1.neo.coz.io` (39), same digest as vm mode. Local NeoGo 0.123.0 privnet (`scripts/verify_go_privnet.sh`): 250 storage items, `--page 50`, all three modes, with plain sessions, `SessionBackedByMPT`, `SessionExpansionEnabled` and both.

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

## How it works
| Mode | Calls | Works when |
|---|---|---|
| `session` | `invokefunction` → stack[0] `InteropInterface` with `id`, result has `session` → `traverseiterator(session, id, page)` until a short page → `terminatesession` (always, in `finally`) | Node has `SessionEnabled: true`, and paging advances (G70) |
| `vm` | `invokescript` with a script that calls the method and copies the iterator into an Array inside the VM (same loop as the G68 test helper) | Any node. Bounded by the node's `MaxGasInvoke`, so fine for hundreds of items |
| `auto` (default) | `session`, and falls back to `vm` if the node has no sessions, truncates the inline expansion, or returns the first page again | Any node |

Every request gets a new JSON-RPC `id`. Some public endpoints cache responses by request body for ~2 s, so a fixed id makes every `traverseiterator` page look like the first one (G70).

## What the nodes actually do (2026-11-21, cause found 2026-11-22)
| Node | `invokefunction` result | `traverseiterator` |
|---|---|---|
| Neo-Express 3.11.3 (local) | `session` + iterator `id` | pages correctly |
| `seed1t5.neo.org:20332` (neo-cli, TestNet) | `session` + iterator `id` | pages correctly |
| `testnet1.neo.coz.io` / `mainnet1.neo.coz.io` (NeoGo 0.123.0) | `session` + iterator `id` | pages correctly **only with a fresh request `id` per call**; an identical request within ~2 s gets the cached first page (G70) |
| NeoGo 0.123.0 privnet, `SessionExpansionEnabled: true` (local) | first 100 items inline under `"iterator"` **plus** `session` + `id` for the rest | pages correctly |
| `testnet2.neo.coz.io` (NeoGo 0.123.0) | no session; items inline under `"iterator"` with `"truncated"` | n/a |

## Rules for client code
- Use a new JSON-RPC `id` on every request (G70).
- Never assume sessions: public nodes differ. Handle the inline `iterator`/`truncated` form, and fall back to an in-VM unwrap.
- Always `terminatesession`. Sessions are a limited pool (NeoGo default 20, 15 s lifetime).
- Use a page size ≤ the node's `MaxIteratorResultItems` (default 100 on both node types).
- Hash160 args: pass the big-endian `0x…` form to RPC; push **little-endian** bytes in scripts (G12).
