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
  SEND-NOT-ATOMIC        medium  a script pays a contract with `nep17 transfer`, then calls it with `contract invokefunction`
                                 within 20 lines (in Markdown: the same code block): two txs, not atomic (G183)
  RESEND-ON-UNKNOWN      medium  a script sends again when `n3_contract.py check-event` fails or exits 3 (`|| <send>`,
                                 `until check-event …; do <send>`, `if ! check-event …; then <send>`, the else branch,
                                 or a test of exit code 3 / non-zero followed by a send): 3 means "unknown", and a
                                 re-run builds a new tx that pays twice (G181)
  CHECK-EVENT-NO-BACKUPS low     `check-event … --no-backups` outside tests: one node down gives "unknown" (G181)
  CHECK-EVENT-TRUST-NODE medium  `check-event … --trust-node` outside tests: the node's state isn't checked against the state validators' (G207, G209)
  SEND-FORCE-UNTESTED    medium  `neo-go contract invokefunction … --force` to a non-local RPC and nothing in the file
                                 test-runs a call: --force sends a tx whose test run FAULTs, fees paid (G112, G146)
  MAMBA-INVOKE-UNTESTED  medium  neo-mamba `facade.invoke(…)` with no `test_invoke` before it and no `.state` check
                                 after it: it sends FAULTing txs (G83: a re-deploy cost 10.05 GAS)
  NEOXP-RUN-UNCHECKED    low     `neoxp contract run` that sends (no `--results`/`-r`) in a file that never checks a
                                 vmstate (`show transaction`, `vmstate`): it exits 0 on FAULT (G172)
  NEOXP-HEX-ARG          medium  a plain `0x` + 40 hex argument to `neoxp contract run` or in a `*.neo-invoke.json`
                                 `args` list: passed as bytes in written order, the byte-reversed account, so a
                                 transfer to it is lost; use `#0x…`/`#Name`/`@wallet` (G190). Also (low) a short
                                 `0x` argument of ≤ 8 bytes to `contract run` (arrives as an integer, reversed) and a
                                 typed `ByteArray` `0x…` value with an odd byte count (read as base64), Neo-Express 3.11.3;
                                 and `neoxp contract deploy --data 0x<40 hex>`: `_deploy` gets the reversed hash (G190)
  WORKNET-HUYAO          low     a `neo-worknet` command or a `Neo.WorkNet` install: NuGet has only 3.10.1 (pre-Huyao
                                 rules and gas, wrong for TestNet now and MainNet from block 15,990,000), and no
                                 version can mint a block on a branch past Huyao, so nothing can be sent on it (G191)
  APPLOG-TRIGGER         low     `getapplicationlog` called with the trigger filter "All" or "System": C# nodes
                                 (neo-cli 3.10.2 and 3.11.3) return an empty `executions` list, NeoGo refuses
                                 "System"; a waiter that reads "no executions" as "not executed" sends again (G200)
  MULTITRANSFER-ARGS     low     `neo-go wallet nep17 multitransfer` given several recipients in one argument (a
                                 quoted variable set to a space- or newline-joined list, or any unquoted variable in
                                 a zsh script) or a flag after the recipients: neo-go refuses it with "invalid amount:
                                 invalid decimal format" / "send format must be…", which reads like an amount bug (G201)
