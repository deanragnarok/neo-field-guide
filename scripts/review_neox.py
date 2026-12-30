#!/usr/bin/env python3
"""Security pattern checks for Solidity contracts on Neo X (knowledge/security-review.md §7).

  python3 scripts/review_neox.py <Foundry/Hardhat project or .sol file>...   [--json] [--all]

Only `.sol` files outside lib/ and node_modules/ are read, plus foundry.toml / hardhat config for the EVM
version. Rules (SWC ids where there is one):
  SOL-TX-ORIGIN          high    authorisation with tx.origin (SWC-115)
  SOL-UNCHECKED-CALL     high    low-level call whose success flag is ignored (SWC-104)
  SOL-REENTRANCY         medium  state written after an external call with value, in the same function (SWC-107)
  SOL-TRANSFER-SEND      medium  .transfer()/.send() forward 2300 gas: payouts to contract wallets fail (§7.3)
  SOL-WEAK-RANDOM        high    randomness from block values (SWC-120); on Neo X the primary proposes the block
  SOL-SELFDESTRUCT       medium  selfdestruct (only clears code in the creating tx since Cancun, EIP-6780)
  SOL-DELEGATECALL       medium  delegatecall: the target runs with this contract's storage and balance (SWC-112)
  SOL-ECRECOVER          medium  raw ecrecover: check chain ID, nonce, contract address and high-s (SWC-117/121)
  SOL-OLD-PRAGMA         high    pragma allows < 0.8.0 (no overflow checks)
  SOL-EVM-VERSION        high    evm_version newer than Neo X runs (Osaka is the newest, G6)
  SOL-TIMESTAMP          info    block.timestamp: dBFT primary sets it; fine for minutes, not seconds (SWC-116)
  SOL-BLOCK-PERIOD       low     a period counted in block.number: Neo X block time varies (≈ 8.9 s MainNet, ≈ 4.9 s
                                 T4, 5 s configured; G37), so N blocks is not a fixed duration
  SOL-ZERO-ELAPSED       low     division by a block.timestamp difference: two Neo X blocks can share a timestamp
                                 (G37), so the difference can be 0 and the call reverts
  SOL-OWNER-POWERS       info    owner-only functions: list them for users (what can the owner change or take?)
  BRIDGE-MSG-CALLER      medium  a message-bridge target (mentions the ExecutionManager, executingNonce or
                                 getEvmMessage) with no line comparing msg.sender to the ExecutionManager (G113)
  BRIDGE-MSG-ORIGIN      medium  a message-bridge target that checks msg.sender is the ExecutionManager but never reads
                                 the message's sender (getEvmMessage metadata) (G113)
  ORACLE-GW-UNCHECKED    medium  reads a Neo Oracle Gateway answer (getOracleResult) without checking both `exists` and
                                 responseCode == 0: a missing answer reads as "" and code 0, a failed one as "" (G197, G198)
  ORACLE-GW-NO-DEADLINE  low     reads a Gateway answer in a file with no `block.timestamp` comparison: a request answered
                                 days late (stalled relay) is still used, and a retry plus the late original both count (G197)
  ORACLE-GW-FIXED-FEE    low     calls the Gateway's initiateOracleCall in a file that never reads MessageBridge.sendingFee():
                                 a maxMessageFee above the live fee reverts ExactFeeRequired, so fixed amounts break (G206)
  ORACLE-GW-HOUSE-PAYS   medium  a public/external function reaches initiateOracleCall (also through a helper in the same
                                 file), msg.value neither checked nor passed on, no owner/admin check: anyone can make the contract pay
                                 ≈ 1.07 GAS per request, lost if a relay stall outlasts the message (G197)
  ORACLE-GW-CALLER-QUERY medium  such a function takes string/bytes parameters with no owner/admin check: a caller who
                                 picks the URL or filter writes the answer (G197)
"""
from __future__ import annotations

import re

from review_lib import Finding, iter_files, line_of, main_for, match_brace, read, strip_comments

NEOX_FORKS = ["homestead", "byzantium", "constantinople", "petersburg", "istanbul", "berlin", "london", "paris",
              "shanghai", "cancun", "prague", "osaka"]


