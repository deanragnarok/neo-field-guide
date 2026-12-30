#!/usr/bin/env python3
"""Security pattern checks for Neo N3 contracts in C#, Go (NeoGo), Python (neo3-boa) and Java (neow3j),
plus their manifests. Part of the security review: knowledge/security-review.md (section numbers below).

  python3 scripts/review_n3.py <contract folder or file>...   [--json] [--all]

Exit code 1 if there is an unsilenced high or medium finding. Rules:
  N3-VERIFY-WITNESS   high    `verify` returns an account's witness: that account can sign as the contract (§1.2)
  N3-VERIFY           medium  any other `verify`: say who can be a witness for the contract (§1.2)
  N3-PAYMENT-CALLER   high    onNEP17Payment/onNEP11Payment doesn't check which token called it (§2.1)
  N3-ORACLE-CALLER    high    oracle callback doesn't check the caller is the Oracle contract (§2.4)
  N3-ORACLE-WITNESS   medium  CheckWitness inside an oracle callback: false for normal requests (G74) (§2.4)
  N3-ORACLE-HOST      medium  an oracle URL on api.binance.com: TestNet's oracle nodes answer it with Error (255) (G212) (§2.4)
  N3-TRANSFER-RESULT  high    a token transfer's boolean result is ignored (G30) (§2.2)
  N3-LOCKED-FUNDS     medium  accepts tokens but never sends any out: whatever arrives is stuck (§2.3)
  N3-PULL-FROM-SELF   high    transfers from a caller-given `from` with no CheckWitness(from): passing the
                              contract's own hash spends its balance (Red4Sec NBN-01, N3 bridge) (§2.2)
  N3-SENDER-AUTH      medium  authorises by Transaction.Sender: a contract the user calls passes too (§1.1)
  N3-UPDATE-AUTH      high    update/destroy reachable without a witness check (§1.4)
  N3-UPDATE-TRUST     info    the owner can replace the code: full trust in the owner key (§1.4)
  N3-OWNER-BURN       medium  owner can burn (or move) any holder's tokens (§1.3)
  N3-RANDOM           medium  Runtime.GetRandom: predictable to the block's primary, repeats in tests (§3.2)
  N3-HASH-RANDOM      medium  a block or tx hash turned into a number ((BigInteger) or `%` on the same line as .Hash /
                              CurrentHash): known before the tx runs and abortable by a caller (G164, G159) (§3.2)
  N3-TIME             info    block time used: ms, set by the primary within limits (§3.1)
  N3-STRLEN           low     StdLib.strLen (C# also ByteString.TextElementCount(), Python also len() of a str): counts code points since Huyao,
                              text elements before on C# nodes, so a limit built on it changed at the fork (G98) (§4.3)
  N3-SIG-CHECK        info    CryptoLib.recoverSecp256K1 / verifyWithECDsa: both accept a high s, so a second valid signature can be
                              made from any valid one; the replay key must be a signed nonce, never the signature (G211) (§1.8)
  N3-TESTRUN-DETECT   medium  a contract reads the transaction's system or network fee: both are 0 in a test run, so it can
                              behave well only there; info for a decision on the gas left (G214) (§5.7)
  N3-DEVPACK-OLD      medium  a C# project builds with nccs or the devpack framework before 3.11.6: those compile some code to wrong
                              results without an error, and can leave a [NoReentrant] lock set for good (G213) (§0);
                              info when the version can't be read from the files
  N3-TEMP-STORAGE     info    TemporaryStorage.put: the record vanishes at validTill with no event, so a missing one must
                              mean "refuse", and nothing of value belongs in it (G89) (§4.2)
  N3-DEPLOY-MINT      info    tokens minted (a Transfer event) in _deploy: NeoGo nodes' getnep17/getnep11transfers
                              never list it, nor anything else the contract emits in its deploy block (G199) (§5.5)
  N3-PERMISSION-ANY   medium  manifest permission lets the contract call any method of any contract (§1.5)
  N3-STATIC-STATE     medium  C# static field assigned in a method: resets every call, so it keeps nothing (G21) (§1.6)
  N3-WRITE-AFTER-TRANSFER medium  storage written after an outgoing transfer in the same method: the receiver can
                              re-enter (onNEP17Payment) before the write (§2.2)
  N3-REVERSED-HASH    high    a well-known contract hash written in the other byte order (G12, G71, G141) (§4.1)
  N3-TRANSFER-THROWS  medium  a token's own `transfer` throws/asserts on a missing witness or low balance: NEP-17
                              says return false, and callers that branch on the result FAULT instead (G187) (§1.7)
  N3-NEP-SAFE         medium  manifest: a NEP-17/NEP-11 read method (symbol, balanceOf, ownerOf…) is not `safe` (G187) (§1.7)
  N3-NEP-EVENT        medium  manifest: the Transfer event's parameter types differ from the standard (G187) (§1.7)
  N3-NEP-UNDECLARED   low     manifest: has the NEP-17/NEP-11 methods but doesn't list the standard in
                              supportedstandards, so wallets and explorers don't treat it as a token (G187) (§1.7)
  N3-BATCH-PAYOUT     medium  a token transfer inside a loop (push payout to many receivers): one receiver contract
                              whose onNEP17Payment throws, asserts, aborts or burns the GAS FAULTs the whole batch,
                              and try/catch can't stop it for GAS/NEO (G189) (§2.3)
  BRIDGE-MSG-CALLER   medium  a message-bridge target (mentions the ExecutionManager or its executing nonce) with no
                              line comparing the calling script hash to the ExecutionManager (G113) (§6.4)
  BRIDGE-MSG-ORIGIN   medium  a message-bridge target that checks the ExecutionManager called it but never reads the
                              message's sender (getMetadata): any Neo X account can send the call (G113) (§6.4)
"""
from __future__ import annotations

