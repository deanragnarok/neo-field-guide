#!/usr/bin/env python3
"""Security pattern checks for dApp pages, clients and scripts on both chains (
knowledge/security-review.md §5 and §6).

  python3 scripts/review_web.py <project folder or file>...   [--json] [--all]

Rules:
  KEY-IN-PAGE        high    a private key (WIF, 0x + 64 hex next to "key", or a seed phrase) in files that ship
                             to users (anything outside test/, tests/, scripts/ and probes/) (§5.1)
  KEY-IN-REPO        medium  the same in a test or script file: only a published test key belongs there (§5.1)
  N3-GLOBAL-SCOPE    high    a Global witness scope: any contract the tx calls can spend as the signer (§5.2)
  N3-ABORTONFAIL     medium  a NEP-21/WalletConnect `transfer` invocation without abortOnFail (G30, G129) (§5.3)
  NEOX-NO-CHAINID    medium  a Neo X page sends transactions but never checks the chain ID (§6.1)
  NEOX-FEES          medium  a Neo X sender sets no tip, or `forge script --broadcast` without
                             --priority-gas-price (G7, G66) (§6.2)
  SESSION-WALLET-UNCHECKED medium  onesig `deriveSessionWallet`/`deriveFromSignature` with no determinism check
                             (`assertDeterministic` or the `useSessionWallet` hook), or `verifyOnFirstDerive: false`
                             (G167) (§6.5)
  SESSION-KEY-STORED medium  onesig `useSessionWallet` without a `storage` option: the hook caches the session
                             wallet's private key in localStorage (G175) (§6.5)
  X402-NO-CAP        medium  an x402 buyer that pays whatever the 402 asks: Launa's buyer helpers (no spend
                             controls can be passed, G169), `wrapFetchWithPayment` with no `maxAmountPerPayment` or
                             policy, or spend controls switched off (§6.6)
  AGENT-PLACEHOLDER-ENDPOINT medium  an agent registration config still has the generator's
                             `https://YOUR_PUBLIC_HOST/…` service endpoint, which register publishes (G173) (§6.7)
  WALLET-ON-SHARED-ORIGIN high  a page that connects a wallet (NEP-21/NeoLine, EIP-1193/EIP-6963, WalletConnect)
                             in a project whose scripts or config host its pages on a NeoFS gateway (`neofs_site_deploy`,
                             or a `…/by_attribute/FilePath/….html` URL; Markdown isn't counted): every container's pages share the gateway's
                             origin, so the user's wallet approval covers them all (G177) (§8.5). One documented
                             exception, reported as info: a TestNet demo whose every shipped HTML page carries
                             <meta name="neo-demo" content="testnet"> and the visible banner "TestNet demo: connect a
                             test wallet account only…", and whose config files have no MainNet setting (N3 magic
                             860833102, Neo X chain 47763, or "mainnet"); with a MainNet config it stays high
"""
from __future__ import annotations

import re

from review_lib import Finding, iter_files, line_of, main_for, match_brace, read

EXTS = {".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".vue", ".svelte", ".json", ".py", ".sh", ".cs",
        ".go", ".java", ".env", ".yml", ".yaml", ".toml", ".md"}
NOT_SHIPPED = re.compile(r"(^|/)(test|tests|__tests__|e2e|scripts|probes|spec)(/|$)|\.test\.|\.spec\.")