"""
from __future__ import annotations

import json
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
        yield m.start(), cmd, b


def assignment(text: str, var: str, before: int):
    """The last `VAR=…` (shell) before the command, or None."""
    found = None
    for m in re.finditer(r"(?m)(?:^|[\s;(`])(?:export\s+|local\s+)?" + re.escape(var) + r"=(.*)$", text[:before]):
        found = m.group(1)
    return found


def check_file(path, text: str):
    p = str(path)
    for start, cmd, end in commands(text):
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
        call = then_call(path, text, end)
        if call is not None:
            yield Finding("SEND-NOT-ATOMIC", "medium", p, ln,
                          f"pays the contract, then calls it in a second transaction (line {line_of(text, call)}): two "
                          "transactions aren't atomic. If the call FAULTs or is never sent, the payment has already "
                          "moved (G183). Put both calls in one tx: `scripts/n3_multicall.py` + `neo-go wallet sign --in "
                          "ctx.json` (recipes/n3-neogo-multicall.md).")


INVOKE_SEND = re.compile(r"(?<![\w-])contract\s+invokefunction\b")


def then_call(path, text: str, end: int):
    """Index of a `contract invokefunction` within 20 lines after a transfer (Markdown: in the same code block)."""
    rest = text[end:]
    if str(path).endswith(".md"):
        fence = rest.find("```")
        if fence < 0:
            return None      # the transfer isn't in a code block
        rest = rest[:fence]
    rest = "\n".join(rest.split("\n")[:21])
    m = INVOKE_SEND.search(rest)
    return end + m.start() if m else None


SEND_AGAIN = r"nep17[\"',\s]+transfer\b|(?<![\w-])contract[\"',\s]+invokefunction\b|n3_multicall\.py|\bsendrawtransaction\b"


def check_unknown(path, text: str):
    """G181: after a payment, check-event exit 3 (or any failure to confirm) means "unknown", never "send again"."""
    p = str(path)
    if "check-event" not in text or re.search(r"(^|/)(tests?|__tests__|spec)/", p):
        return
    lines = text.split("\n")
    for m in re.finditer(r"check-event[^\n]*", text):
        ln = line_of(text, m.start())
        if re.search(r"--no-backups\b", m.group(0)):
            yield Finding("CHECK-EVENT-NO-BACKUPS", "low", p, ln,
                          "check-event --no-backups asks only the nodes given: when one is down the answer is "
                          "\"unknown\" (exit 3) although the tx may be fine. Leave the public backups on, or pass "
                          "several comma-separated RPCs (G181).")
        if re.search(r"--trust-node\b", m.group(0)):
            yield Finding("CHECK-EVENT-TRUST-NODE", "medium", p, ln,
                          "check-event --trust-node takes the node's result without checking that the state validators "
                          "confirmed its state: a node upgraded late, or on a build that computes differently, reports "
                          "deposits that never happened. Only for your own node on a chain without state validators "
                          "(G207, G209).")
    found = set()

    def flag(at_line, how):
        if at_line not in found:
            found.add(at_line)
            yield Finding("RESEND-ON-UNKNOWN", "medium", p, at_line,
                           f"sends again when check-event doesn't confirm the payment ({how}). Exit 3 means the outcome "
                           "is unknown (a node was down), not that it failed; re-running the send builds a new "
                           "transaction and pays twice (G181). Stop and report the txid; to retry, re-send the same "
                           "signed tx (`neo-go wallet sign --in ctx.json` again), and pay anew only after its "
                           "ValidUntilBlock has passed with the tx on no node.")

    for i, line in enumerate(lines):
        ln = i + 1
        if "check-event" in line:
            # same command line: `check-event … || <send>`
            tail = line.split("check-event", 1)[1]
            if re.search(r"\|\|[^\n]*(?:" + SEND_AGAIN + ")", tail):
                yield from flag(ln, "`|| <send>`")
            loop = re.match(r"\s*(until|while\s+!)\b", line)
            neg = re.match(r"\s*(?:if|elif)\s+!\s", line)
            pos = re.match(r"\s*(?:if|elif)\s+(?!!)", line)
            if loop:
                body = []
                for j in range(i + 1, min(i + 30, len(lines))):
                    if re.match(r"\s*done\b", lines[j]): break
                    body.append(lines[j])
                if re.search(SEND_AGAIN, "\n".join(body)):
                    yield from flag(ln, f"a `{loop.group(1)}` loop around check-event that sends")
            elif neg or pos:
                body, depth, in_else = [], 0, False
                for j in range(i + 1, min(i + 40, len(lines))):
                    s = lines[j]
                    if re.match(r"\s*if\b", s): depth += 1
                    if re.match(r"\s*fi\b", s):
                        if depth == 0: break
                        depth -= 1
                    if depth == 0 and re.match(r"\s*(?:else|elif)\b", s):
                        in_else = True; continue
                    if (neg and not in_else) or (pos and in_else):
                        body.append(s)
                if re.search(SEND_AGAIN, "\n".join(body)):
                    yield from flag(ln, "the branch where check-event failed sends")
        # an exit-code test (3, or non-zero) right after check-event, followed by a send
        if re.search(r"(?:\$\?|\brc\b|\bstatus\b|returncode|exit_?code|\bcode\b)[\"'}\s]*(?:-eq|==|=)\s*[\"']?3\b"
                     r"|(?:\$\?|\brc\b|\bstatus\b|returncode|exit_?code)[\"'}\s]*(?:-ne|!=)\s*[\"']?0\b", line):
            before = "\n".join(lines[max(0, i - 4):i + 1])
            if "check-event" in before or re.search(r"-eq\s*[\"']?3|==\s*3", line):
                after = "\n".join(lines[i:i + 10])
                if re.search(SEND_AGAIN, after):
                    yield from flag(ln, "an exit-code test followed by a send")


def check_untested(path, text: str):
    """G172 family: tools that send a transaction whose own test run FAULTed."""
    p = str(path)
    md = p.endswith(".md")
    tested = re.search(r"testinvokefunction|testinvokescript|[\"']invokefunction[\"']|[\"']invokescript[\"']|"
                       r"RPC `invokefunction`|n3rpc|invokeFunction\(|test_invoke\b", text)
    for start, head, cmd in shell_commands(text, INVOKE_SEND):
        if is_local_rpc(text, cmd, start):
            continue     # a local privnet: the fees aren't real
        if re.search(r"(?<![\w-])--force\b", cmd) and not tested and (not md or re.search(r"neo-go\s+$", head)):
            yield Finding("SEND-FORCE-UNTESTED", "medium", p, line_of(text, start),
                          "`contract invokefunction --force` sends the transaction even when its test run FAULTs, and "
                          "the fees are paid (G112, G146). Test-run the call first (`contract testinvokefunction`, or RPC "
                          "`invokefunction` with the signer) and send only on HALT with the expected result.")
            break
    for m in re.finditer(r"\bfacade\s*\.\s*invoke\s*\(", text):
        before, after = text[:m.start()], "\n".join(text[m.end():].split("\n")[:6])
        if "test_invoke" not in before and not re.search(r"\.state\b", after):
            yield Finding("MAMBA-INVOKE-UNTESTED", "medium", p, line_of(text, m.start()),
                          "neo-mamba `facade.invoke` sends even when the test run FAULTs, and you pay (G83: a re-deploy "
                          "cost 10.05 GAS). `await facade.test_invoke(…)` first and invoke only on HALT, or check "
                          "`receipt.state` and treat FAULT as an error.")
    checks_state = re.search(r"show\s+transaction|vmstate|application-log|applicationlog", text, re.I)
    rx = re.compile(r"(?m)^[ \t>]*(?:\$\s*)?(?:dotnet\s+)?neoxp\s+contract\s+run\b" if md else
                    r"(?:\bneoxp\b|\bNEOXP\b)[^\n]*?\bcontract\s+run\b")
    for start, head, cmd in shell_commands(text, rx):
        if re.search(r"(?<![\w-])(?:--results|-r)\b", cmd) or checks_state or re.match(r"\s*checked\b", head):
            continue
        yield Finding("NEOXP-RUN-UNCHECKED", "low", p, line_of(text, start),
                      "`neoxp contract run` sends the transaction even when its test run FAULTs, prints \"submitted\" "
                      "and exits 0; the FAULT is charged (G172). Test-run with `--results` first, or read "
                      "`neoxp show transaction <hash>` and check the vmstate before going on.")


LOCAL = re.compile(r"[\"']?https?://(?:127\.|localhost\b|0\.0\.0\.0|\[::1\])")


def is_local_rpc(text: str, cmd: str, start: int) -> bool:
    """The command's -r/--rpc-endpoint is a local node (a literal, or a shell variable only ever set to one)."""
    m = re.search(r"(?:-r|--rpc-endpoint)[ =]\s*([\"']?)(\$\{?(\w+)\}?|\S+)\1", cmd)
    if not m:
        return False
    if not m.group(3):
        return bool(LOCAL.match(m.group(2)))
    vals = [v for v in re.findall(r"(?m)(?:^|[\s;(])" + re.escape(m.group(3)) + r"=(\S*)", text) if v.strip("\"'")]
    return bool(vals) and all(LOCAL.match(v) for v in vals)


