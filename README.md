# Neo Field Guide: a skill for AI coding agents (testers' release)

A knowledge base that helps an AI coding agent build on **Neo N3** and **Neo X**: smart contracts (C#, Go, Python, Java, Solidity), dApp pages with wallet connection, NeoFS, oracles, NNS and the N3 ↔ Neo X bridge. It holds checked facts, known traps with fixes ("gotchas"), tested step-by-step recipes, starter templates and helper scripts. Most of it was confirmed by running it on local chains, N3 TestNet and Neo X T4.

**This is a private beta.** Thanks for trying it. What breaks for you is exactly what we want to hear about.

## Install (one command)

In the folder of the project you want to build:

```
npx skills add deanragnarok/neo-field-guide
```

It asks which agents to install it for (Claude Code, Codex, Cursor and many others are supported) and puts the whole folder (knowledge, recipes, templates, scripts) into your project, where your agent finds it. Needs Node.js 18 or newer.

- Install for one agent without the questions: `npx skills add deanragnarok/neo-field-guide -a claude-code -y`
- Install for all your projects instead: add `-g`.
- **Update** (new fixes land often): `npx skills update`. Your agent will remind you if your copy is more than a week old (it reads `RELEASE.json`).
- Remove: `npx skills remove neo-field-guide`.

## What to try

Ask your agent for something real, in plain words, the way you'd ask a colleague. For example:

- "Build me a NEP-17 token on Neo N3 with a web page where people connect NeoLine and send it. Test it locally first."
- "Make an NFT collection on Neo X with a paid mint, and a page that works with MetaMask on the T4 testnet."
- "Write a Go contract that runs a GAS auction, with tests."
- "Store files on NeoFS from a web page, signed with the user's wallet."
- "Show me how to move GAS from Neo X back to an N3 address, and check the fees first."
- Something you actually need for your own project. That's the best test.

The agent should test on a local chain first, then TestNet. **It never needs your private key or seed phrase:** don't paste one into a chat. Use throwaway TestNet accounts for testing, and expect anything you put on TestNet to be public.

## Live demos (TestNet)
Some of the browser templates run live on NeoFS TestNet, so you can see them before building anything: <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/index.html>
- N3 token dApp (NeoLine or WalletConnect): <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/nep17/index.html>
- Neo X guestbook (MetaMask or WalletConnect): <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/guestbook/index.html>
- onesig session wallet on Neo X (MetaMask): <https://rest.t5.fs.neo.org/v1/objects/CJTQd2hrudXaFvjMny4Hjqyxs4ZtZfoMRT8euHh3E23s/by_attribute/FilePath/onesig/index.html>

**Use an account that holds no funds on any network, not your normal account switched to TestNet.** The demos share their web address with every other site on the NeoFS gateway, so a wallet connection you approve there also applies to those sites, and an address and its approval aren't limited to one network: another page there can switch your wallet to MainNet and ask for a real transfer (`knowledge/gotchas/neofs.md`, G177). Disconnect the site in your wallet afterwards.

## Reporting a problem

Open an issue: **[New issue → Problem report](https://github.com/deanragnarok/neo-field-guide/issues/new/choose)**. The form asks for:

1. What you asked your agent to build (the prompt, roughly).
2. Which agent and model (e.g. Claude Code with Opus, Codex, Cursor).
3. What went wrong: wrong facts, a step that failed, code that didn't build, a confusing page.
4. The error or output (paste the relevant part; **remove keys, passwords and anything private first**).

Also useful: the date in your copy's `RELEASE.json`, and whether you were on a local chain, TestNet or MainNet. If your agent wrote down something it found the knowledge base missed (the skill asks it to note this in your project's README), paste that too.

Every report is checked by reproducing it before anything in the knowledge base changes, and fixes reach you through `npx skills update`. Issues are public once this repository is public, so keep personal details out of them.

## What's inside

| Folder | What it is |
|---|---|
| `SKILL.md` | The entry point your agent reads: rules and an index of everything below |
| `knowledge/` | Concepts per area, gotchas (known traps with fixes, numbered G1…), a reference map of RPC methods and native contracts, a security-review guide |
| `recipes/` | Step-by-step guides that were run end to end, with tool versions, real costs and dates |
| `templates/` | Starter projects that build and pass their tests: contracts, dApp pages, CLIs, an indexer, a Godot game |
| `scripts/` | Helpers the agent runs: `review.py` (security checks), `n3_contract.py` (contract address and event checks), `verify_*.sh` (end-to-end checks of each template) |

Some confirmation notes mention the maintainers' own runs and accounts in placeholder form (`<agent N3 address>`, `n3-account`).

## Status

Beta. MIT licence (see `LICENSE`): use, copy and build on it freely, including commercially; keep the copyright notice.