WIF = re.compile(r"(?<![1-9A-HJ-NP-Za-km-z])[KL5][1-9A-HJ-NP-Za-km-z]{50,51}(?![1-9A-HJ-NP-Za-km-z])")
HEXKEY = re.compile(r"(?i)(priv(?:ate)?[_ -]?key|secret|signer[_ ]?key|wif|pk)\W{0,6}[\"'`=: ]+\s*[\"'`]?(0x)?[0-9a-f]{64}\b")
MNEMONIC = re.compile(r"(?i)(mnemonic|seed[_ ]?phrase|recovery[_ ]?phrase)\W{0,6}[\"'`=: ]+\s*[\"'`]((?:[a-z]{3,8} ){11,23}[a-z]{3,8})[\"'`]")
GLOBAL = re.compile(r"WitnessScope\s*\.\s*(?:Global|GLOBAL)\b|scopes?\s*[\"']?\s*[:=]\s*[\"'`]Global[\"'`]|"
                    r"[\"']scopes[\"']\s*:\s*(?:128|\"Global\")|--witness-scope\s+Global|AccountSigner\s*\.\s*global\w*\(|"
                    r"(?:\bN[1-9A-HJ-NP-Za-km-z]{33}|\b0x[0-9a-fA-F]{40}|\$\{?\w+\}?):Global\b")


def _b58check_ok(s: str) -> bool:
    """WIF candidates must pass the Base58Check checksum (cuts false positives on random-looking ids)."""
    import hashlib
    alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    n = 0
    for ch in s:
        n = n * 58 + alphabet.index(ch)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    if len(raw) < 5:
        return False
    body, chk = raw[:-4], raw[-4:]
    ok = hashlib.sha256(hashlib.sha256(body).digest()).digest()[:4] == chk
    return ok and body[:1] in (b"\x80", b"\xef") and len(body) in (33, 34)


def check_keys(path, rel: str, text: str):
    sev, rule = ("medium", "KEY-IN-REPO") if NOT_SHIPPED.search(rel) else ("high", "KEY-IN-PAGE")
    where = "a test/script file (only a published test key may be here)" if rule == "KEY-IN-REPO" else \
        "a file that ships to users: anyone who opens the page has the key"
    for rx, what in ((WIF, "WIF private key"), (HEXKEY, "hex private key"), (MNEMONIC, "seed phrase")):
        for m in rx.finditer(text):
            if rx is WIF and not _b58check_ok(m.group(0)):
                continue
            yield Finding(rule, sev, str(path), line_of(text, m.start()), f"{what} in {where}. Never put keys in code; "
                          "pages sign through the user's wallet (NEP-21, WalletConnect, EIP-1193).")


def check_global(path, text: str):
    for m in GLOBAL.finditer(text):
        yield Finding("N3-GLOBAL-SCOPE", "high", str(path), line_of(text, m.start()),
                      "Global witness scope: every contract this transaction calls can use the signer's witness "
                      "(and spend their tokens). Use CalledByEntry, or CustomContracts with the exact contracts (G42).")


def check_abort_on_fail(path, text: str):
    # Objects like { …, operation: "transfer", … } in page code: look at the surrounding object literal.
    for m in re.finditer(r"operation\s*:\s*[\"'`]transfer[\"'`]", text):
        a, depth = m.start(), 0
        while a > 0:
            a -= 1
            if text[a] == "}":
                depth += 1
            elif text[a] == "{":
                if depth == 0:
                    break
                depth -= 1
        obj = text[a:match_brace(text, a)]
        if "abortOnFail" not in obj:
            yield Finding("N3-ABORTONFAIL", "medium", str(path), line_of(text, m.start()),
                          "NEP-17 transfer invocation without abortOnFail: a failed transfer returns false and the tx "
                          "still HALTs, fees spent (G30). Add abortOnFail: true (boolean-returning methods only, G129).")


NEOX_HINT = re.compile(r"12227332|47763|neoxT4|neoxMainnet|neox|Neo X", re.I)
SENDS = re.compile(r"eth_sendTransaction|sendTransaction\s*\(|writeContract\s*\(|\.send\s*\(\s*\{|deployContract\s*\(")
CHAIN_CHECK = re.compile(r"eth_chainId|getChainId\s*\(|chainId\s*[!=]==?|wallet_switchEthereumChain|switchChain\s*\(|chainChanged")
TIP = re.compile(r"maxPriorityFeePerGas|gasPrice|priority-gas-price|--gas-price|eth_maxPriorityFeePerGas")


