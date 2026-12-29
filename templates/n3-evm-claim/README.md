# Template: claim N3 tokens with a MetaMask signature

People on a list of Neo X (Ethereum-style) addresses sign a text with MetaMask and get a NEP-17 token on Neo N3. The contract checks the signature itself, so anyone can send the N3 transaction: the user's own N3 wallet, or a relayer that pays the fee for them.

| Part | What it does |
|---|---|
| `contract/` | `AllowClaim` (C#): holds the token, keeps the list, builds the text, checks the signature, pays out once per address |
| `web/` | Page without a build step (except the bundled viem helpers): MetaMask signs, a NEP-21 wallet or the relayer sends |
| `relayer/relayer.mjs` | Serves the page and sends claims with `neo-go` from an account you fund. Optional: without it, users need an N3 wallet with a little GAS |
| `test/` | Page and relayer tests, headless e2e, `dryrun-live.mjs` (the whole claim as a free test run on a live network) |

**Verified** 2026-12-29 with `bash scripts/verify_evm_claim.sh`. Tested with: devpack and nccs 3.11.6, .NET SDK 11.0.100, NeoGo 0.125.0, Node 24.22.3, viem 2.58.8, neon-dappkit 1.0.0, Playwright 1.65.2.

| Check | Status |
|---|---|
| Contract: 14 unit tests; each of 12 protections removed in turn makes one fail | ✅ |
| Page and relayer: 12 tests | ✅ |
| Page with stand-in wallets and the real relayer on a NeoGo private chain | ✅ |
| Deploy + list + fund + claim as one free test run on TestNet and MainNet, on a NeoGo and a C# node each | ✅ |
| Deployed on TestNet | not done |
| Real MetaMask and NeoLine | not done |

Steps to deploy and run it: `recipes/n3-evm-claim.md`.

## What the user signs
```
Claim 10.00000000 GAS on Neo N3
Only sign this on claim.example.org and only if the address after "To:" is yours.

To: N…
Token: N…
Claim contract: N…
Neo N3 network: 894710606
For: 0x…
Valid until (ms since 1970, UTC): …
```
Everything the claim decides is in it, so nobody can change the recipient, or use the signature on another network or another deployment. The contract builds the text from the call's arguments. The page builds it as well, from its own settings, the site name in the address bar and what the user typed, and signs only if both are the same: otherwise an RPC node could choose what the user signs. The site name is set when you deploy (`localhost:8788` works for a test); moving the page needs a contract update.

**A fake copy of the page is the main risk to your users.** It can show them their own address and have MetaMask sign the text with the thief's address after "To:". That signature is valid and the claim is final. The second line of the text warns about it, but only helps people who read it. Announce the one real address of your page, and tell people to check "To:" in MetaMask, not on the page.

## Design choices
- **One claim per address, for good.** The address is what's marked as used, not the signature: anyone can turn a valid signature into a second valid one (G211). `allow` skips an address that has claimed (event `AlreadyClaimed`), so running the same list twice can't pay twice, and nobody can block a correction by claiming first. For repeated claims, add a counter per address to the signed text.
- **The page sends the full public key along.** The node returns only the compressed key, and an Ethereum address is a hash of the full one.
- **An Ethereum address is a `ByteArray` parameter,** never `Hash160`: N3 tools reverse a `Hash160` (G12).
- **Changing someone's amount makes their earlier signature worthless,** because the amount is in the text.
- **After sending, the page asks the contract** which N3 address was paid (`claimedTo`). That is the answer whatever the wallet or relayer replied, and sending twice can't pay twice.
- **A signature stays valid until its deadline (one hour),** also after the user signs another one for a different address. Whichever arrives first counts, and the page shows the address that was really paid.
- **Only accounts with their own key can claim.** A contract wallet (a Safe, for example) has no key that matches its address; the page says so.

## The relayer
It pays for every transaction, also a failed one. So it:
- test-runs each claim and refuses what fails;
- builds the transaction itself with the fee from that test run, so `neo-go` only signs and sends exactly what was checked;
- refuses a recipient that is a contract, or that the node can't tell about: such a contract can accept the payment in the test run and abort in the block, over and over (G214). A contract can still appear at an empty address after the check, so the limits below are what caps the loss;
- sends at most 3 times per address a day (failed tries count) and 100 times an hour, and nothing that costs more than 0.05 GAS (`MAX_FEE_GAS`);
- signs with witness scope `None`, which gives no contract any right over its account.

Give it its own account with only a little GAS, not the contract owner's. The limits are kept in memory: a restart clears them. Put it behind HTTPS (it listens on 127.0.0.1) and add a rate limit per IP there.

## Tell your users
The owner can change the list, take tokens back out (`withdraw`) and replace the code (`update`) until people have claimed. Use a multisig owner on MainNet, or remove `update`.

A claim costs its sender about 0.007 GAS at live fees (system 0.0071347 + network 0.00009951, 381 bytes).