import dataclasses
import json
import re

from review_lib import Finding, iter_files, line_of, main_for, match_brace, read, strip_comments

# Well-known contract hashes (display order, n3-core.md §native contracts; NNS and NeoFS from n3-services.md).
KNOWN = {
    "ContractManagement": "fffdc93764dbaddd97c48f252a53ea4643faa3fd",
    "StdLib": "acce6fd80d44e1796aa0c2c625e9e4e0ce39efc0",
    "CryptoLib": "726cb6e0cd8628a1350a611384688911ab75f51b",
    "Ledger": "da65b600f7124ce6c79950c1772a36403104f2be",
    "NEO": "ef4073a0f2b305a38ec4050e4d3d28bc40ea63f5",
    "GAS": "d2a4cff31913016155e38e474a2c06d08be276cf",
    "Policy": "cc5e4edd9f5f8dba8bb65734541df7a1c081c67b",
    "RoleManagement": "49cf4e5378ffcd4dec034fd98a174c5491e395e2",
    "Oracle": "fe924b7cfe89ddd271abaf7210a80a7e11178758",
    "Notary": "c1e14f19c3e60d0b9244d06dd7ba9b113135ec3b",
    "Treasury": "156326f25b1b5d839a4d326aeaa75383c9563ac1",
    "TemporaryStorage": "93463501fc72d6a55ba38ead9c8b1ae91b15c2bb",
    "NNS": "50ac1c37690cc2cfc594472833cf57505d5f46de",
    "NeoFS (TestNet)": "3c3f4b84773ef0141576e48c3ff60e5078235891",
}
REVERSED = {"".join(reversed(re.findall("..", h))): name for name, h in KNOWN.items()}

DEPLOY_MINT = re.compile(r"\b(?:_?[Mm]int|OnTransfer|onTransfer|on_transfer|PostTransfer)\s*[.(]|Notify\s*\(\s*\"Transfer\"")
LANG = {".cs": "cs", ".go": "go", ".py": "py", ".java": "java"}
CALLER_CHECK = re.compile(r"CallingScriptHash|GetCallingScriptHash|calling_script_hash|getCallingScriptHash", re.I)
WITNESS = re.compile(r"CheckWitness|check_witness|checkWitness", re.I)
ABORTS = re.compile(r"^\s*(?:throw\b|panic\(|abort\(\)|Helper\.abort\(|ExecutionEngine\.Abort\(|raise\b)", re.M)
_ABORT = r"(?:throw\b|panic\s*\(|raise\b|Helper\s*\.\s*abort\s*\(|ExecutionEngine\s*\.\s*Abort\s*\(|abort\s*\()"
_COND = (r"(?:[\w.]*(?:CheckWitness|check_witness|checkWitness)\s*\([^)]*\)"
         r"|[\w.()]*[Bb]alance\w*(?:\([^)]*\))?\s*<\s*\w*[Aa]mount\b|\w*[Aa]mount\s*>\s*[\w.()]*[Bb]alance\w*(?:\([^)]*\))?)")
TRANSFER_THROWS = re.compile(
    r"\bif\s*\(?\s*(?:!\s*|not\s+)?" + _COND + r"[^\n{:]*\)?\s*[:{]?\s*\n?\s*" + _ABORT
    + r"|(?:\bassert\s+|(?:ExecutionEngine\s*\.\s*)?\bAssert\s*\(\s*)[^\n;]*(?:CheckWitness|check_witness|checkWitness|[Bb]alance)")
NEP_READS = {"NEP-17": ("symbol", "decimals", "totalSupply", "balanceOf"),
             "NEP-11": ("symbol", "decimals", "totalSupply", "balanceOf", "tokensOf", "ownerOf", "tokens", "properties")}
NEP_TRANSFER_EVENT = {"NEP-17": ["Hash160", "Hash160", "Integer"], "NEP-11": ["Hash160", "Hash160", "Integer", "ByteArray"]}


@dataclasses.dataclass
class Method:
    name: str        # name as written
    abi: str         # name as it appears in the manifest (lower camel), lower-cased for matching
    params: str
    body: str
    line: int
    annotations: str = ""


def _abi(name: str) -> str:
    return name[:1].lower() + name[1:] if name and not name.startswith("_") else name


def methods(text: str, lang: str):
    """Top-level-ish methods with their bodies (comments already stripped)."""
    out = []
    if lang == "py":
        lines = text.split("\n")
        for i, ln in enumerate(lines):
            m = re.match(r"^(\s*)def\s+(\w+)\s*\((.*)", ln)
            if not m:
                continue
            ind = len(m.group(1))
            deco, k = [], i - 1
            while k >= 0 and lines[k].strip().startswith("@"):
                deco.append(lines[k].strip()); k -= 1
            j = i + 1
            while j < len(lines) and (not lines[j].strip() or len(lines[j]) - len(lines[j].lstrip()) > ind):
                j += 1
            name = m.group(2)
            nm = re.search(r"@public\([^)]*name\s*=\s*['\"](\w+)['\"]", " ".join(deco))
            abi = nm.group(1) if nm else name
            out.append(Method(name, abi.lower(), m.group(3), "\n".join(lines[i:j]), i + 1, " ".join(deco)))
        return out
    if lang == "go":
        pat = re.compile(r"^func\s+(?:\([^)]*\)\s*)?(\w+)\s*\(([^)]*)\)[^{\n]*\{", re.M)
    elif lang == "java":
        pat = re.compile(r"((?:^[ \t]*@[\w.]+(?:\([^)]*\))?\s*)*)^[ \t]*(?:public|private|protected)?[ \t]*static[^;{=\n]*?\b(\w+)\s*\(([^)]*)\)\s*(?:throws[^{]*)?\{", re.M)
    else:  # cs
        pat = re.compile(r"((?:^[ \t]*\[[^\]\n]*\][ \t]*\n)*)^[ \t]*(?:public|private|internal|protected)\b[^;{=\n(]*?\b(\w+)\s*\(([^)]*)\)\s*(\{|=>)", re.M)
    for m in pat.finditer(text):
        if lang == "go":
            ann, name, params = "", m.group(1), m.group(2)
            start = m.end() - 1
            end = match_brace(text, start)
        else:
            ann, name, params = m.group(1) or "", m.group(2), m.group(3)
            if lang == "cs" and m.group(4) == "=>":
                start = m.end(); end = text.find(";", start) + 1 or len(text)
            else:
                start = m.end() - 1; end = match_brace(text, start)
        if name in ("if", "for", "while", "switch", "catch", "return", "new"):
            continue
        out.append(Method(name, _abi(name).lower(), params, text[m.start(2) if lang != "go" else m.start(1):end],
                          line_of(text, m.start(2) if lang != "go" else m.start()), ann))
    return out