def check_neox(path, rel: str, text: str, project_text: str):
    if not NEOX_HINT.search(project_text):
        return
    if path.suffix in (".js", ".mjs", ".ts", ".tsx", ".jsx", ".html") and not NOT_SHIPPED.search(rel):
        m = SENDS.search(text)
        if m and not CHAIN_CHECK.search(project_text):
            yield Finding("NEOX-NO-CHAINID", "medium", str(path), line_of(text, m.start()),
                          "sends Neo X transactions but the page never checks the wallet's chain ID: check 12227332 (T4) "
                          "or 47763 (MainNet) and offer to switch before every send.")
        if m and not TIP.search(project_text):
            yield Finding("NEOX-FEES", "medium", str(path), line_of(text, m.start()),
                          "no tip set anywhere: Neo X refuses tips under 20 gwei, and fee-history estimates give 1 wei "
                          "(G7, G66). Set maxPriorityFeePerGas ≥ 20 gwei and maxFeePerGas ≥ 40 gwei.")
    if path.suffix in (".sh", ".md"):
        for m in re.finditer(r"(?m)^[ \t]*(?:\$ )?forge script[^\n]*--broadcast[^\n]*", text):
            cmd = m.group(0)
            j = m.end()
            while cmd.rstrip().endswith("\\"):   # continued lines
                k = text.find("\n", j + 1); k = len(text) if k < 0 else k
                cmd += text[j:k]; j = k
            if "--priority-gas-price" not in cmd and "anvil" not in cmd.lower() and "localhost" not in cmd and "127.0.0.1" not in cmd:
                yield Finding("NEOX-FEES", "medium", str(path), line_of(text, m.start()),
                              "`forge script --broadcast` without --priority-gas-price 20gwei --with-gas-price 40gwei: "
                              "Foundry picks a 1 wei tip on Neo X and the send is refused (G66).")


CODE = (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".vue", ".svelte")
TEST_ONLY = re.compile(r"(^|/)(test|tests|__tests__|e2e)(/|$)|\.test\.|\.spec\.")
ONESIG_DERIVE = re.compile(r"\b(?:deriveSessionWallet|deriveFromSignature)\s*\(")
ONESIG_CHECKED = re.compile(r"\bassertDeterministic\s*\(|\buseSessionWallet\s*\(")
ONESIG_OPTOUT = re.compile(r"verifyOnFirstDerive\s*:\s*false")
ONESIG_HOOK = re.compile(r"\buseSessionWallet\s*\(\s*")
ONESIG_STORAGE = re.compile(r"\bstorage\s*:")
AGENT_PLACEHOLDER = re.compile(r"[\"']?endpoint[\"']?\s*:\s*[\"'`]https?://YOUR_PUBLIC_HOST\b")
X402_LAUNA = re.compile(r"\b(?:BuyerClient\s*\.\s*create|createBuyerClient|payAndFetch|createPaymentFetch|"
                        r"buyerClientFrom(?:Env|PrivateKey|HederaCredentials))\s*\(")
X402_WRAP = re.compile(r"\bwrapFetchWithPayment(?:FromConfig)?\s*\(|\bwrapAxiosWithPayment\s*\(")
X402_CAPPED = re.compile(r"maxAmountPerPayment|\bpolicies\s*:|registerPolicy\s*\(")
X402_OPEN = re.compile(r"allowedAssets\s*:\s*true|spendControls\s*:\s*false|maxAmountPerPayment\s*:\s*false")