def zero_elapsed(p, src: str):
    """Division by `block.timestamp - x`, directly or through a variable assigned from it, with no zero check."""
    deltas = {m.group(1) for m in re.finditer(r"\b(\w+)\s*=\s*\(?\s*block\.timestamp\s*-", src)}
    pats = [r"/\s*\(\s*block\.timestamp\s*-"]
    for v in deltas:
        if re.search(rf"\b{v}\s*(?:==|!=|>)\s*0\b|\b0\s*(?:==|!=|<)\s*{v}\b|\b{v}\s*>=\s*1\b", src):
            continue
        pats.append(rf"/\s*{v}\b")
    for m in re.finditer("|".join(pats), src):
        yield Finding("SOL-ZERO-ELAPSED", "low", p, line_of(src, m.start()),
                      "division by a block.timestamp difference: on Neo X two blocks in a row can have the same "
                      "timestamp (G37), so it can be 0 and the call reverts. Handle elapsed == 0 first.")
        return


def functions(src: str):
    for m in re.finditer(r"\b(function\s+(\w+)|constructor|receive|fallback)\s*\([^)]*\)[^{;]*\{", src):
        end = match_brace(src, m.end() - 1)
        yield (m.group(2) or m.group(1)), m.group(0), src[m.end():end - 1], m.start()


def check_sol(path, text: str):
    p = str(path)
    src = strip_comments(text, "sol")
    for m in re.finditer(r"pragma\s+solidity\s+([^;]+);", src):
        spec = m.group(1)
        vers = re.findall(r"0\.(\d+)\.(\d+)", spec)
        if vers and int(vers[0][0]) < 8 and not re.search(r">=\s*0\.8", spec):
            yield Finding("SOL-OLD-PRAGMA", "high", p, line_of(src, m.start()),
                          f"pragma solidity {spec}: before 0.8 arithmetic wraps silently. Use ^0.8.31 (targets osaka, G6).")
    for m in re.finditer(r"tx\.origin", src):
        yield Finding("SOL-TX-ORIGIN", "high", p, line_of(src, m.start()),
                      "tx.origin: any contract the user calls can act as them. Use msg.sender.")
    for m in re.finditer(r"\bselfdestruct\s*\(", src):
        yield Finding("SOL-SELFDESTRUCT", "medium", p, line_of(src, m.start()),
                      "selfdestruct only removes code in the creating transaction since Cancun (EIP-6780): don't rely on it.")
    for m in re.finditer(r"\.delegatecall\s*\(", src):
        yield Finding("SOL-DELEGATECALL", "medium", p, line_of(src, m.start()),
                      "delegatecall runs the target with this contract's storage and balance: only to fixed, trusted code.")
    for m in re.finditer(r"\becrecover\s*\(", src):
        yield Finding("SOL-ECRECOVER", "medium", p, line_of(src, m.start()),
                      "raw ecrecover: sign over chain ID (47763 / 12227332), this contract's address and a nonce (EIP-712), "
                      "and reject high-s signatures (OpenZeppelin ECDSA does).")
    for m in re.finditer(r"keccak256\s*\([^;]*\bblock\.(?:timestamp|number|prevrandao|difficulty|coinbase)|blockhash\s*\(|block\.prevrandao|block\.difficulty", src):
        yield Finding("SOL-WEAK-RANDOM", "high", p, line_of(src, m.start()),
                      "randomness from block values: the block's proposer knows or chooses them. Use commit-reveal or a VRF.")
    for m in re.finditer(r"\b(?:payable\s*\([^)]*\)|\w+)\s*\.\s*(transfer|send)\s*\(\s*[^,()]*\)", src):
        before = src[max(0, m.start() - 40):m.start()]
        if re.search(r"\b(?:token|erc20|IERC20|SafeERC20)\b", before + m.group(0), re.I):
            continue
        if m.group(1) == "transfer" and re.search(r"\.transfer\s*\(\s*\w+\s*,", m.group(0)):
            continue
        yield Finding("SOL-TRANSFER-SEND", "medium", p, line_of(src, m.start()),
                      f".{m.group(1)}() forwards only 2300 gas: a payout to a smart-contract wallet fails. Use call{{value:}} "
                      "and check the result, after updating state.")
    owner_fns = []
    for name, header, body, start in functions(src):
        if re.search(r"\bonlyOwner\b|\bonlyRole\b", header) or re.search(r"msg\.sender\s*!=\s*owner|require\s*\(\s*msg\.sender\s*==\s*owner", body):
            owner_fns.append(name)
        calls = list(re.finditer(r"\.call\s*\{[^}]*value\s*:|\.call\s*\(|\.call\{", body))
        for c in calls:
            stmt_start = max(body.rfind(";", 0, c.start()), body.rfind("{", 0, c.start()), body.rfind("}", 0, c.start())) + 1
            stmt = body[stmt_start:body.find(";", c.end()) + 1]
            if not re.search(r"\(\s*bool\s+\w+|\bbool\s+\w+\s*,|\w+\s*=\s*[^=]|require\s*\(|if\s*\(\s*!?|return\b|assert", stmt):
                yield Finding("SOL-UNCHECKED-CALL", "high", p, line_of(src, src.find(body) + c.start()),
                              f"`{name}`: low-level call whose success flag is ignored: a failed payment goes unnoticed.")
            after = body[body.find(";", c.end()) + 1:]
            for a in re.finditer(r"(?m)^\s*(?!emit\b|if\b|require\b|revert\b|return\b|bool\b|uint\w*\s|int\w*\s|address\s|bytes\w*\s|string\s|\()"
                                 r"(\w+(?:\[[^\]]*\])*)\s*(?:[+\-*/]?=)(?!=)", after):
                yield Finding("SOL-REENTRANCY", "medium", p, line_of(src, src.find(body) + body.find(";", c.end()) + 1 + a.start()),
                              f"`{name}` writes `{a.group(1)}` after an external call: a re-entering callee sees the old value. "
                              "Update state first (checks-effects-interactions) or use ReentrancyGuard.")
                break
    for m in re.finditer(r"block\.number\s*(?:[-+]\s*\w|[<>]=?)|(?:[<>]=?|[-+])\s*block\.number\b", src):
        line_start = src.rfind("\n", 0, m.start()) + 1
        line = src[line_start:src.find("\n", m.end()) if src.find("\n", m.end()) != -1 else len(src)]
        if re.search(r"blockhash\s*\(|keccak256", line):
            continue
        yield Finding("SOL-BLOCK-PERIOD", "low", p, line_of(src, m.start()),
                      "a period counted in block.number: Neo X blocks average ≈ 8.9 s on MainNet and ≈ 4.9 s on T4 "
                      "(5 s configured, G37), so N blocks isn't a fixed time. Use block.timestamp for deadlines and periods.")
        break
    yield from zero_elapsed(p, src)
    for m in re.finditer(r"block\.timestamp", src):
        yield Finding("SOL-TIMESTAMP", "info", p, line_of(src, m.start()),
                      "block.timestamp: set by the dBFT primary (Neo X blocks ≈ 9 s on MainNet, G37); fine for minutes. "
                      "If a deadline decides who gets money, compare the prize with the cost of filling every block until then (G215).")
        break
    if owner_fns or re.search(r"\bOwnable\b", src):
        names = ", ".join(owner_fns) or "(inherited from Ownable: transferOwnership, renounceOwnership)"
        yield Finding("SOL-OWNER-POWERS", "info", p, 1,
                      f"owner-only: {names}. Write down what each lets the owner change or take, show it to users, and "
                      "use a multisig owner for MainNet. renounceOwnership locks owner-only withdrawals forever.")