def is_payment(m: Method, lang: str) -> bool:
    return m.abi in ("onnep17payment", "onnep11payment") or bool(re.search(r"@OnNEP1[17]Payment", m.annotations))


def is_verify(m: Method, lang: str) -> bool:
    return m.abi == "verify" or "@OnVerification" in m.annotations


def oracle_callbacks(text: str):
    """Names passed as the callback to Oracle.Request / oracle.Request / OracleContract.request."""
    names = set()
    for m in re.finditer(r"(?:Oracle|oracle|OracleContract\(\)|new OracleContract\(\))\s*\.\s*[Rr]equest\s*\(([^;]*?)\)\s*[;\n]", text, re.S):
        lits = re.findall(r"['\"]([A-Za-z_]\w*)['\"]", m.group(1))
        if lits:
            names.add(lits[-1].lower())
    return names


TRANSFER_CALL = re.compile(
    r"\b(?:GAS|NEO|gas|neo|GasToken|NeoToken|new GasToken\(\)|new NeoToken\(\))\s*\.\s*[Tt]ransfer\s*\("
    r"|(?:Contract\.Call|contract\.Call|call_contract|Contract\.call)\s*\([^;\n]*?['\"]transfer['\"]"
    r"|\.\s*transfer\s*\(")
TRANSFER_USED = re.compile(r"Assert|assert|\bif\b|\breturn\b|!\s*[\w(.]|=(?!=)|require|&&|\|\||\bcheck\w*\(", re.I)



def loop_bodies(src: str, lang: str):
    """(start index, loop text) for each for/foreach/while loop; comments already stripped."""
    if lang == "py":
        lines = src.split("\n")
        offs = [0]
        for ln in lines:
            offs.append(offs[-1] + len(ln) + 1)
        for i, ln in enumerate(lines):
            m = re.match(r"^(\s*)(?:for|while)\b.*:\s*$", ln)
            if not m:
                continue
            ind, j = len(m.group(1)), i + 1
            while j < len(lines) and (not lines[j].strip() or len(lines[j]) - len(lines[j].lstrip()) > ind):
                j += 1
            yield offs[i], "\n".join(lines[i:j])
        return
    for m in re.finditer(r"\b(?:foreach|for|while)\b", src):
        i = m.end()
        if lang == "go":
            ob = src.find("{", i)
            if ob < 0 or "\n" in src[i:ob]:   # a Go for header sits on one line
                continue
            yield m.start(), src[m.start():match_brace(src, ob)]
            continue
        k = i
        while k < len(src) and src[k] in " \t\n":
            k += 1
        if k >= len(src) or src[k] != "(":
            continue
        depth = 0
        while k < len(src):
            depth += {"(": 1, ")": -1}.get(src[k], 0)
            k += 1
            if depth == 0:
                break
        while k < len(src) and src[k] in " \t\n":
            k += 1
        if k < len(src) and src[k] == "{":
            yield m.start(), src[m.start():match_brace(src, k)]
        elif k < len(src) and src[k] != ";":
            yield m.start(), src[m.start():(src.find(";", k) + 1) or len(src)]


