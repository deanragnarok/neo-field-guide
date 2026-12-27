#!/usr/bin/env python3
"""Security pattern checks for dApp pages, clients and scripts on both chains (
knowledge/security-review.md §5 and §6).

  python3 scripts/review_web.py <project folder or file>...   [--json] [--all]

Rules:
  KEY-IN-PAGE        high    a private key (WIF, 0x + 64 hex next to "key", or a seed phrase) in files that ship
                             to users (anything outside test/, tests/, scripts/ and probes/) (§5.1)
  KEY-IN-REPO        medium  the same in a test or script file: only a published test key belongs there; and anywhere,
                             a NEP-6 wallet's encrypted key (`"key": "6P…"`) or a neo-go wallet config (.yml/.yaml)
                             with a real `Password:` (§5.1)
  N3-GLOBAL-SCOPE    high    a Global witness scope: any contract the tx calls can spend as the signer (§5.2)
  N3-ABORTONFAIL     medium  a NEP-21/WalletConnect `transfer` or `vote` invocation without abortOnFail (G30, G129,
                             G151) (§5.3)
  NEOX-NO-CHAINID    medium  a Neo X page sends transactions but never checks the chain ID (§6.1)
  NEOX-FEES          medium  a Neo X sender sets no tip, or `forge script --broadcast` without
                             --priority-gas-price (G7, G66) (§6.2)
  EVM-SWEEP-DUST     low     a send meant to empty an EVM account with value = balance − gas × maxFeePerGas: an
                             EIP-1559 tx pays less than its cap, so the difference stays behind as dust too small to
                             send; use a legacy-type tx with an exact gasPrice (G192) (§6.5)
  SESSION-WALLET-UNCHECKED medium  onesig `deriveSessionWallet`/`deriveFromSignature` with no determinism check
                             (`assertDeterministic` or the `useSessionWallet` hook), or `verifyOnFirstDerive: false`
                             (G167) (§6.5)
  SESSION-KEY-STORED medium  onesig `useSessionWallet` without a `storage` option: the hook caches the session
                             wallet's private key in localStorage (G175) (§6.5)
  X402-NO-CAP        medium  an x402 buyer that pays whatever the 402 asks: Launa's buyer helpers (no spend
                             controls can be passed, G169), `wrapFetchWithPayment` with no `maxAmountPerPayment` or
                             policy, or spend controls switched off (§6.6)
  AGENT-PLACEHOLDER-ENDPOINT medium  an agent registration still has a placeholder URL, which register publishes
                             (Agentory CLI 1.4.3+ refuses only YOUR_PUBLIC_HOST; G173) (§6.7): an `endpoint:`/`image:` on `YOUR_PUBLIC_HOST` or an example domain
                             (example.com/.org/.net, *.example), or any such URL in a file that builds a registration
                             file (`registration-v1`, or `services:` next to `active: true|false`)
  AGENT-URI-NEOFS-TESTNET low  an ERC-8004 agent URI on the NeoFS TestNet gateway (`metadataUri` in an Agentory
                             config, or a `rest.t5.fs.neo.org` URL in a file that calls `setAgentURI`): Agentory
                             staging didn't read such a file for a T4 agent; use another host or a data: URI (G202) (§6.7)
  AGENT-KEY-IN-DEPLOY medium/low  an agent's signing key inside its project folder (`.agent-key`, or a relative
                             PRIVATE_KEY_FILE in .env): medium with a Dockerfile whose .dockerignore doesn't exclude it,
                             low in an A2A/MCP server project; .gitignore covers only git (G170) (§6.7)
  WALLET-ON-SHARED-ORIGIN high  a page that connects a wallet (NEP-21/NeoLine, EIP-1193/EIP-6963, WalletConnect) or
                             keeps keys in the origin's storage (Meshline `@meshline/sdk`/`storage-browser`,
                             `Nep6AccountSigner`, onesig session wallets)
                             in a project whose scripts or config host its pages on a NeoFS gateway (`neofs_site_deploy`,
                             or a `…/by_attribute/FilePath/….html` URL; Markdown isn't counted): every container's pages share the gateway's
                             origin, so the user's wallet approval covers them all (G177) (§8.5). One documented
                             exception, reported as info: a TestNet demo whose every shipped HTML page carries
                             <meta name="neo-demo" content="testnet"> and the visible banner "Use an account that holds
                             no funds on any network, not your normal account switched to TestNet. This page shares its
                             web address with other sites.", and whose config files have no MainNet setting (N3 magic
                             860833102, Neo X chain 47763, or "mainnet"); with a MainNet config it stays high
  UNKNOWN-GUARD-IN-STORAGE medium  a page hosted on a NeoFS gateway keeps its "outcome unknown, don't pay again"
                             record in localStorage/sessionStorage (a storage write in a file that says "outcome
                             unknown" / "don't pay|send|sign again") and its project never asks the chain for pending
                             sends (`getrawmempool` on N3, a "pending" nonce on Neo X): every site on the gateway shares
                             the origin's storage and can delete or forge the record, and the page then invites a
                             second payment (G181, G177) (§8.5)
  RPC-SINGLE-NODE    low     a shipped N3 page config (config*.json) whose "rpc" is one URL, not a list: public TestNet
                             nodes drop out for minutes (G181) (§5.5)
  UNKNOWN-AS-FAILED  medium  code that calls a payment failed when no app log / receipt came back: a null-log check
                             with a "fail" message on the same or next 2 lines, or a message like "timed out … failed";
                             the user pays again (G181) (§5.5)
  BRIDGE-TO-BYTE-ORDER high  in bridge code, the N3 `_to` taken in stored byte order: base58-decoded address bytes
                             [1:21], neo-go `util convert`'s BE line (or its first line), neon-js
                             `reverseHex(getScriptHashFromAddress(…))`, Go `StringBE()`: funds go to an unowned
                             account (G73) (§6.4)
  FEE-NO-STANDIN     low     page code calls `calculatenetworkfee` without the stand-in signer: NEP-21 gives no
                             verification script, so it can't price the user's tx (G182) (§5.4)
  FEE-HARDCODED      low     page code shows a fixed GAS fee ("about 1.65 GAS") or sets a non-zero fee field to a
                             literal (G182) (§5.4)
  WC-NO-NETWORK-CHECK medium  WalletConnect `createConnection` in a page whose project never checks the session's
                             chain or calls `getNetworkVersion`: the wallet may connect on another network (G136) (§5.4)
  NEOFS-NO-CONTENT-TYPE low  `neofs-cli object put` with `FilePath` (a website) and no Content-Type anywhere in the
                             file: browsers refuse the CSS/JS (G176) (§8.1)
  NEOFS-CLEANUP-UNSCOPED medium  a file that deletes NeoFS objects (`object delete` or a REST DELETE) and searches
                             with no filter, a `SiteDeploy` filter or an `NE` filter, and never mentions `SiteName`:
                             deletes other sites' objects (G180, G178) (§8.1)
  NEOFS-OPEN-DELETE  medium  a project that uses `eacl-public-read-write` (0x0FBFBFFF) and never denies DELETE to
                             OTHERS: anyone can delete the objects (G108) (§8.1)
  LOGIN-DOMAIN-FROM-REQUEST high  a wallet login (NEP-20 or SIWE) whose signed domain comes from the request's Host or
                             X-Forwarded-Host header: a fake site can relay a login (G210) (§5.6)
  NEP17-BY-SYMBOL    medium  code that reads `getnep17balances` and picks a token by its symbol or name: NeoGo MainNet
                             nodes list fake tokens named "GAS" with 100,000,000 for every address; match `assethash`
                             (G185) (§5.5)
  ITERATOR-SESSION-ONLY low  code that pages an iterator with `traverseiterator` and never handles the inline form
                             (`truncated`) or reads in the VM (`invokescript` with `Iterator.Next`): most public N3 nodes
                             have sessions off and return only the first 100 items (G186) (§5.5)
  JAVA-HASH-TOSTRING low     neow3j `Hash160/Hash256.toString()` compared as a string: 3.25+ adds `0x` and the
                             comparison breaks silently (G165)
"""
from __future__ import annotations