EXEC_MANAGER = re.compile(r"(?i:execution_?manager|85776439bbe26a3b6f91bab0fb8ef3fdc769f385|1c8a07253c148555bb22cfd514ef7f8777b0dfea|eadfb077877fef14d5cf22bb5585143c25078a1c)")
MSG_TARGET = re.compile(r"(?i:execution_?manager|85776439bbe26a3b6f91bab0fb8ef3fdc769f385|1c8a07253c148555bb22cfd514ef7f8777b0dfea|eadfb077877fef14d5cf22bb5585143c25078a1c)|executingNonce|getEvmMessage")


def check_bridge_target(path, src: str):
    """G113: the bridge's ExecutionManager calls a message target; anyone else calling it is forging a message."""
    m = MSG_TARGET.search(src)
    if not m:
        return
    for line in src.split("\n"):
        if "msg.sender" in line and EXEC_MANAGER.search(line) or re.search(r"\bonly(?i:execution_?manager)\b", line):
            if not re.search(r"\bgetEvmMessage\b", src):
                yield Finding("BRIDGE-MSG-ORIGIN", "medium", str(path), line_of(src, m.start()),
                              "message-bridge target checks that the ExecutionManager called it but never reads who sent "
                              "the message: any N3 account or contract can send a message that calls it (G113). Read "
                              "executingNonce() and getEvmMessage(nonce), decode the metadata and compare the sender.")
            return
    yield Finding("BRIDGE-MSG-CALLER", "medium", str(path), line_of(src, m.start()),
                  "message-bridge target with no check that msg.sender is the bridge's ExecutionManager: anyone can call "
                  "it with a made-up message (G113). require(msg.sender == executionManager), then read the origin from "
                  "executingNonce() + getEvmMessage(nonce); a wallet-sent N3 message's sender is the entry script, not "
                  "the user.")