def check_source(path, text: str, lang: str):
    src = strip_comments(text, lang)
    ms = methods(src, lang)
    callbacks = oracle_callbacks(src)
    p = str(path)
    owner_check = re.compile(r"IsOwner\(|RequireOwner\(|_assert_owner\(|assertOwner\(|onlyOwner|"
                             r"(?:CheckWitness|check_witness|checkWitness)\s*\(\s*(?:Get|get_|get)?[Oo]wner\b|"
                             r"(?:CheckWitness|check_witness|checkWitness)\s*\(\s*\w*[Oo]wner\s*\(?")

    guard_names = {g.name for g in ms if WITNESS.search(g.body) and not is_verify(g, lang)}

    def guarded(body):
        """Calls a helper of this file that checks a witness, or one named like an auth check."""
        return any(re.search(r"\b" + re.escape(n) + r"\s*\(", body) for n in guard_names) or bool(
            re.search(r"\b(?:Check|Require|Assert|Only|Ensure|Verify)\w*(?:Owner|Admin|Committee|Auth|Witness|Role)\w*\s*\(", body, re.I))

    for m in ms:
        body = m.body
        if is_verify(m, lang):
            if WITNESS.search(body):
                yield Finding("N3-VERIFY-WITNESS", "high", p, m.line,
                              "`verify` returns an account's witness, so that account can sign *as this contract* and move "
                              "anything at its address (the n3-dapp-nep17 flaw). Remove `verify` unless the contract must "
                              "be a witness, and then allow only exact calls.")
            else:
                yield Finding("N3-VERIFY", "medium", p, m.line,
                              "`verify` method: decide who may be a witness for this contract and test it with a real "
                              "transaction or `invokecontractverify` (test runs skip verify).")
        if is_payment(m, lang):
            only_aborts = bool(ABORTS.search(body)) and not re.search(r"\b(?:if)\b", body) and len(
                [ln for ln in body.split("\n")[1:] if ln.strip() and ln.strip() not in ("{", "}")]) <= 2
            if not CALLER_CHECK.search(body) and not only_aborts:
                yield Finding("N3-PAYMENT-CALLER", "high", p, m.line,
                              f"`{m.name}` doesn't check which contract called it. Anyone can call it directly with made-up "
                              "`from`/`amount`; compare the calling script hash with the token you accept.")
        if m.abi in callbacks:
            if not re.search(r"(?:CallingScriptHash|GetCallingScriptHash|calling_script_hash|getCallingScriptHash)"
                             r"[^;\n]*(?:Oracle|oracle)", body):
                yield Finding("N3-ORACLE-CALLER", "high", p, m.line,
                              f"oracle callback `{m.name}` doesn't check the caller is the Oracle contract: anyone could "
                              "call it with a made-up result.")
            if WITNESS.search(body):
                yield Finding("N3-ORACLE-WITNESS", "medium", p, m.line,
                              f"CheckWitness inside oracle callback `{m.name}` is false for a normal request (G74). "
                              "Authorise in the request method and store who asked.")
        if re.search(r"ContractManagement\s*\.\s*(?:Update|update|Destroy|destroy)\s*\(|management\s*\.\s*(?:Update|Destroy)\s*\(", body):
            if not WITNESS.search(body) and not owner_check.search(body) and not guarded(body):
                yield Finding("N3-UPDATE-AUTH", "high", p, m.line,
                              f"`{m.name}` updates or destroys the contract without a witness check: anyone can replace it.")
            else:
                yield Finding("N3-UPDATE-TRUST", "info", p, m.line,
                              f"`{m.name}`: the owner can replace this contract's code. If it holds users' funds, use a "
                              "multisig owner and/or a timelock, or remove it before MainNet, and say so to users.")
        if m.abi in ("burn", "burnfrom") and owner_check.search(body):
            params = [x.strip().split()[-1] if lang in ("cs", "java") else x.strip().split()[0]
                      for x in m.params.split(",") if x.strip()]
            params = [x.split(":")[0] for x in params]
            acct = next((x for x in params if re.search(r"account|from|holder|owner|address", x, re.I)), None)
            if acct and not re.search(r"(?:CheckWitness|check_witness|checkWitness)\s*\(\s*" + re.escape(acct) + r"\b", body):
                yield Finding("N3-OWNER-BURN", "medium", p, m.line,
                              f"`{m.name}({acct}, …)` lets the owner burn any holder's tokens. Require the holder's witness, "
                              "or state this power plainly to holders.")
        if m.abi == "transfer" and len([x for x in m.params.split(",") if x.strip()]) >= 3:
            hit = TRANSFER_THROWS.search(body)
            if hit:
                yield Finding("N3-TRANSFER-THROWS", "medium", p, m.line + body[:hit.start()].count("\n"),
                              f"`{m.name}` throws when the sender's witness is missing or the balance is too low. NEP-17 "
                              "says return false (NEP-11: should); a contract that calls it and branches on the result "
                              "FAULTs instead. Return false; throw only for invalid arguments (G187).")

    for m in ms:
        for t in re.finditer(r"\.\s*[Tt]ransfer\s*\(\s*(\w+)\s*,|['\"]transfer['\"]\s*,\s*(?:(?:CallFlags|contract)\.\w+\s*,\s*)?\[?\s*(\w+)\s*,", m.body):
            frm = t.group(1) or t.group(2)
            pnames = re.findall(r"(\w+)\s*(?:[:,)]|$)", m.params) + [w for w in re.findall(r"\w+", m.params)]
            if frm not in pnames or frm in ("self", "this"):
                continue
            if re.search(r"(?:CheckWitness|check_witness|checkWitness)\s*\(\s*" + frm + r"\b", m.body):
                continue
            ex = r"[\w.]*(?:ExecutingScriptHash|executing_script_hash|getExecutingScriptHash)(?:\(\))?"
            cmp_ = r"\s*(?:==|!=|\.Equals\(|\.equals\()\s*"
            if re.search(r"\b" + frm + cmp_ + ex + "|" + ex + cmp_ + frm + r"\b", m.body):
                continue
            yield Finding("N3-PULL-FROM-SELF", "high", p, m.line,
                          f"`{m.name}` transfers tokens from the caller-given `{frm}` without CheckWitness({frm}). If {frm} is "
                          "this contract's own hash the token sees the contract as caller and allows it: anyone can spend "
                          "the contract's balance (Red4Sec NBN-01, N3 bridge deposit, 2024).")
            break
        if m.abi not in ("_deploy",) and re.search(
                r"(?:Transaction\.Sender|GetScriptContainer\(\)\.Sender|script_container\.sender|tx\.sender)\s*(?:==|!=|\.Equals|\.equals)|"
                r"(?:==|!=)\s*(?:Runtime\.)?(?:Transaction\.Sender|runtime\.GetScriptContainer\(\)\.Sender|runtime\.script_container\.sender)", m.body):
            yield Finding("N3-SENDER-AUTH", "medium", p, m.line,
                          f"`{m.name}` authorises by the transaction sender. Any contract the user calls in the same tx "
                          "passes this check too; use CheckWitness(account).")
    payers = [m for m in ms if is_payment(m, lang)]
    accepting = [m for m in payers if not (ABORTS.search(m.body) and not re.search(r"\bif\b", m.body))]
    if accepting and not TRANSFER_CALL.search(src):
        yield Finding("N3-LOCKED-FUNDS", "medium", p, accepting[0].line,
                      f"`{accepting[0].name}` accepts tokens but the contract never calls `transfer`: anything sent here "
                      "stays here forever (or until an `update`). Add a guarded way out, or refuse payments.")
    for mm in re.finditer(r"Runtime\s*\.\s*GetRandom|runtime\s*\.\s*GetRandom|get_random\s*\(|Runtime\s*\.\s*getRandom", src):
        yield Finding("N3-RANDOM", "medium", p, line_of(src, mm.start()),
                      "Runtime.GetRandom is known to the block's primary before the block is final and repeats for "
                      "identical calls in Neo.SmartContract.Testing (G126). Don't let it decide anything valuable alone "
                      "(commit-reveal), and keep gas equal for every outcome (G127).")
    for mm in re.finditer(r"(?:\(BigInteger\)|\bnew\s+BigInteger\s*\()[^;\n]*(?:CurrentHash|\.Hash\b)|"
                          r"(?:CurrentHash|\.Hash\b)[^;\n]*\s%\s", src):
        yield Finding("N3-HASH-RANDOM", "medium", p, line_of(src, mm.start()),
                      "a block or transaction hash used as a number: it's known before the transaction runs, and a "
                      "calling contract can see the result and abort. For anything of value use Runtime.GetRandom() "
                      "with commit-reveal (G164, G159) (§3.2).")
    for lp, lbody in loop_bodies(src, lang):
        t = TRANSFER_CALL.search(lbody)
        if t:
            yield Finding("N3-BATCH-PAYOUT", "medium", p, line_of(src, lp + t.start()),
                          "token transfer inside a loop (a push payout to many receivers). One receiver contract whose "
                          "onNEP17Payment throws, asserts, aborts or burns the GAS FAULTs the whole batch, and try/catch "
                          "can't stop it for GAS/NEO (G189). Let each user withdraw their own share (pull); keep a batch "
                          "only when every receiver is a fixed, trusted address (then `review-ok: N3-BATCH-PAYOUT <why>`).")
    for m in ms:
        if m.name == "_deploy" or "@OnDeployment" in m.annotations:
            mm = DEPLOY_MINT.search(m.body)
            if mm:
                yield Finding("N3-DEPLOY-MINT", "info", p, line_of(src, src.find(m.body) + mm.start()),
                              "tokens minted in _deploy: NeoGo nodes (COZ, NSPCC) never list this Transfer, or any other "
                              "the contract emits in its deploy block, in getnep17transfers/getnep11transfers, so a "
                              "wallet or page reading history there misses the first supply (balances are right). Read "
                              "the deploy block from the app logs, use a C# node for history, or mint after deploy (G199).")
    for mm in re.finditer(r"Runtime\s*\.\s*Time\b|runtime\s*\.\s*GetTime\s*\(|runtime\s*\.\s*time\b|Runtime\s*\.\s*getTime\s*\(", src):
        yield Finding("N3-TIME", "info", p, line_of(src, mm.start()),
                      "block time (ms since epoch, set by the primary within limits): fine for deadlines of minutes, "
                      "not for seconds or entropy; tests must move it (G122, G128). If a deadline decides who gets money, "
                      "compare the prize with the cost of filling every block until then (G215).")
    strlens = [line_of(src, mm.start()) for mm in re.finditer(r"\.\s*(?:StrLen|strLen|str_len|TextElementCount)\s*\(", src)]
    if lang == "py":     # boa compiles len() of a str to StdLib.strLen
        for m in ms:
            for name in re.findall(r"(\w+)\s*:\s*str\b", m.params):
                strlens += [m.line + m.body[:x.start()].count("\n") for x in re.finditer(rf"\blen\(\s*{name}\s*\)", m.body)]
    for ln in sorted(set(strlens)):
        yield Finding("N3-STRLEN", "low", p, ln,
                      "strLen counts code points since Huyao (MainNet 2026-12-24) and counted text elements before it on "
                      "C# nodes, so strings with emoji or combining marks can now fail a limit they used to pass. To "
                      "protect storage or fees, cap the byte length instead (up to 4 bytes per character, so raise the number; "
                      "Python: len(to_bytes(x))), on new text only, never on stored text; for a visible-length limit, "
                      "re-check it and use the same count in the page ([...s].length) (G98).")
    if re.search(r"\boracle", src, re.I):
        for mm in re.finditer(r"https://api\.binance\.com\b", src):
            yield Finding("N3-ORACLE-HOST", "medium", p, line_of(src, mm.start()),
                          "api.binance.com answers your own computer but not the oracle nodes: TestNet's return code Error "
                          "(255), and each request still costs its fee and gasForResponse. data-api.binance.vision serves "
                          "the same JSON and works there (G212). Make one real request on the target network before launch.")
    for mm in re.finditer(r"\b(?:[Rr]ecover_?[Ss]ecp256_?[Kk]1|[Vv]erify_?[Ww]ith_?ECD[Ss][Aa]|verify_with_ecdsa)\s*\(", src):
        before = src[src.rfind("\n", 0, mm.start()) + 1: mm.start()]
        if re.search(r"(?:\b(?:extern|native)\b.*|\bdef\s+|\bfunc\s+(?:\([^)]*\)\s*)?)$", before):
            continue  # the wrapper's own declaration, not a call
        yield Finding("N3-SIG-CHECK", "info", p, line_of(src, mm.start()),
                      "signature checked in the contract. recoverSecp256K1 and verifyWithECDsa accept a high s, so anyone "
                      "can turn a valid signature into a second valid one: never store the signature (or its hash) as "
                      "used; store a signed nonce (per signer) and sign the method, recipient, amount, expiry, network magic and this "
                      "contract's hash with it. An invalid signature recovers to null, and so does a signer that isn't "
                      "stored: require both to be non-null before comparing. "
                      "recoverSecp256K1 recovers secp256k1 keys only (not N3 wallets) and returns a compressed key, not an "
                      "address (G211).")
    if re.search(r"\bTransaction\b|[Ss]criptContainer\b|\bscript_container\b", src):
        for mm in re.finditer(r"\.\s*(?:SystemFee|NetworkFee|SysFee|NetFee|systemFee|networkFee|system_fee|network_fee)\b", src):
            yield Finding("N3-TESTRUN-DETECT", "medium", p, line_of(src, mm.start()),
                          "the contract reads the transaction's fees. Both are 0 in a test run and the system fee never is in a "
                          "real transaction, so the contract can behave well in a wallet's preview and differently in the block "
                          "(G214). Find out why it needs them. There are other ways to tell; no finding is no proof.")
    for mm in re.finditer(r"\b(?:GasLeft|getGasLeft|gas_left)\b(?:\(\))?\s*[<>=!]=?|[<>=!]=?\s*[\w.]*\b(?:GasLeft|getGasLeft|gas_left)\b", src):
        yield Finding("N3-TESTRUN-DETECT", "info", p, line_of(src, mm.start()),
                      "a decision based on the gas left. Fine for stopping a loop in time, but a test run starts with the node's "
                      "limit (20 GAS on public nodes), so it also tells a test run from a real transaction (G214).")
    for mm in re.finditer(r"\b(?:TemporaryStorage|tempstorage)\s*(?:\(\s*\))?\s*\.\s*[Pp]ut\s*\(", src):
        yield Finding("N3-TEMP-STORAGE", "info", p, line_of(src, mm.start()),
                      "the record vanishes at validTill with no event or callback, and any contract can read it. Check that a "
                      "missing record means \"refuse\", and that it's no balance, escrow, owner, pause or lock; a used nonce "
                      "must live at least as long as the signature it belongs to can be used (G89).")
    for mm in TRANSFER_CALL.finditer(src):
        ln = line_of(src, mm.start())
        line_txt = src.split("\n")[ln - 1]
        before = line_txt[: mm.start() - (src.rfind("\n", 0, mm.start()) + 1)]
        if lang == "py" and mm.group(0).startswith("."):
            continue  # attribute .transfer in Python is unusual; skip
        if TRANSFER_USED.search(before):
            continue
        if re.match(r"\s*(?:public|private|static|def|func)\b", line_txt):
            continue  # a definition, not a call
        yield Finding("N3-TRANSFER-RESULT", "high", p, ln,
                      "token transfer whose boolean result isn't checked: a failed transfer returns false and the "
                      "transaction still HALTs (G30). Assert it.")
    for m in ms:
        tc = TRANSFER_CALL.search(m.body)
        if tc and not is_payment(m, lang):
            after = m.body[tc.end():]
            w = re.search(r"Storage\s*\.\s*(?:Put|Delete)\s*\(|storage\s*\.\s*(?:put|delete|Put|Delete)\s*\(|"
                          r"\.\s*(?:Put|Delete)\s*\(|\b\w+\s*\[[^\]]+\]\s*=(?!=)", after)
            if w:
                yield Finding("N3-WRITE-AFTER-TRANSFER", "medium", p, line_of(src, src.find(m.body) + tc.end() + w.start()) if m.body in src else m.line,
                              f"`{m.name}` writes storage after an outgoing transfer. A receiving contract runs its "
                              "onNEP17Payment/onNEP11Payment inside that transfer and can call back in before the write "
                              "(re-entrancy: withdraw twice). Write the new state first, then transfer.")
    em = re.compile(r"(?i:execution_?manager|85776439bbe26a3b6f91bab0fb8ef3fdc769f385|1c8a07253c148555bb22cfd514ef7f8777b0dfea|eadfb077877fef14d5cf22bb5585143c25078a1c)")
    tgt = re.search(r"(?i:execution_?manager|85776439bbe26a3b6f91bab0fb8ef3fdc769f385|1c8a07253c148555bb22cfd514ef7f8777b0dfea|eadfb077877fef14d5cf22bb5585143c25078a1c)|[Gg]etExecutingNonce|executing_nonce", src)
    caller_checked = any(CALLER_CHECK.search(ln) and em.search(ln) for ln in src.split("\n"))
    if tgt and caller_checked and not re.search(r"(?i:\bget_?metadata\b)", src):
        yield Finding("BRIDGE-MSG-ORIGIN", "medium", p, line_of(src, tgt.start()),
                      "message-bridge target checks that the ExecutionManager called it but never reads who sent the "
                      "message: any Neo X account can send a message that calls it (G113). Read getExecutingNonce() "
                      "from the ExecutionManager and the MessageBridge's getMetadata(nonce), and compare the sender with "
                      "the one Neo X contract allowed to call this method.")
    if tgt and not caller_checked:
        yield Finding("BRIDGE-MSG-CALLER", "medium", p, line_of(src, tgt.start()),
                      "message-bridge target with no check that the caller is the bridge's ExecutionManager: anyone can "
                      "call it with a made-up message (G113). Compare the calling script hash with the ExecutionManager "
                      "(0x1c8a07253c148555bb22cfd514ef7f8777b0dfea), then read the origin from getExecutingNonce() + "
                      "the MessageBridge's getMetadata(nonce).")
    if lang == "cs":
        fields = re.finditer(r"(?m)^\s*(?:(?:private|public|internal|protected)\s+)?static\s+(?!readonly\b|extern\b|event\b|class\b)"
                             r"(bool|int|uint|long|ulong|BigInteger|UInt160|UInt256|string|ByteString|byte\[\])\s+(\w+)\s*(?:=[^;]*)?;", src)
        for f in fields:
            name = f.group(2)
            if any(re.search(r"(?<![\w.])" + re.escape(name) + r"\s*(?:=(?!=)|\+=|-=|\+\+|--)", m.body) for m in ms):
                yield Finding("N3-STATIC-STATE", "medium", p, line_of(src, f.start() + len(f.group(0)) - len(f.group(0).lstrip())),
                              f"static field `{name}` is assigned in a method, but a C# contract's static fields start "
                              "again on every call: the value is gone in the next transaction (a pause flag that never "
                              "pauses, G21). Keep state in Storage.")
    if lang == "cs":
        for mm in re.finditer(r"\[ContractPermission\(\s*(?:Permission\.Any|\"\*\")\s*,\s*(?:Method\.Any|\"\*\")\s*\)\]", src):
            yield Finding("N3-PERMISSION-ANY", "medium", p, line_of(src, mm.start()),
                          "permission to call any method of any contract: list the contracts and methods it needs.")
    if lang == "java":
        for mm in re.finditer(r"@Permission\(\s*contract\s*=\s*\"\*\"\s*,\s*methods\s*=\s*\"\*\"\s*\)", src):
            yield Finding("N3-PERMISSION-ANY", "medium", p, line_of(src, mm.start()),
                          "permission to call any method of any contract: list the contracts and methods it needs.")
    if lang == "py":
        for mm in re.finditer(r"add_permission\(\s*\)", src):
            yield Finding("N3-PERMISSION-ANY", "medium", p, line_of(src, mm.start()),
                          "add_permission() with no arguments allows any method of any contract.")