def check_agent_wallets(path, rel: str, text: str, project_text: str):
    if path.suffix not in CODE or TEST_ONLY.search(rel):
        return
    m = ONESIG_DERIVE.search(text)
    if m and not ONESIG_CHECKED.search(project_text):
        yield Finding("SESSION-WALLET-UNCHECKED", "medium", str(path), line_of(text, m.start()),
                      "onesig session wallet derived without a determinism check: a wallet that doesn't sign "
                      "deterministically (contract wallets, other clients, v 0/1 vs 27/28) gets a different wallet next "
                      "time and its funds are stranded. Call assertDeterministic once, or use useSessionWallet (G167).")
    for m in ONESIG_OPTOUT.finditer(text):
        yield Finding("SESSION-WALLET-UNCHECKED", "medium", str(path), line_of(text, m.start()),
                      "verifyOnFirstDerive: false trusts a first derivation that was never checked (G167).")
    for m in ONESIG_HOOK.finditer(text):
        if text[m.end():m.end() + 1] == "{":
            args = text[m.end():match_brace(text, m.end())]
        else:   # options passed as a variable: look for `storage:` anywhere in the file
            args = text
        if not ONESIG_STORAGE.search(args):
            yield Finding("SESSION-KEY-STORED", "medium", str(path), line_of(text, m.start()),
                          "useSessionWallet without a storage option caches the session wallet's private key in "
                          "localStorage, where any script on the origin can read it. Pass storage: null (or a "
                          "sessionStorage store), or cache only the address (G175).")
    for m in AGENT_PLACEHOLDER.finditer(text):
        yield Finding("AGENT-PLACEHOLDER-ENDPOINT", "medium", str(path), line_of(text, m.start()),
                      "the generator's placeholder service endpoint is still here; `npm run register` publishes it in "
                      "the agent's registration file. Use the public endpoint, or services: [] and active: false (G173).")
    for m in X402_LAUNA.finditer(text):
        yield Finding("X402-NO-CAP", "medium", str(path), line_of(text, m.start()),
                      "Launa buyer helper: no spend controls can be passed, so it pays whatever the 402 asks "
                      "(any amount with @x402 < 2.33, and it refuses xGAS on 2.33). Use @x402/fetch with allowedAssets, "
                      "maxAmountPerPayment and a payee policy (G169, G125).")
    m = X402_WRAP.search(text)
    if m and not X402_CAPPED.search(project_text):
        yield Finding("X402-NO-CAP", "medium", str(path), line_of(text, m.start()),
                      "x402 payments with no maxAmountPerPayment and no policy: the seller's 402 decides what you pay. "
                      "Cap the amount per asset and pin network, asset and payTo (G125, G169).")
    for m in X402_OPEN.finditer(text):
        yield Finding("X402-NO-CAP", "medium", str(path), line_of(text, m.start()),
                      "x402 spend controls switched off: any asset, any amount (G169).")


WALLET_CONNECT = re.compile(r"\bNEOLine(?:N3)?\s*\.\s*Init\b|Neo\s*\.\s*DapiProvider\b|NEO\.DapiProvider\b|"
                            r"window\s*\.\s*ethereum\b|eip6963:requestProvider|EthereumProvider\s*\.\s*init\b|"
                            r"@walletconnect/|wallet-connect-sdk|WcSdk\b|eth_requestAccounts")
DEMO_MARKER = re.compile(r"""<meta\s+name=["']neo-demo["']\s+content=["']testnet["']""", re.I)
DEMO_BANNER = "TestNet demo: connect a test wallet account only"
MAINNET_CONFIG = re.compile(r"\"network\"\s*:\s*\"?860833102\b|\"chainId\"\s*:\s*\"?(?:47763|0xbaa3)\b|mainnet", re.I)
GATEWAY_HOSTED = re.compile(r"neofs_site_deploy|/v1/objects/[^/\s\"'`]+/by_attribute/FilePath/[^\s\"'`)]*\.html?\b")


def _project_of(path, root):
    """The nearest folder (up to root) with a package.json, README.md or .git: one project in a multi-project tree."""
    d = path.parent
    while True:
        if any((d / n).exists() for n in ("package.json", "README.md", ".git")) or d == root or root not in d.parents:
            return d
        d = d.parent