import re

from review_lib import Finding, iter_files, line_of, main_for, match_brace, read, strip_comments

EXTS = {".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".vue", ".svelte", ".json", ".py", ".sh", ".cs",
        ".go", ".java", ".env", ".yml", ".yaml", ".toml", ".md", ".gd"}
NOT_SHIPPED = re.compile(r"(^|/)(test|tests|__tests__|e2e|scripts|probes|spec)(/|$)|\.test\.|\.spec\.")

WIF = re.compile(r"(?<![1-9A-HJ-NP-Za-km-z])[KL5][1-9A-HJ-NP-Za-km-z]{50,51}(?![1-9A-HJ-NP-Za-km-z])")
HEXKEY = re.compile(r"(?i)(priv(?:ate)?[_ -]?key|secret|signer[_ ]?key|wif|pk)\W{0,6}[\"'`=: ]+\s*[\"'`]?(0x)?[0-9a-f]{64}\b")
MNEMONIC = re.compile(r"(?i)(mnemonic|seed[_ ]?phrase|recovery[_ ]?phrase)\W{0,6}[\"'`=: ]+\s*[\"'`]((?:[a-z]{3,8} ){11,23}[a-z]{3,8})[\"'`]")
NEP2_KEY = re.compile(r"[\"']key[\"']\s*:\s*[\"'](6P[1-9A-HJ-NP-Za-km-z]{56})[\"']")
WALLET_PASSWORD = re.compile(r"(?m)^\s*Password\s*:\s*([\"']?)([^\"'\n#]*)\1")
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
    for m in NEP2_KEY.finditer(text):
        yield Finding("KEY-IN-REPO", "medium", str(path), line_of(text, m.start()),
                      "a NEP-6 wallet's encrypted key (NEP-2 `6P…`) in the project: anyone with the repo can try "
                      "passwords offline, and with its password next to it the key is open. Keep wallets outside the "
                      "repo (chmod 600); tests sign through `neo-go wallet sign` or a published test account only.")
    if path.suffix in (".yml", ".yaml") and re.search(r"(?m)^\s*Path\s*:", text):
        for m in WALLET_PASSWORD.finditer(text):
            val = m.group(2).strip()
            if val and not re.match(r"[<$%{…]|\.\.\.|x+$|changeme$|your", val, re.I):
                yield Finding("KEY-IN-REPO", "medium", str(path), line_of(text, m.start()),
                              "a neo-go wallet config with its password in the project: with the wallet file, that's "
                              "the key. Keep the config outside the repo (chmod 600) and pass only its path "
                              "(--wallet-config ~/.neo-go/wallets/<name>.yml).")


def check_global(path, text: str):
    for m in GLOBAL.finditer(text):
        yield Finding("N3-GLOBAL-SCOPE", "high", str(path), line_of(text, m.start()),
                      "Global witness scope: every contract this transaction calls can use the signer's witness "
                      "(and spend their tokens). Use CalledByEntry, or CustomContracts with the exact contracts (G42).")