def check_manifest(path, text: str):
    p = str(path)
    try:
        man = json.loads(text)
    except ValueError:
        return
    if not isinstance(man, dict) or "abi" not in man or "permissions" not in man:
        return
    for perm in man.get("permissions", []):
        if perm.get("contract") == "*" and perm.get("methods") == "*":
            yield Finding("N3-PERMISSION-ANY", "medium", p, line_of(text, text.find('"permissions"')) if '"permissions"' in text else 1,
                          "manifest permission {contract: *, methods: *}: list what the contract needs to call.")
    yield from check_nep(p, text, man)
    for meth in man.get("abi", {}).get("methods", []):
        if meth.get("name") == "verify":
            yield Finding("N3-VERIFY", "medium", p, line_of(text, text.find('"verify"')),
                          "the ABI has `verify`: someone can be a witness for this contract. Check who (source review).")


def nep_shape(abi: dict):
    """NEP-17 or NEP-11 if the ABI has that standard's transfer and balanceOf, else None."""
    ms = {(m.get("name"), len(m.get("parameters", []))) for m in abi.get("methods", [])}
    if ("transfer", 4) in ms and ("balanceOf", 1) in ms and ("ownerOf", 1) not in ms:
        return "NEP-17"
    if ("transfer", 3) in ms and ("ownerOf", 1) in ms or ("transfer", 5) in ms and ("ownerOf", 1) in ms:
        return "NEP-11"
    return None


