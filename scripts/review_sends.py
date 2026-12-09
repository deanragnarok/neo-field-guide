#!/usr/bin/env python3
"""Checks commands and docs that pay an N3 contract (knowledge/security-review.md §4.1).

On 2026-12-07 0.9 GAS was lost: a NeoFS deposit went to the address from `neo-go util convert`'s wrong
line (the byte-reversed hash, an empty account). The transfer HALTed and no one noticed until the
contract's own `Deposit` event was looked for. The rule since then (SKILL.md, *Paying a contract*): get a
contract's address only from `scripts/n3_contract.py address`, and check its event with `check-event`.

  python3 scripts/review_sends.py <folder or file>...   [--json] [--all]

Rules:
  SEND-WRONG-SOURCE      high    the --to address comes from `util convert` / `calc-hash` / by hand (G71, G141)
  SEND-NO-ADDRESS-CHECK  high    a contract is paid with an address not taken from `n3_contract.py address`
  SEND-NO-EVENT-CHECK    medium  a contract is paid and the file never checks its event (`n3_contract.py check-event`)
  N3-REVERSED-HASH       high    (from review_n3) a well-known contract hash in the other byte order
  FORGE-ARGS-NOT-LAST    high    a forge-create command with a flag after --constructor-args: it becomes a constructor argument (G184)
"""
from __future__ import annotations

import re

from review_lib import Finding, iter_files, line_of, main_for, read
from review_n3 import check_hashes

EXTS = {".sh", ".md", ".py", ".mjs", ".js", ".ts", ".bash", ".zsh"}
CONTRACTISH = re.compile(r"contract|hash|caddr|neofs|auction|bridge|pool|escrow|vault|dao|nns", re.I)


def commands(text: str):
    """(start index, full command text) for each `nep17 transfer`, joining `\\`-continued lines."""
    for m in re.finditer(r"nep17\s+transfer\b", text):
        a = text.rfind("\n", 0, m.start()) + 1
        b = text.find("\n", m.end()); b = len(text) if b < 0 else b
        cmd = text[a:b]
        while cmd.rstrip().endswith("\\") and b < len(text):
            c = text.find("\n", b + 1); c = len(text) if c < 0 else c
            cmd += text[b:c]; b = c
        yield m.start(), cmd


def assignment(text: str, var: str, before: int):
    """The last `VAR=…` (shell) before the command, or None."""
    found = None
    for m in re.finditer(r"(?m)(?:^|[\s;(`])(?:export\s+|local\s+)?" + re.escape(var) + r"=(.*)$", text[:before]):
        found = m.group(1)
    return found


def check_file(path, text: str):
    p = str(path)
    for start, cmd in commands(text):
        m = re.search(r"--to[ =]\s*(\"[^\"]*\"|'[^']*'|\S+)", cmd)
        if not m:
            continue
        val = m.group(1).strip("\"'")
        ln = line_of(text, start)
        var = re.fullmatch(r"\$\{?(\w+)\}?", val)
        src = assignment(text, var.group(1), start) if var else None
        if src:
            src = src.split("`")[0]          # in Markdown the value ends at the code span
        if src and "n3_contract.py" not in src and re.search(r"util\s+convert|calc-hash", src):
            yield Finding("SEND-WRONG-SOURCE", "high", p, ln,
                          f"--to {val} comes from `{src.strip()[:60]}`: util convert's BE lines are the stored byte order "
                          "and calc-hash prints no 0x (G71, G141). Use `scripts/n3_contract.py address <rpc> <contract>`.")
            continue
        from_tool = bool(src and "n3_contract.py" in src and " address" in src)
        if src and not from_tool:
            # VAR="$(cat "$F")" / "$(<"$F")" where the file was written by `n3_contract.py address … > "$F"`
            fm = re.search(r"(?:\bcat\s+|\$\(\s*<\s*|<\s*)[\"']?([^\"'\s)]+)", src)
            if fm and re.search(r"n3_contract\.py[^\n]*\saddress\b[^\n]*>\s*[\"']?" + re.escape(fm.group(1)), text[:start]):
                from_tool = True
        contract = from_tool or bool(re.fullmatch(r"(?:0x)?[0-9a-fA-F]{40}", val)) or bool(
            re.fullmatch(r"<[^>]*(?:hash|contract)[^>]*>", val, re.I)) or bool(var and CONTRACTISH.search(var.group(1)))
        if not contract:
            continue
        if not from_tool:
            yield Finding("SEND-NO-ADDRESS-CHECK", "high", p, ln,
                          f"pays a contract with --to {val}: take the address only from `python3 scripts/n3_contract.py "
                          "address <rpc> <contract>` (asks the chain, refuses a byte-reversed hash). A transfer to the "
                          "wrong address HALTs and the tokens are gone (0.9 GAS, 2026-12-07).")
        if "check-event" not in text:
            yield Finding("SEND-NO-EVENT-CHECK", "medium", p, ln,
                          "pays a contract but never checks its own event: HALT and a Transfer only prove the tokens "
                          "moved. Run `n3_contract.py check-event <rpc> <txid> <contract> <Event>` after sending.")


def forge_creates(text: str):
    """(start index, command text) for each `forge create`, joining `\\`-continued lines; in Markdown the command
    ends at its code span."""
    for m in re.finditer(r"forge\s+create\b", text):
        b = text.find("\n", m.end()); b = len(text) if b < 0 else b
        cmd = text[m.start():b]
        while cmd.rstrip().endswith("\\") and b < len(text):
            c = text.find("\n", b + 1); c = len(text) if c < 0 else c
            cmd += text[b:c]; b = c
        yield m.start(), re.split(r"`|\s[|&;>]|\)", cmd)[0]


def check_forge(path, text: str):
    for start, cmd in forge_creates(text):
        m = re.search(r"\s--constructor-args(?=\s)(.*)$", cmd, re.S)
        if m and re.search(r"(?:^|\s)--?[a-zA-Z][\w-]*", m.group(1)):
            yield Finding("FORGE-ARGS-NOT-LAST", "high", str(path), line_of(text, start),
                          "`--constructor-args` takes every word after it, flags included: a flag after it becomes a "
                          "constructor argument, and with a matching count forge deploys the wrong values without an "
                          "error (G184). Put `--constructor-args` last, or use `--constructor-args-path <file>`.")


def check(paths):
    for f in iter_files(paths, EXTS):
        text = read(f)
        yield from check_file(f, text)
        yield from check_hashes(f, text)
        yield from check_forge(f, text)


if __name__ == "__main__":
    main_for(check, "Checks commands and docs that pay an N3 contract (knowledge/security-review.md §4.1)")