def check_abort_on_fail(path, text: str):
    # Objects like { …, operation: "transfer", … } in page code: look at the surrounding object literal.
    for m in re.finditer(r"operation\s*:\s*[\"'`](transfer|vote)[\"'`]", text):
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
        if "abortOnFail" not in obj and m.group(1) == "vote":
            yield Finding("N3-ABORTONFAIL", "medium", str(path), line_of(text, m.start()),
                          "NEO `vote` invocation without abortOnFail: vote returns false with HALT (not a candidate, no "
                          "witness, no NEO) and the fees are spent (G151). Add abortOnFail: true and check voteTo after.")
        elif "abortOnFail" not in obj:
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


SWEEP_1559 = re.compile(r"\bvalue[\"']?\s*[:=]\s*[^,}\n]*?-\s*[^,}\n]*?\b(?:maxFeePerGas|max_fee_per_gas)\b")


def check_evm_sweep(path, text: str):
    if path.suffix not in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".py"):
        return
    for m in SWEEP_1559.finditer(text):
        yield Finding("EVM-SWEEP-DUST", "low", str(path), line_of(text, m.start()),
                      "empties an account with value = balance − gas × maxFeePerGas: an EIP-1559 transaction pays less "
                      "than its cap, so gas × (cap − price paid) stays behind (0.00042 GAS on T4), less than any "
                      "transfer's fee. Send it as a legacy-type transaction (type: \"legacy\", gasPrice = next "
                      "block's base fee + tip, value = balance − gas × gasPrice): the session wallet ends at 0 (G192).")


CODE = (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".vue", ".svelte")
TEST_ONLY = re.compile(r"(^|/)(test|tests|__tests__|e2e)(/|$)|\.test\.|\.spec\.")
ONESIG_DERIVE = re.compile(r"\b(?:deriveSessionWallet|deriveFromSignature)\s*\(")
ONESIG_CHECKED = re.compile(r"\bassertDeterministic\s*\(|\buseSessionWallet\s*\(")
ONESIG_OPTOUT = re.compile(r"verifyOnFirstDerive\s*:\s*false")
ONESIG_HOOK = re.compile(r"\buseSessionWallet\s*\(\s*")
ONESIG_STORAGE = re.compile(r"\bstorage\s*:")
PLACEHOLDER_URL = r"https?://(?:YOUR_PUBLIC_HOST\b|(?:[\w-]+\.)*example(?:\.(?:com|org|net))?(?=[/:?#\"'`\s]|$))"
AGENT_PLACEHOLDER = re.compile(r"[\"']?(?:endpoint|image)[\"']?\s*:\s*[\"'`]" + PLACEHOLDER_URL)
AGENT_REG_FILE = re.compile(r"registration-v1|\bservices\s*[\"']?\s*:[\s\S]{0,400}?\bactive[\"']?\s*:\s*(?:true|false)|"
                            r"\bactive[\"']?\s*:\s*(?:true|false)[\s\S]{0,400}?\bservices\s*[\"']?\s*:")
AGENT_ANY_PLACEHOLDER = re.compile(r"[\"'`]" + PLACEHOLDER_URL)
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
    hits = {m.start(): m for m in AGENT_PLACEHOLDER.finditer(text)}
    if AGENT_REG_FILE.search(text):
        hits.update({m.start(): m for m in AGENT_ANY_PLACEHOLDER.finditer(text) if m.start() not in hits})
    seen_lines = set()
    for at in sorted(hits):
        ln = line_of(text, at)
        if ln in seen_lines:
            continue
        seen_lines.add(ln)
        yield Finding("AGENT-PLACEHOLDER-ENDPOINT", "medium", str(path), ln,
                      "a placeholder URL (YOUR_PUBLIC_HOST or an example domain) in an agent registration: registering "
                      "publishes it in the agent's registration file (Agentory CLI 1.4.3+ refuses only YOUR_PUBLIC_HOST). Use the real "
                      "public endpoint, or services: [] "
                      "and active: false until the agent is served (G173).")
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


# ---------- G181: one node, and "no log" read as "failed" ----------
LOCAL_URL = re.compile(r"https?://(?:127\.|localhost\b|0\.0\.0\.0|\[::1\]|host\.docker\.internal)")


def check_rpc_single(path, rel: str, text: str):
    if path.suffix != ".json" or not path.name.startswith("config") or NOT_SHIPPED.search(rel):
        return
    if re.search(r"\"chainId\"", text) and not re.search(r"\"network\"", text):
        return   # a Neo X config
    for m in re.finditer(r"\"rpc\"\s*:\s*\"(https?://[^\"]+)\"", text):
        if not LOCAL_URL.match(m.group(1)):
            yield Finding("RPC-SINGLE-NODE", "low", str(path), line_of(text, m.start()),
                          f"one RPC node ({m.group(1)}): public TestNet nodes refuse connections for minutes, mid-session "
                          "too, and the page stops reading. Give a list (HTTPS + CORS nodes in G181) and fail over on "
                          "every read, like templates/n3-dapp-nep17 `rpcCall`.")


LANG_OF = {".py": "py", ".gd": "py", ".sh": "py", ".js": "js", ".mjs": "js", ".cjs": "js", ".ts": "js", ".tsx": "js",
           ".jsx": "js", ".vue": "js", ".svelte": "js", ".cs": "cs", ".java": "java", ".go": "go"}
LOG_VARS = r"app_?log|appLog|applog|log|receipt|rcpt|txReceipt|tx_receipt|rc"
NULL_LOG = re.compile(r"\b(" + LOG_VARS + r")\s*(?:===?|is)\s*(?:null|nil|None|undefined)\b"
                      r"|!\s*(" + LOG_VARS + r")\b(?!\s*[.\[(=])"
                      r"|\bnot\s+(" + LOG_VARS + r")\b(?!\s*[.\[(=])")