def check_nep(p: str, text: str, man: dict):
    abi = man.get("abi", {})
    std = nep_shape(abi)
    if not std:
        return
    at = lambda s: line_of(text, text.find(s)) if s in text else 1
    declared = [str(x).upper().replace("NEP17", "NEP-17").replace("NEP11", "NEP-11") for x in man.get("supportedstandards", [])]
    if std not in declared:
        yield Finding("N3-NEP-UNDECLARED", "low", p, at('"supportedstandards"'),
                      f"the ABI is a {std} token but `supportedstandards` doesn't list \"{std}\": wallets, explorers and "
                      "the compiler's own standard check skip it. Declare it (C# [SupportedStandards], NeoGo "
                      "`supportedstandards:`, boa `supported_standards`, neow3j @SupportedStandard).")
    for m in abi.get("methods", []):
        if m.get("name") in NEP_READS[std] and not m.get("safe"):
            yield Finding("N3-NEP-SAFE", "medium", p, at('"' + m["name"] + '"'),
                          f"{std} `{m['name']}` is not marked safe: every contract that reads it needs a manifest "
                          "permission for it, and wallets treat it as state-changing. Mark it [Safe] / safe=True (G187).")
    for e in abi.get("events", []):
        if e.get("name") == "Transfer":
            types = [x.get("type") for x in e.get("parameters", [])]
            want = NEP_TRANSFER_EVENT[std]
            if std == "NEP-11" and types == want[:3] + ["ByteString"]:
                continue
            if types != want:
                yield Finding("N3-NEP-EVENT", "medium", p, at('"Transfer"'),
                              f"{std} Transfer event parameters are {types}, the standard says {want}: indexers and "
                              "wallets that check the types skip these events (G187).")