GW_READ = re.compile(r"\bgetOracleResult\s*\(")
GW_SEND = re.compile(r"\.\s*initiateOracleCall\s*[({]")


def check_oracle_gateway_fee(path, src: str):
    """G206: the Gateway forwards maxMessageFee as the message fee, which a contract must pay exactly."""
    m = GW_SEND.search(src)
    if not m or re.search(r"\.\s*sendingFee\s*\(", src):
        return
    yield Finding("ORACLE-GW-FIXED-FEE", "low", str(path), line_of(src, m.start()),
                  "calls initiateOracleCall without reading MessageBridge.sendingFee(): the Gateway passes "
                  "maxMessageFee on as the message fee, and the Neo X MessageBridge reverts ExactFeeRequired when a "
                  "contract pays more than the live fee (0.035 GAS on T4 and MainNet, 2026-12-18), so a fixed 0.1 GAS "
                  "breaks every request. Read sendingFee() and nativeBridge().config.fee in the same transaction and "
                  "pass them exactly; msg.value = exec + return + both fees (G206).")


FUNC_HEAD = re.compile(r"\bfunction\s+(\w+)\s*\(([^)]*)\)([^{;]*)\{")
ADMIN = r"(?:\w*(?:owner|admin|keeper|operator|governor|governance|guardian))"
# An admin check only: `msg.sender == player[r]` or `== ownerOf(id)` lets any user in.
GUARD = re.compile(rf"\bonly\w*(?:owner|admin|role|keeper|operator|governor|governance|guardian)\b"
                   rf"|msg\.sender\s*[!=]=\s*{ADMIN}\b(?!\s*\[)|\b{ADMIN}\b(?:\(\))?\s*[!=]=\s*msg\.sender"
                   r"|_checkOwner\s*\(|hasRole\s*\(|_checkRole\s*\(", re.I)


def gateway_entry_points(src: str):
    """(call position, parameters, text, helper names) per public function that reaches initiateOracleCall."""
    funcs = []
    for h in FUNC_HEAD.finditer(src):
        end = match_brace(src, h.end() - 1)
        funcs.append((h.group(1), h.group(2), h.group(3), h.end(), end, src[h.end():end]))
    for call in GW_SEND.finditer(src):
        todo = [(f, "", ()) for f in funcs if f[3] <= call.start() < f[4]]
        seen = set()
        while todo:
            f, inner, helpers = todo.pop()
            if f[3] in seen:
                continue
            seen.add(f[3])
            text = f[2] + f[5] + inner
            if re.search(r"\b(?:external|public)\b", f[2]):
                yield call.start(), f[1], text, helpers
            todo += [(g, text, helpers + (f[0],)) for g in funcs if re.search(rf"(?<![\w.]){f[0]}\s*\(", g[5])]


def caller_pays(text: str, helpers=()) -> bool:
    """msg.value is compared with an amount (not 0), or is what the Gateway call / its helper is given.
    `bets[x] += msg.value` alone doesn't count: the stake is booked and the contract still pays the request."""
    num0 = r"0\b(?!\s*[.x])"
    names = ["msg\\.value"] + [re.escape(a) for a in re.findall(r"\b(\w+)\s*=\s*msg\.value\s*;", text)]
    v = rf"\b(?:{'|'.join(names)})\b"
    if re.search(rf"{v}\s*(?:[!=]=|[<>]=?)(?!\s*{num0})", text):
        return True
    if any(not re.fullmatch(r"0", m) for m in re.findall(rf"([\w.)\]]+)\s*(?:[!=]=|[<>]=?)\s*{v}", text)):
        return True
    if re.search(rf"initiateOracleCall\s*\{{\s*value\s*:\s*{v}", text):
        return True
    return any(re.search(rf"(?<![\w.]){re.escape(h)}\s*\([^;]*{v}", text) for h in helpers)