LOG_SOURCE = re.compile(r"applicationlog|app_?log|receipt|waitFor", re.I)
STRING = re.compile(r"\"([^\"\n]*)\"|'([^'\n]*)'|`([^`\n]*)`")
FAIL_WORD = re.compile(r"\bfail(?:ed|s|ure)?\b|didn'?t go through|was not (?:paid|sent)", re.I)
WAIT_FAIL = re.compile(r"(?:timed? ?out|time-?out|after \d+\s*(?:s|sec|seconds|min)\b|no (?:app(?:lication)? ?log|receipt)|"
                       r"not (?:confirmed|mined|in a block))[^\n]{0,80}?(?:" + FAIL_WORD.pattern + ")|(?:" + FAIL_WORD.pattern +
                       r")[^\n]{0,80}?(?:timed? ?out|after \d+\s*(?:s|sec|seconds|min)\b|no (?:app(?:lication)? ?log|receipt)|"
                       r"not (?:confirmed|mined|in a block))", re.I)


def check_unknown_failed(path, rel: str, text: str):
    if TEST_ONLY.search(rel) or path.suffix not in LANG_OF and path.suffix != ".html":
        return
    src = strip_comments(text, LANG_OF[path.suffix]) if path.suffix in LANG_OF else text
    lines = src.split("\n")
    done = set()
    for i, line in enumerate(lines):
        nm = NULL_LOG.search(line)
        var = nm and next(g for g in nm.groups() if g)
        # the variable must hold an app log or receipt: assigned from something that names one
        if nm and re.search(r"\b" + var + r"\s*(?::[^=\n]*)?=(?!=)[^\n;]*?(?:" + LOG_SOURCE.pattern + ")", src, re.I):
            window = line[nm.start():] + ("\n" + lines[i + 1] if re.search(r"[{:)]\s*$", line) and i + 1 < len(lines) else "")
            for s in STRING.finditer(window):
                body = next(g for g in s.groups() if g is not None)
                if FAIL_WORD.search(body) and not re.search(r"unknown|don'?t (?:pay|send)|not pay again", body, re.I):
                    done.add(i + 1)
                    yield Finding("UNKNOWN-AS-FAILED", "medium", str(path), i + 1,
                                  f"no app log / receipt is reported as a failure (\"{body[:60]}\"). An RPC node that is "
                                  "down or slow gives no log for a tx that went through; the user pays again (G181). Say "
                                  "the outcome is unknown, show the txid, and tell them not to pay again; only a log with "
                                  "FAULT (or a receipt with status 0) is a failure.")
                    break
        for s in STRING.finditer(line):
            body = next(g for g in s.groups() if g is not None)
            if (i + 1) not in done and WAIT_FAIL.search(body):
                done.add(i + 1)
                yield Finding("UNKNOWN-AS-FAILED", "medium", str(path), i + 1,
                              f"a wait that ran out is reported as a failure (\"{body[:60]}\"): the tx may still be in a "
                              "block, or the node was down (G181). Say the outcome is unknown and not to pay again.")


# ---------- G73: the bridge's _to in display order ----------
BRIDGE_CONTEXT = re.compile(r"withdrawNative|withdrawToken|depositNative|depositToken|neoN3Token|NativeBridge|TokenBridge|MessageBridge")
BRIDGE_WRONG = [
    (re.compile(r"(?:bs58|base58|b58)\w*\s*\.\s*\w*decode\w*\s*\([^()]*(?:\([^()]*\))?[^()]*\)\s*(?:\.\s*(?:slice|subarray)\s*\(\s*1\s*,\s*21\s*\)|\[\s*1\s*:\s*21\s*\])"
                r"|b58decode(?:_check)?\s*\([^()]*\)\s*\[\s*1\s*:\s*(?:21)?\s*\]"),
     "the base58-decoded address bytes are the stored byte order"),
    (re.compile(r"util\s+convert[^\n]*(?:BE\s+ScriptHash|/BE/|grep\s+(?:-\w+\s+)?['\"]?BE\b|head\s+-(?:n\s*)?1\b|sed\s+-n\s+['\"]?1p)"),
     "neo-go `util convert`'s BE line (its first) is the stored byte order (G71)"),
    (re.compile(r"reverseHex\s*\(\s*(?:[\w.]+\.)?getScriptHashFromAddress\s*\("),
     "neon-js getScriptHashFromAddress is already the display order; reversing it gives the stored order"),
    (re.compile(r"\.StringBE\s*\(\s*\)"), "NeoGo's StringBE() is the stored byte order (G71)"),
]


def check_bridge_to(path, text: str):
    if path.suffix == ".md" or not BRIDGE_CONTEXT.search(text):
        return
    for rx, why in BRIDGE_WRONG:
        for m in rx.finditer(text):
            near = text[m.start():text.find("\n", m.end()) if text.find("\n", m.end()) > 0 else len(text)]
            if rx is BRIDGE_WRONG[0][0] and re.search(r"\.reverse\(\)|\[::-1\]|reverseHex", near):
                continue
            yield Finding("BRIDGE-TO-BYTE-ORDER", "high", str(path), line_of(text, m.start()),
                          f"N3 script hash for the bridge in the wrong byte order: {why}. `_to` (and `neoN3Token`) must be "
                          "the display order `0x…` (neon-js `'0x' + getScriptHashFromAddress(addr)`, neow3j "
                          "`Hash160.toString()`, neo-go `util convert`'s LE line); the reversed hash is a valid, unowned "
                          "account and the funds are lost (G73). Check it against an explorer's script hash.")