def check_yaml(path, text: str):
    """NeoGo contract config: `permissions: - methods: '*'` without a hash/group."""
    p = str(path)
    for mm in re.finditer(r"^permissions:\s*\n((?:[ \t]+.*\n?|\s*-.*\n?)+)", text, re.M):
        block = mm.group(1)
        for item in re.split(r"\n\s*-\s", "\n" + block):
            if re.search(r"methods:\s*['\"]?\*['\"]?", item) and not re.search(r"hash:|group:", item):
                yield Finding("N3-PERMISSION-ANY", "medium", p, line_of(text, mm.start()),
                              "NeoGo config allows calling any method of any contract: name the hash and methods.")


DEVPACK_FIXED = (3, 11, 6)
DEVPACK_TOOL = re.compile(r'"neo\.compiler\.csharp"\s*:\s*\{[^}]*?"version"\s*:\s*"([^"]+)"', re.I)
DEVPACK_REF = re.compile(r"<Package(?:Reference|Version)\b([^>]*?)(?:/>|>(.*?)</Package(?:Reference|Version)>)", re.I | re.S)
XML_PROP = re.compile(r"<([A-Za-z_][\w.]*)>\s*([^<>]+?)\s*</\1>")


def msbuild_property(path, text: str, name: str):
    """A property set in this file, or in the nearest Directory.Build.props / Directory.Packages.props above it."""
    texts = [text]
    for fname in ("Directory.Build.props", "Directory.Packages.props"):
        near = next((d / fname for d in path.resolve().parents if (d / fname).is_file()), None)
        if near:
            texts.append(read(near))
    for t in texts:
        for mm in XML_PROP.finditer(t):
            if mm.group(1).lower() == name.lower():
                return mm.group(2)
    return None