def shell_commands(text: str, rx):
    """(start, text before the match on its line, command from the match on) for each match of rx, joining
    `\\`-continued lines and skipping `#`/`//` comments; inside a Markdown code span the command ends at the
    span's closing backtick."""
    for m in rx.finditer(text):
        a = text.rfind("\n", 0, m.start()) + 1
        b = text.find("\n", m.end()); b = len(text) if b < 0 else b
        while text[a:b].rstrip().endswith("\\") and b < len(text):
            c = text.find("\n", b + 1); b = len(text) if c < 0 else c
        head, cmd = text[a:m.start()], text[m.start():b]
        if re.search(r"(?:^|\s)(?:#|//)", head):
            continue     # a comment that mentions the command
        if head.count("`") % 2:
            cmd = cmd.split("`")[0]
        yield m.start(), head, cmd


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


NEOXP_VALUE_OPTS = {"-a", "--account", "-i", "--input", "-w", "--witness-scope", "-d", "--data", "-g", "--gas",
                    "-p", "--password", "-s", "--signer"}
HEX = re.compile(r"0[xX][0-9a-fA-F]+")


def hex_arg_findings(p, line, value, typed=False, run=False):
    """NEOXP-HEX-ARG findings for one argument value (G190)."""
    if not isinstance(value, str) or not HEX.fullmatch(value):
        return
    n = len(value) - 2
    if typed:
        if n % 2 == 0 and (n // 2) % 2:
            yield Finding("NEOXP-HEX-ARG", "low", p, line,
                          f"Typed `ByteArray` `{value[:14]}…` has an odd byte count: Neo-Express 3.11.3 reads it as "
                          "base64 and passes other bytes (G190). Use the plain string form `\"0x…\"` in `args`.")
        return
    if n == 40:
        yield Finding("NEOXP-HEX-ARG", "medium", p, line,
                      f"`{value[:10]}…` (20 bytes) is passed as bytes in written order, which is the byte-reversed "
                      "account: a transfer to it HALTs and the tokens are lost (G190). Write `#0x…` for a hash, "
                      "`#Name` for a contract or `@wallet`.")
    elif run and n <= 16:
        yield Finding("NEOXP-HEX-ARG", "low", p, line,
                      f"`neoxp contract run` passes `{value}` (≤ 8 bytes) as an integer in Neo-Express 3.11.3, so the "
                      "contract gets the bytes reversed (G190). Pass short bytes from an invoke file as a plain `\"0x…\"`.")


def check_neoxp_args(path, text: str):
    p = str(path)
    if p.endswith(".neo-invoke.json"):
        try:
            data = json.loads(text)
        except ValueError:
            return
        for call in data if isinstance(data, list) else [data]:
            if not isinstance(call, dict):
                continue
            for a in call.get("args") or []:
                v, typed = a, False
                if isinstance(a, dict):
                    if a.get("type") != "ByteArray":
                        continue
                    v, typed = a.get("value"), True
                if isinstance(v, str):
                    i = next((m.start() for m in re.finditer(re.escape(json.dumps(v)), text)
                              if '"contract"' not in text[text.rfind("\n", 0, m.start()) + 1:m.start()]), 0)
                    yield from hex_arg_findings(p, line_of(text, i), v, typed=typed)
        return
    md = p.endswith(".md")
    rx = re.compile(r"(?m)^[ \t>]*(?:\$\s*)?(?:dotnet\s+)?neoxp\s+contract\s+run\b" if md else
                    r"(?:\bneoxp\b|\bNEOXP\b)[^\n]*?\bcontract\s+run\b")
    for start, head, cmd in shell_commands(text, rx):
        words = re.split(r"\s+", re.split(r"\s[|&;>]|\)", cmd.replace("\\\n", " "))[0].strip())
        words = words[words.index("run") + 1:] if "run" in words else []
        pos, skip = [], False
        for w in words:
            if skip:
                skip = False
            elif w.startswith("-"):
                skip = w in NEOXP_VALUE_OPTS
            else:
                pos.append(w.strip("\"'"))
        for v in pos[2:]:   # pos[0] is the contract, read as a hash correctly; pos[1] the method
            yield from hex_arg_findings(p, line_of(text, start), v, run=True)
    rx = re.compile(r"(?m)^[ \t>]*(?:\$\s*)?(?:dotnet\s+(?:tool\s+run\s+)?)?neoxp\s+(?:--\s+)?contract\s+deploy\b" if md else
                    r"(?:\bneoxp\b|\bNEOXP\b)[^\n]*?\bcontract\s+deploy\b")
    for start, head, cmd in shell_commands(text, rx):
        words = re.split(r"\s+", re.split(r"\s[|&;>]|\)", cmd.replace("\\\n", " "))[0].strip())
        for i, w in enumerate(words):
            v = words[i + 1] if w in ("-d", "--data") and i + 1 < len(words) else \
                w.split("=", 1)[1] if w.startswith("--data=") else None
            if v is not None and HEX.fullmatch(v.strip("\"'")) and len(v.strip("\"'")) == 42:
                yield Finding("NEOXP-HEX-ARG", "medium", p, line_of(text, start),
                              f"`--data {v.strip(chr(34) + chr(39))[:10]}…`: Neo-Express passes a 0x + 40 hex value as bytes "
                              "in written order, so `_deploy` reads the byte-reversed hash as its UInt160 (an owner or a "
                              "contract it will call that doesn't exist). Pass `@N…`/`@wallet` or `#0x…`, and read the value "
                              "back with a getter after deploy (G190).")


WORKNET = re.compile(r"\bneo-worknet\s+(?:create|run|fastfwd|prefetch|reset)\b|"
                     r"dotnet\s+tool\s+(?:install|update)\b[^\n]*\bNeo\.WorkNet\b", re.I)


def check_worknet(path, text: str):
    """G191: Neo-WorkNet branches of TestNet/MainNet past Huyao."""
    for start, head, cmd in shell_commands(text, WORKNET):
        yield Finding("WORKNET-HUYAO", "low", str(path), line_of(text, start),
                      "Neo-WorkNet on NuGet is 3.10.1: a branch runs pre-Huyao rules and gas (wrong for TestNet now and "
                      "MainNet from block 15,990,000), and no WorkNet version can mint a block on a branch past Huyao "
                      "(`NativePostPersist failed`), so transactions can't be tested on it. Test-run against the live "
                      "network (`invokefunction`/`invokescript`, free) or on a local chain with the contract deployed (G191).")
        return


APPLOG_TRIGGER = re.compile(r"getapplicationlog[^\n]{0,200}?[\"'](All|System)[\"']|"
                            r"get_?application_?log\w*\s*\([^\n)]*\b(?:TriggerType|trigger)\s*\.\s*(ALL|All|SYSTEM|System)\b", re.I)


def check_applog_trigger(path, text: str):
    """G200: neo-cli's ApplicationLogs compares the trigger by name, so "All"/"System" match nothing."""
    for mm in APPLOG_TRIGGER.finditer(text):
        yield Finding("APPLOG-TRIGGER", "low", str(path), line_of(text, mm.start()),
                      f"`getapplicationlog` with the trigger filter \"{mm.group(1) or mm.group(2)}\": C# nodes (neo-cli "
                      "3.10.2, 3.11.3) return no executions for \"All\" or \"System\", and NeoGo refuses \"System\". "
                      "Leave the filter out (you get every execution) and filter by `trigger` yourself; never read an "
                      "empty `executions` list as \"not executed\" (G200, G195).")


MULTITRANSFER = re.compile(r"nep17\s+multitransfer\b")
MT_TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|\'[^\']*\'|\S+')
MT_VAR = re.compile(r'^\$\{?(\w+)\}?$')
MT_BOOL = {"--force", "--await", "--help", "-h"}  # neo-go v0.124.0 flags that take no value
MT_LIST = re.compile(r"\S+:\S+:\S+(?:\s|\\n)+\S+:\S+:\S+")