# ---------- G182: fee preview ----------
PAGE_CODE = (".js", ".mjs", ".ts", ".tsx", ".jsx", ".html", ".vue", ".svelte", ".gd")
STANDIN = re.compile(r"DCEDaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZBVuezJw|0c21036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296|"
                     r"feeProbeTx|FEE_PROBE|stand-?in", re.I)
FEE_TEXT = re.compile(r"(?i)(?:\bfees?\b|\babout\b|≈|~|\bcosts?\b|\bpay\b)[^<>\"'`\n{}$]{0,30}?(?<![\w.])\d+(?:\.\d+)?\s*GAS\b")
FEE_FIELD = re.compile(r"\b(?:networkFee|netfee|network_fee|systemFee|sysfee|system_fee|extraNetworkFee|extraSystemFee|fee)\s*[:=]\s*[\"']?[1-9][\d_]*")


def check_fees(path, rel: str, text: str):
    if path.suffix not in PAGE_CODE or NOT_SHIPPED.search(rel):
        return
    src = strip_comments(text, "py" if path.suffix == ".gd" else "js") if path.suffix != ".html" else re.sub(
        r"<!--[\s\S]*?-->", lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)
    m = re.search(r"calculatenetworkfee", src)
    if m and not STANDIN.search(src):
        yield Finding("FEE-NO-STANDIN", "low", str(path), line_of(src, m.start()),
                      "calculatenetworkfee from a page: NEP-21 gives no verification script, so the user's own tx can't "
                      "be priced, and a made-up script is refused (G80). Price it with the stand-in single-sig signer "
                      "(templates/n3-dapp-nep17 `feeProbeTx`) and say \"about\" (G182).")
    for m in FEE_TEXT.finditer(src):
        yield Finding("FEE-HARDCODED", "low", str(path), line_of(src, m.start()),
                      f"a fixed fee shown to the user (\"{m.group(0).strip()[:40]}\"): fees change with the script, the "
                      "network's hardforks and policy. Preview it from the chain (`invokescript` + `calculatenetworkfee` "
                      "on a stand-in tx, G182) or say the wallet shows the fee.")
        break
    for m in FEE_FIELD.finditer(src):
        yield Finding("FEE-HARDCODED", "low", str(path), line_of(src, m.start()),
                      "a hard-coded fee value: compute it from the chain (G182) or leave it to the wallet.")
        break


# ---------- NeoFS ----------
def check_neofs(path, text: str):
    p = str(path)
    puts = list(re.finditer(r"neofs-cli\s+(?:[^\n]*?\s)?object\s+put\b", text))
    if puts and "FilePath" in text and "Content-Type" not in text:
        yield Finding("NEOFS-NO-CONTENT-TYPE", "low", p, line_of(text, puts[0].start()),
                      "site files uploaded without a Content-Type attribute: the gateway serves CSS/JS as text/plain with "
                      "nosniff and browsers refuse them (G176). Set Content-Type per file from its extension "
                      "(scripts/neofs_site_deploy.sh does).")
    if re.search(r"object\s+delete\b|/v1/objects/[^\s\"'`]*\s*[\"'`]?[^\n]*DELETE|method\s*:\s*[\"']DELETE", text):
        for m in re.finditer(r"object\s+search\b[^\n]*", text):
            cmd = m.group(0)
            j = m.end()
            while cmd.rstrip().endswith("\\"):
                k = text.find("\n", j + 1); k = len(text) if k < 0 else k
                cmd += text[j:k]; j = k
            unscoped = "--filters" not in cmd and "--oid" not in cmd or re.search(r"SiteDeploy|\sNE\s", cmd)
            if unscoped and "SiteName" not in text:
                yield Finding("NEOFS-CLEANUP-UNSCOPED", "medium", p, line_of(text, m.start()),
                              "deletes objects found by a search that isn't limited to this site (no filter, a deploy-id "
                              "filter or an NE filter, and no SiteName): it also deletes other sites and hand-uploaded "
                              "files in the container (G180). Tag objects with SiteName and delete only that site's older "
                              "deploys (scripts/neofs_site_deploy.sh --site).")


DELETE_DENIED = re.compile(r"(?i)deny\W{1,40}delete|\bdelete\W{1,30}(?:action\W{1,5})?deny|\"DELETE\"[^}]{0,80}\"DENY\"")
OPEN_ACL = re.compile(r"eacl-public-read-write|0x0?FBFBFFF\b", re.I)


def check_project_level(files_text: dict, root):
    """NEOFS-OPEN-DELETE and WC-NO-NETWORK-CHECK look at a whole project (the nearest package.json/README/.git)."""
    import pathlib
    root = pathlib.Path(root)
    projects: dict = {}
    for p, (rel, t) in files_text.items():
        projects.setdefault(_project_of(p, root) if root.is_dir() else root, []).append((p, rel, t))
    for files in projects.values():
        alltext = "\n".join(t for p, rel, t in files)
        if not DELETE_DENIED.search(alltext):
            for p, rel, t in files:
                m = OPEN_ACL.search(t)
                if m:
                    yield Finding("NEOFS-OPEN-DELETE", "medium", str(p), line_of(t, m.start()),
                                  "eacl-public-read-write (0x0FBFBFFF) gives OTHERS every operation, and nothing here "
                                  "denies DELETE: anyone can delete the stored objects (G108). Set an eACL that denies "
                                  "PUT and DELETE to OTHERS (and check a stranger's DELETE gets 403).")
                    break
        code = "\n".join(t for p, rel, t in files if p.suffix in CODE)
        if not re.search(r"getNetworkVersion\s*\(|namespaces\??\.\s*neo3\??\.\s*accounts", code):
            for p, rel, t in files:
                if p.suffix in CODE and not NOT_SHIPPED.search(rel):
                    m = re.search(r"\.createConnection\s*\(", t)
                    if m:
                        yield Finding("WC-NO-NETWORK-CHECK", "medium", str(p), line_of(t, m.start()),
                                      "WalletConnect session used without checking its network: with sign-client ≥ 2.21 "
                                      "the chain you ask for is only optional and CoZ wallets approve their own (G136). "
                                      "Compare session.namespaces.neo3.accounts[0]'s chain and call getNetworkVersion; "
                                      "refuse to send on a mismatch.")
        yield from check_unknown_in_storage(files)