def devpack_state(path, text: str, version: str):
    """("old" | "ok" | "unknown", version as resolved)"""
    for _ in range(3):
        mm = re.search(r"\$\(([\w.]+)\)", version)
        if not mm:
            break
        value = msbuild_property(path, text, mm.group(1))
        if value is None:
            return "unknown", version
        version = version.replace(mm.group(0), value)
    mm = re.match(r"\s*[\[(]?\s*(\d+(?:\.\d+)*)(\.\*)?", version)
    if not mm:
        return "unknown", version
    nums = tuple(map(int, mm.group(1).split(".")))[:3]
    if mm.group(2):   # 3.11.* : which one was restored isn't in the file
        fixed = DEVPACK_FIXED[:len(nums)]
        return ("old" if nums < fixed else "unknown" if nums == fixed else "ok"), version
    return ("old" if nums + (0,) * (3 - len(nums)) < DEVPACK_FIXED else "ok"), version


def devpack_finding(path, line, state, version):
    if state == "old":
        return Finding("N3-DEVPACK-OLD", "medium", str(path), line,
                       f"devpack {version}: before 3.11.6 nccs compiles some C# to wrong results without an "
                       "error (argument order, checked lambdas, byte conversions, a [NoReentrant] lock that stays set). "
                       "Move every Neo package, nccs and the target framework (net11.0) to 3.11.6 and re-run the tests. If the "
                       "contract is already deployed, check its storage keys before an update (G213, G24).")
    return Finding("N3-DEVPACK-OLD", "info", str(path), line,
                   f"devpack version `{version}` can't be read from the files: check by hand (`dotnet list package`, `dotnet tool "
                   "run nccs --version`) that the framework and nccs are 3.11.6 or later (G213).")


def check_devpack(path, text: str):
    """The nccs tool manifest, a .csproj or Directory.Packages.props that pins a devpack with known miscompiles."""
    text = re.sub(r"<!--.*?-->", lambda c: re.sub(r"[^\n]", " ", c.group(0)), text, flags=re.S)
    pins = [(mm.start(1), mm.group(1)) for mm in DEVPACK_TOOL.finditer(text)]
    for mm in DEVPACK_REF.finditer(text):
        attrs = {k.lower(): v for k, _, v in re.findall(r"""([\w.]+)\s*=\s*(["'])(.*?)\2""", mm.group(1), re.S)}
        if (attrs.get("include") or attrs.get("update") or "").lower() != "neo.smartcontract.framework":
            continue
        nested = re.search(r"<Version(?:Override)?>\s*([^<]+?)\s*</", mm.group(2) or "", re.I)
        version = attrs.get("versionoverride") or attrs.get("version") or (nested and nested.group(1))
        if version:   # none: the version is in Directory.Packages.props, which is checked itself
            pins.append((mm.start(), version))
    for pos, version in pins:
        state, resolved = devpack_state(path, text, version)
        if state != "ok":
            yield devpack_finding(path, line_of(text, pos), state, resolved)


def check_nef(path):
    """A compiled contract names its compiler (64 bytes after the magic). The deployer writes that text: old is a warning, new no proof."""
    raw = path.read_bytes()[:68]
    mm = re.match(rb"Neo\.Compiler\.CSharp (\d+)\.(\d+)\.(\d+)", raw[4:]) if raw[:4] == b"NEF3" else None
    if mm and tuple(map(int, mm.groups())) < DEVPACK_FIXED:
        yield devpack_finding(path, 1, "old", b".".join(mm.groups()).decode() + " (compiler named in the .nef)")


def check_hashes(path, text: str):
    p = str(path)
    for mm in re.finditer(r"(?<![0-9a-fA-F])(?:0x)?([0-9a-fA-F]{40})(?![0-9a-fA-F])", text):
        h = mm.group(1).lower()
        if h in REVERSED:
            yield Finding("N3-REVERSED-HASH", "high", p, line_of(text, mm.start()),
                          f"{mm.group(0)} is the {REVERSED[h]} hash in the other byte order. In `0x…` form and in "
                          "addresses use the display order; get a contract's address only from "
                          "`scripts/n3_contract.py address` (G12, G71, G141: 0.9 GAS lost this way).")


CONTRACT_MARK = {"cs": re.compile(r"^using Neo\.SmartContract\.Framework", re.M),
                 "go": re.compile(r"^\s*(?:import\s+)?(?:\w+\s+)?\"github\.com/nspcc-dev/neo-go/pkg/interop", re.M),
                 "py": re.compile(r"^from boa3\b", re.M), "java": re.compile(r"^import io\.neow3j\.devpack", re.M)}


def check(paths):
    for f in iter_files(paths, {".cs", ".go", ".py", ".java", ".json", ".yml", ".yaml", ".csproj", ".props", ".nef"}):
        if f.suffix == ".nef":
            yield from check_nef(f)
            continue
        text = read(f)
        lang = LANG.get(f.suffix)
        if lang and CONTRACT_MARK[lang].search(text):
            yield from check_source(f, text, lang)
        elif f.name.endswith(".manifest.json"):
            yield from check_manifest(f, text)
        elif f.suffix in (".yml", ".yaml") and "permissions:" in text:
            yield from check_yaml(f, text)
        elif f.suffix in (".csproj", ".props") or f.name == "dotnet-tools.json":
            yield from check_devpack(f, text)
        yield from check_hashes(f, text)


if __name__ == "__main__":
    main_for(check, "Security pattern checks for N3 contracts (knowledge/security-review.md)")