def check_shared_origin(files_text: dict, root):
    """files_text: {path: (rel, text)}. Wallet code and gateway hosting must be in the same project."""
    import pathlib
    root = pathlib.Path(root)
    projects: dict = {}
    for p, (rel, t) in files_text.items():
        projects.setdefault(_project_of(p, root) if root.is_dir() else root, []).append((p, rel, t))
    for files in projects.values():
        # in a project nested inside another, the outer one's files don't see the inner one's (and vice versa)
        wallet = next(((p, t, m) for p, rel, t in files
                       if p.suffix in (".js", ".mjs", ".ts", ".tsx", ".jsx", ".html", ".vue", ".svelte")
                       and not NOT_SHIPPED.search(rel) and (m := WALLET_CONNECT.search(t))), None)
        if not wallet:
            continue
        pages = [(p, t) for p, rel, t in files if p.suffix in (".html", ".htm") and not NOT_SHIPPED.search(rel)]
        demo = bool(pages) and all(DEMO_MARKER.search(t) and DEMO_BANNER in t for p, t in pages)
        mainnet = next(((p, m) for p, rel, t in files if p.suffix == ".json" and p.name.startswith("config")
                        and (m := MAINNET_CONFIG.search(t))), None)
        for p, rel, t in files:
            if p.suffix == ".md":   # prose mentions don't host anything; deploy scripts and configs do
                continue
            m = GATEWAY_HOSTED.search(t)
            if m and demo and not mainnet:
                yield Finding("WALLET-ON-SHARED-ORIGIN", "info", str(p), line_of(t, m.start()),
                              "TestNet demo exception: every page is marked (neo-demo meta + banner) and no config is "
                              "MainNet. Fine for test accounts on TestNet; a real dApp needs its own domain (G177).")
                break
            if m and demo and mainnet:
                mp, mm = mainnet
                yield Finding("WALLET-ON-SHARED-ORIGIN", "high", str(p), line_of(t, m.start()),
                              f"marked as a TestNet demo, but {mp.name}:{line_of(read(mp), mm.start())} is a MainNet "
                              "config. The demo exception covers TestNet/T4 only: serve a MainNet dApp from your own "
                              "domain (templates/neofs-static-site/proxy.mjs) (G177).")
                break
            if m:
                wp, wt, wm = wallet
                yield Finding("WALLET-ON-SHARED-ORIGIN", "high", str(p), line_of(t, m.start()),
                              f"pages hosted on a NeoFS gateway, and {wp.name}:{line_of(wt, wm.start())} connects a wallet. "
                              "Every site on the gateway shares its origin, so the user's wallet approval (NeoLine per "
                              "hostname, MetaMask per origin, a WalletConnect session) also covers other people's pages "
                              "there: silent account reads, signing requests shown as your site. Serve the dApp from your "
                              "own domain (templates/neofs-static-site/proxy.mjs) (G177).")
                break


def check(paths):
    import pathlib
    for root in paths:
        root = pathlib.Path(root)
        files = list(iter_files([root], EXTS))
        project_text = "\n".join(read(f) for f in files if f.suffix in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".json", ".sh", ".toml"))
        yield from check_shared_origin({f: (str(f.relative_to(root)) if root.is_dir() else f.name, read(f)) for f in files}, root)
        for f in files:
            text = read(f)
            rel = str(f.relative_to(root)) if root.is_dir() else f.name
            yield from check_keys(f, rel, text)
            if f.suffix != ".md":
                yield from check_global(f, text)
            if f.suffix in (".js", ".mjs", ".ts", ".tsx", ".jsx", ".html"):
                yield from check_abort_on_fail(f, text)
            yield from check_neox(f, rel, text, project_text)
            yield from check_agent_wallets(f, rel, text, project_text)


if __name__ == "__main__":
    main_for(check, "Security pattern checks for dApp pages, clients and scripts (knowledge/security-review.md)")