# ---------- G181 + G177: an "outcome unknown" record kept only in the shared origin's storage ----------
STORAGE_WRITE = re.compile(r"\b(?:localStorage|sessionStorage)\s*\.\s*setItem\s*\(|\b(?:localStorage|sessionStorage)\s*\[[^\]]+\]\s*=(?!=)")
UNKNOWN_GUARD = re.compile(r"outcome (?:is )?unknown|don'?t (?:pay|send|sign|request) (?:it )?again|never pay again", re.I)
CHAIN_RECHECK = re.compile(r"getrawmempool|blockTag\s*:\s*[\"']pending|eth_getTransactionCount[^\n]{0,120}pending"
                           r"|getTransactionCount\s*\([^)]*pending")


def check_unknown_in_storage(files):
    """files: [(path, rel, text)] of one project."""
    hosted = next(((p, m) for p, rel, t in files if p.suffix != ".md" and (m := GATEWAY_HOSTED.search(t))), None)
    if not hosted:
        return
    code = "\n".join(t for p, rel, t in files if p.suffix in CODE and not TEST_ONLY.search(rel))
    if CHAIN_RECHECK.search(code):
        return
    for p, rel, t in files:
        if p.suffix not in CODE or NOT_SHIPPED.search(rel):
            continue
        m = STORAGE_WRITE.search(t)
        if m and UNKNOWN_GUARD.search(t):
            hp, hm = hosted
            yield Finding("UNKNOWN-GUARD-IN-STORAGE", "medium", str(p), line_of(t, m.start()),
                          f"the \"outcome unknown, don't pay again\" record lives in browser storage, and "
                          f"{hp.name}:{line_of(read(hp), hm.start())} hosts the pages on a NeoFS gateway, whose origin (and "
                          "storage) every other site there shares: one can delete or forge the record and the page "
                          "offers the payment again (G181, G177). Before every send ask the chain: the stored tx on "
                          "several nodes, the mempool for the account's pending txs (getrawmempool; on Neo X the "
                          "\"pending\" nonce), and its recent matching sends (getnep17transfers merged over nodes, or "
                          "the contract's events/state). Keep storage as a hint only, or serve the dApp from your own domain.")


# ---------- G185: tokens by hash, never by symbol ----------
BY_SYMBOL = re.compile(r"""(?:\.|\[\s*["'])(?:symbol|name)(?:["']\s*\])?\s*(?:===?|!==?|\.equals\(|\.startsWith\()\s*["'`]\w+"""
                       r"""|["'`]\w+["'`]\s*(?:===?|!==?)\s*\w+(?:\.|\[\s*["'])(?:symbol|name)\b"""
                       r"""|\.get\(\s*["'](?:symbol|name)["'][^)]*\)\s*(?:===?|!=)\s*["']\w+""")


def check_by_symbol(path, rel: str, text: str):
    if path.suffix == ".md" or TEST_ONLY.search(rel) or not re.search(r"getnep17balances", text, re.I):
        return
    src = strip_comments(text, LANG_OF[path.suffix]) if path.suffix in LANG_OF else text
    if not re.search(r"getnep17balances", src, re.I):
        return   # only mentioned in a comment
    for m in BY_SYMBOL.finditer(src):
        line = src.split("\n")[line_of(src, m.start()) - 1]
        if re.search(r"assethash|asset_hash|assetHash", line):
            continue
        yield Finding("NEP17-BY-SYMBOL", "medium", str(path), line_of(src, m.start()),
                      "a token from getnep17balances picked by its symbol or name: anyone can deploy a token called "
                      "\"GAS\", and NeoGo MainNet nodes list such fakes with 100,000,000 for every address (G185). Match "
                      "`assethash` against the token's hash (GAS 0xd2a4cff31913016155e38e474a2c06d08be276cf, NEO "
                      "0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5), or call balanceOf on that hash.")
        break


# ---------- G186 ----------
def check_iterator_session(path, rel: str, text: str):
    if path.suffix == ".md" or TEST_ONLY.search(rel) or "traverseiterator" not in text.lower():
        return
    src = strip_comments(text, LANG_OF[path.suffix]) if path.suffix in LANG_OF else text
    m = re.search(r"traverseiterator", src, re.I)
    if not m or re.search(r"truncated|Iterator\.Next|System_Iterator_Next|SessionsDisabled|sessions? disabled", src, re.I):
        return
    yield Finding("ITERATOR-SESSION-ONLY", "low", str(path), line_of(src, m.start()),
                  "reads an iterator only through RPC sessions (traverseiterator). Most public N3 nodes (COZ testnet1/2, "
                  "mainnet2, NSPCC) have sessions off: no `session` in the result, only the first 100 items inline with "
                  "`truncated: true` (G186). Handle the inline form and read the rest in the VM in windows, like "
                  "templates/n3-rpc-iterator-client/iterate.py, or read a bounded list with one invokescript.")