def check_oracle_gateway_payer(path, src: str):
    """G197: requests anyone can trigger: who pays, and who picks the URL."""
    pays, query = set(), set()
    for pos, params, text, helpers in gateway_entry_points(src):
        if GUARD.search(text):
            continue
        if not caller_pays(text, helpers):
            pays.add(pos)
        if re.search(r"\b(?:string|bytes)\s+(?:calldata|memory)\b", params):
            query.add(pos)
    for pos in sorted(pays):
        yield Finding("ORACLE-GW-HOUSE-PAYS", "medium", str(path), line_of(src, pos),
                      "anyone can trigger this Gateway request and the contract pays for it from its own balance "
                      "(≈ 1.07 GAS each on MainNet). During a Neo X → N3 relay stall every request whose message expires "
                      "is lost, so repeated calls drain the contract. Make the caller pay the exact sum (msg.value == "
                      "the required total, G198), allow one open request per round, and add a pause that your "
                      "relay check can only switch on and the owner lifts (G197).")
    for pos in sorted(query):
        yield Finding("ORACLE-GW-CALLER-QUERY", "medium", str(path), line_of(src, pos),
                      "a function anyone can call takes string/bytes parameters and sends a Gateway request: if they "
                      "reach the URL or filter, the caller can name their own server and write the answer. Build the "
                      "URL, filter and gas values in the contract from its own round data (G197).")


def check_oracle_gateway(path, src: str):
    """G197/G198: Gateway answers are polled; a read must check that the answer exists and that the oracle succeeded."""
    m = GW_READ.search(src)
    if not m or re.search(r"\bfunction\s+getOracleResult\b", src) and not re.search(r"\.\s*getOracleResult\s*\(", src):
        return   # the Gateway's own source or an interface only
    code_ok = re.search(r"(?i:\w*code\w*)\s*[!=]=\s*0\b|\b0\s*[!=]=\s*(?i:\w*code\w*)", src)
    exists_ok = re.search(r"\b(?:exists|found|has\w*)\b", src) and re.search(r"require\s*\(|if\s*\(|revert\b", src)
    if not re.search(r"block\.timestamp\s*[<>]=?|[<>]=?\s*block\.timestamp", src):
        call = re.search(r"\.\s*getOracleResult\s*\(", src) or m
        yield Finding("ORACLE-GW-NO-DEADLINE", "low", str(path), line_of(src, call.start()),
                      "reads a Neo Oracle Gateway answer with no deadline check: after a relay stall the answer arrives "
                      "days late (the N3 oracle fetches the URL when the request executes, not when you sent it), and a "
                      "retry plus the late original are both answered. Store a deadline per request id; when read after "
                      "it, delete the entry and ignore the answer; settle each round once (G197).")
    if code_ok and exists_ok:
        return
    missing = " and ".join(x for x, ok in (("`exists`", exists_ok), ("responseCode == 0", code_ok)) if not ok)
    yield Finding("ORACLE-GW-UNCHECKED", "medium", str(path), line_of(src, m.start()),
                  f"reads a Neo Oracle Gateway answer without checking {missing}: before the answer arrives "
                  "getOracleResult returns (\"\", 0, false), and a failed request returns code != 0 (32 = answer too "
                  "large) with an empty result. Check both, and only for request ids your contract stored (G197, G198).")


def check_config(path, text: str):
    for m in re.finditer(r"evm_?[vV]ersion\s*[=:]\s*[\"']?(\w+)", text):
        v = m.group(1).lower()
        if v not in NEOX_FORKS:
            yield Finding("SOL-EVM-VERSION", "high", str(path), line_of(text, m.start()),
                          f"evm_version {v}: Neo X runs up to osaka (G6). Opcodes from later forks revert on chain.")


def check(paths):
    for f in iter_files(paths, {".sol", "foundry.toml", "hardhat.config.js", "hardhat.config.ts"}):
        text = read(f)
        if f.suffix == ".sol":
            if f.name.endswith(".t.sol") or f.name.endswith(".s.sol") or "/test/" in str(f) or "/script/" in str(f):
                continue   # tests and deploy scripts don't ship on chain
            yield from check_sol(f, text)
            yield from check_bridge_target(f, strip_comments(text, "sol"))
            yield from check_oracle_gateway(f, strip_comments(text, "sol"))
            yield from check_oracle_gateway_fee(f, strip_comments(text, "sol"))
            yield from check_oracle_gateway_payer(f, strip_comments(text, "sol"))
        else:
            yield from check_config(f, text)


if __name__ == "__main__":
    main_for(check, "Security pattern checks for Solidity on Neo X (knowledge/security-review.md §7)")