def is_zsh(path, text: str) -> bool:
    return str(path).endswith(".zsh") or bool(re.match(r"#!\s*/\S*(?:env\s+)?zsh\b|#!/usr/bin/env zsh", text))


def check_multitransfer(path, text: str):
    """G201: multitransfer takes one `token:addr:amount` per argument, flags first."""
    p, zsh = str(path), is_zsh(path, text)
    for start, _head, cmd in shell_commands(text, MULTITRANSFER):
        cmd = re.split(r"\s(?:[|&;]|\d?>)", cmd.replace("\\\n", " "))[0]
        toks = MT_TOKEN.findall(cmd)[2:]
        seen, prev, why = False, "", None
        for t in toks:
            if t == "--":
                break
            if t.startswith("-"):
                if seen:
                    why = (f"the flag `{t}` comes after the recipients, so neo-go reads it as a recipient "
                           "(\"send format must be '<token>:<addr>:<amount>'\")")
                    break
            elif not (prev.startswith("-") and "=" not in prev and prev not in MT_BOOL):
                quoted = t.startswith('"')
                m = MT_VAR.match(t[1:-1] if quoted else t)
                if t.count(":") >= 2 or m or t.startswith('"$('):
                    seen = True
                if m and (quoted or zsh):
                    val = assignment(text, m.group(1), start)
                    joined = val is not None and (MT_LIST.search(val) or "$(" in val)
                    if joined or (zsh and not quoted and val is not None and not val.lstrip().startswith("(")):
                        why = (f"`{t}` passes the whole list as one argument"
                               + ("" if quoted else " (zsh doesn't split an unquoted variable)")
                               + ", and neo-go reads everything after the second `:` as the amount "
                               "(\"invalid amount: invalid decimal format\")")
                        break
            prev = t
        if why:
            yield Finding("MULTITRANSFER-ARGS", "low", p, line_of(text, start),
                          f"`nep17 multitransfer`: {why}. Give each `token:addr:amount` its own argument (an array, "
                          "`\"${LIST[@]}\"`) and put every flag before the first recipient (G201).")


def check(paths):
    for f in iter_files(paths, {".json"}):
        if f.name.endswith(".neo-invoke.json"):
            yield from check_neoxp_args(f, read(f))
    for f in iter_files(paths, EXTS):
        text = read(f)
        yield from check_file(f, text)
        yield from check_hashes(f, text)
        yield from check_forge(f, text)
        yield from check_unknown(f, text)
        yield from check_untested(f, text)
        yield from check_neoxp_args(f, text)
        yield from check_worknet(f, text)
        yield from check_applog_trigger(f, text)
        yield from check_multitransfer(f, text)


if __name__ == "__main__":
    main_for(check, "Checks commands and docs that pay an N3 contract (knowledge/security-review.md §4.1)")