# ---------- G210 ----------
LOGIN_MARK = re.compile(r"ECDSA-P256|\bNEP-?20\b|\bSiweMessage\b|\bcreateSiweMessage\b|sign in with your Ethereum account", re.I)
_HOST = (r"""(?:headers?(?:\(\s*\)\s*\)?)?\s*(?:\.\s*host\b|\[\s*["'](?:x-forwarded-)?host["']|\.\s*get\(\s*["'](?:x-forwarded-)?host["'])|"""
         r"""\b(?:req|request|ctx|c)\s*\.\s*(?:get|header)\(\s*["'](?:x-forwarded-)?host["']|"""
         r"""\b(?:req|request|r|ctx)\s*\.\s*(?:nextUrl\s*\.\s*)?(?:hostname|host)\b|"""
         r"""new\s+URL\(\s*(?:req|request)\s*\.\s*url\b[^)]*\)\s*\.\s*(?:hostname|host)\b)""")
HOST_DOMAIN = re.compile(r"""(?i)\bdomain\w*["']?\s*(?::=|=|:)\s*[^\n;]*?""" + _HOST)
# one step through a variable: `const h = req.headers.host` or `const { host: h } = req.headers`, then `domain: h`
HOST_VAR = re.compile(r"""(?i)(?:\b(?:const|let|var)\s+)?\b(\w+)\s*(?::=|=)\s*[^\n;=]*?""" + _HOST)
HOST_DESTRUCTURED = re.compile(r"""(?i)\{[^}\n]*?(?:\bhost\b|["']x-forwarded-host["'])\s*(?::\s*(\w+))?[^}\n]*\}\s*=\s*(?:req|request)\s*\.\s*headers\b""")


def check_login_domain(files_text: dict):
    if not any(LOGIN_MARK.search(t) for p, (_, t) in files_text.items() if p.suffix != ".md"):
        return
    for p, (rel, t) in files_text.items():
        if p.suffix not in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".cs", ".go", ".java") or NOT_SHIPPED.search(rel):
            continue
        lines = {line_of(t, m.start()) for m in HOST_DOMAIN.finditer(t)}
        names = {m.group(1) for m in HOST_VAR.finditer(t)} | {m.group(1) or "host" for m in HOST_DESTRUCTURED.finditer(t)}
        if "domain" in names:                      # `{ host: domain } = req.headers`, used as a shorthand later
            lines |= {line_of(t, m.start()) for m in HOST_DESTRUCTURED.finditer(t) if m.group(1) == "domain"}
        for name in names - {"domain"}:
            use = re.compile(r"""\bdomain\w*["']?\s*(?::=|=|:)\s*[^\n;,}]*?(?<![\w.])""" + re.escape(name) + r"\b")
            lines |= {line_of(t, m.start()) for m in use.finditer(t)}
        for line in sorted(lines):
            yield Finding("LOGIN-DOMAIN-FROM-REQUEST", "high", str(p), line,
                          "the domain of a wallet login comes from the request, so the caller chooses it: a fake site can "
                          "get its visitor's signature and use it here (G210). Take it from the server's configuration "
                          "(templates/n3-login).")


# ---------- G165 ----------
JAVA_HASH_STR = re.compile(r"\b\w*(?:[Hh]ash|Hash160|Hash256)\w*(?:\([^()]*\))?\s*\.\s*toString\s*\(\s*\)\s*\.\s*equals(?:IgnoreCase)?\s*\("
                           r"|\.equals(?:IgnoreCase)?\s*\(\s*\w*(?:[Hh]ash)\w*(?:\([^()]*\))?\s*\.\s*toString\s*\(\s*\)\s*\)")


def check_java_hash(path, text: str):
    if path.suffix != ".java":
        return
    src = strip_comments(text, "java")
    for m in JAVA_HASH_STR.finditer(src):
        yield Finding("JAVA-HASH-TOSTRING", "low", str(path), line_of(src, m.start()),
                      "a neow3j hash compared through toString(): from 3.25 it returns `0x…`, so a comparison with bare "
                      "hex is silently false (G165). Compare the Hash160 objects with equals(), or use toUnprefixedString().")


WALLET_CONNECT = re.compile(r"\bNEOLine(?:N3)?\s*\.\s*Init\b|Neo\s*\.\s*DapiProvider\b|NEO\.DapiProvider\b|"
                            r"window\s*\.\s*ethereum\b|eip6963:requestProvider|EthereumProvider\s*\.\s*init\b|"
                            r"@walletconnect/|wallet-connect-sdk|WcSdk\b|eth_requestAccounts|"
                            # pages that keep keys in the origin's storage: Meshline device keys (IndexedDB), NEP-6
                            # signing in the page, onesig session wallets (G166, G167, G175)
                            r"@meshline/sdk|@meshline/storage-browser|storage-browser|Nep6AccountSigner\b|"
                            r"@cityofzion/onesig|\b(?:deriveSessionWallet|deriveFromSignature|useSessionWallet)\s*\(")
DEMO_MARKER = re.compile(r"""<meta\s+name=["']neo-demo["']\s+content=["']testnet["']""", re.I)
DEMO_BANNER = ("Use an account that holds no funds on any network, not your normal account switched to TestNet. "
               "This page shares its web address with other sites.")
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
                              "MainNet. This covers the page's own config only: other pages on the gateway can still reuse the "
                              "approval and switch the wallet to MainNet, hence the banner. A real dApp needs its own domain (G177).")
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


AGENT_URI_T5 = re.compile(r"[\"']?metadataUri[\"']?\s*[:=]\s*[\"'`]https?://rest\.t5\.fs\.neo\.org")
T5_URL = re.compile(r"[\"'`]https?://rest\.t5\.fs\.neo\.org[^\"'`\s]*")


def check_agent_uri(path, text: str):
    """G202: Agentory staging didn't read a T4 agent's registration file on the NeoFS TestNet gateway."""
    if path.suffix == ".md":
        return
    hits = [m.start() for m in AGENT_URI_T5.finditer(text)]
    if not hits and re.search(r"\bsetAgentURI\b", text):
        hits = [m.start() for m in T5_URL.finditer(text)]
    for at in hits[:1]:
        yield Finding("AGENT-URI-NEOFS-TESTNET", "low", str(path), line_of(text, at),
                      "an agent registration URI on the NeoFS TestNet gateway: Agentory staging didn't read such a file "
                      "for a T4 agent, even when it loaded (observed 2026-12-17). Use another https host, a NeoFS "
                      "MainNet object or a data: URI, and publish the file before setAgentURI (G202).")


# ---------- G170: an agent's signing key inside the folder that gets deployed ----------
def _dockerignored(ignore_text: str, name: str) -> bool:
    """True if a .dockerignore excludes the top-level file `name` (last matching pattern wins, `!` re-includes)."""
    import fnmatch
    hit = False
    for line in ignore_text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        neg = line.startswith("!")
        pat = line[1:].strip() if neg else line
        pat = pat.lstrip("/").removeprefix("**/").rstrip("/")
        if fnmatch.fnmatch(name, pat):
            hit = not neg
    return hit


def check_agent_key_deploy(root):
    """AGENT-KEY-IN-DEPLOY: a key file (Agentory CLI's .agent-key, or a relative PRIVATE_KEY_FILE in .env) inside a
    project folder. With a Dockerfile whose .dockerignore doesn't exclude it: medium; with an agent server and no
    Dockerfile: low (rsync/scp/PaaS/NeoFS uploads of the folder ship it too)."""
    import os, pathlib
    from review_lib import SKIP_DIRS
    root = pathlib.Path(root)
    if not root.is_dir():
        return
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        dp = pathlib.Path(dirpath)
        keys = []
        if ".agent-key" in filenames:
            keys.append(".agent-key")
        if ".env" in filenames:
            m = re.search(r"(?m)^\s*(?:export\s+)?PRIVATE_KEY_FILE\s*=\s*[\"']?([^\s\"'#]+)", read(dp / ".env"))
            if m and not m.group(1).startswith(("/", "~", "$")) and (dp / m.group(1)).resolve().is_relative_to(dp.resolve()):
                rel = os.path.normpath(m.group(1))
                if rel not in keys:
                    keys.append(rel)
        if not keys:
            continue
        ignore = read(dp / ".dockerignore") if (dp / ".dockerignore").is_file() else ""
        for k in keys:
            where = dp / k if (dp / k).exists() else dp / ".env"
            if (dp / "Dockerfile").is_file():
                if not _dockerignored(ignore, k):
                    yield Finding("AGENT-KEY-IN-DEPLOY", "medium", str(where), 1,
                                  f"the signing key `{k}` is in a folder with a Dockerfile, and no .dockerignore excludes it: "
                                  "`docker build` copies it into the image, and whoever can pull the image owns the agent "
                                  "(its NFT and any GAS on the key) (G170). .gitignore covers only git. Move the key out "
                                  "(absolute PRIVATE_KEY_FILE, backup offline) or list it and .env in .dockerignore.")
            elif re.search(r"start:a2a|start:mcp|a2a-server|mcp-server", read(dp / "package.json") if (dp / "package.json").is_file() else ""):
                yield Finding("AGENT-KEY-IN-DEPLOY", "low", str(where), 1,
                              f"the signing key `{k}` is inside the agent's project, which is also the folder you deploy as its "
                              "server: rsync/scp, a PaaS or NeoFS upload ships it (.gitignore covers only git), and the "
                              "server doesn't need it (G170). After registering, move it out to an absolute PRIVATE_KEY_FILE "
                              "path and keep a backup offline.")


def check(paths):
    import pathlib
    for root in paths:
        root = pathlib.Path(root)
        files = list(iter_files([root], EXTS))
        project_text = "\n".join(read(f) for f in files if f.suffix in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".json", ".sh", ".toml"))
        files_text = {f: (str(f.relative_to(root)) if root.is_dir() else f.name, read(f)) for f in files}
        yield from check_shared_origin(files_text, root)
        yield from check_project_level(files_text, root)
        yield from check_agent_key_deploy(root)
        yield from check_login_domain(files_text)
        for f in files:
            text = read(f)
            rel = str(f.relative_to(root)) if root.is_dir() else f.name
            yield from check_keys(f, rel, text)
            if f.suffix != ".md":
                yield from check_global(f, text)
            if f.suffix in (".js", ".mjs", ".ts", ".tsx", ".jsx", ".html"):
                yield from check_abort_on_fail(f, text)
            yield from check_neox(f, rel, text, project_text)
            yield from check_evm_sweep(f, text)
            yield from check_agent_wallets(f, rel, text, project_text)
            yield from check_agent_uri(f, text)
            yield from check_rpc_single(f, rel, text)
            yield from check_unknown_failed(f, rel, text)
            yield from check_bridge_to(f, text)
            yield from check_fees(f, rel, text)
            yield from check_neofs(f, text)
            yield from check_java_hash(f, text)
            yield from check_by_symbol(f, rel, text)
            yield from check_iterator_session(f, rel, text)


if __name__ == "__main__":
    main_for(check, "Security pattern checks for dApp pages, clients and scripts (knowledge/security-review.md)")
