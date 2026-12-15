#!/usr/bin/env python3
"""Shared code for the scripts/review_*.py security checks (knowledge/security-review.md).

Each checker yields Finding objects. A finding can be silenced where the code is right on purpose by
writing `review-ok: <RULE> <reason>` in a comment on the same line or the line above; the reason is
required, and silenced findings are still listed with --all.

These are pattern checks: they find the flaws the knowledge base has met for real, quickly. They don't
prove a contract safe. The rest of the review is the manual list in knowledge/security-review.md.
"""
from __future__ import annotations

import dataclasses
import json
import os
import pathlib
import re
import sys

SEVERITIES = ("high", "medium", "low", "info")
SKIP_DIRS = {".git", "node_modules", "bin", "obj", "out", "build", "cache", "dist", "vendor",
             ".gradle", "__pycache__", ".venv", "venv", "broadcast", "runs", "fixtures"}
# Files counted for the "not reviewed" list: a skipped folder holding any of these is named in the report.
SOURCE_EXTS = {".cs", ".go", ".py", ".java", ".sol", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html",
               ".vue", ".svelte", ".sh"}
SKIP_LABELS = {"node_modules": "npm dependencies", "vendor": "vendored dependencies", "bin": ".NET/Java build output",
               "obj": ".NET build output", "__pycache__": "Python cache", ".venv": "Python environment",
               "venv": "Python environment", "broadcast": "Foundry broadcast logs", "runs": "run output",
               "fixtures": "test fixtures"}
GUIDE = "knowledge/security-review.md"
# Skipped folders that hold source files, {path: (reason, file count)}; report() prints them.
SKIPPED: dict = {}


@dataclasses.dataclass
class Finding:
    rule: str
    severity: str
    path: str
    line: int
    message: str
    suppressed: str | None = None   # the reason given in `review-ok:`

    def text(self) -> str:
        sup = f" (silenced: {self.suppressed})" if self.suppressed else ""
        return f"{self.path}:{self.line}: {self.severity.upper()} {self.rule}: {self.message}{sup}"


def is_foundry_lib(d: pathlib.Path) -> bool:
    """A `lib` folder is Foundry's dependencies when a foundry.toml sits beside it, or its subfolders are git
    checkouts (submodules) or Foundry projects themselves. Any other `lib` (web/lib, src/lib) is project code."""
    if (d.parent / "foundry.toml").is_file():
        return True
    subs = [s for s in d.iterdir() if s.is_dir()] if d.is_dir() else []
    return bool(subs) and all((s / ".git").exists() or (s / "foundry.toml").is_file() for s in subs)


def skip_reason(d: pathlib.Path, skip_dirs=SKIP_DIRS):
    """Why a folder isn't reviewed, or None if it is."""
    name = d.name
    if name == "lib":
        return "Foundry dependencies" if is_foundry_lib(d) else None
    if name in skip_dirs:
        return SKIP_LABELS.get(name, "build output")
    if name.startswith(".") and name != ".config":
        return "hidden folder"
    return None


def count_sources(d: pathlib.Path) -> int:
    n = 0
    for _dp, _dn, fns in os.walk(d):
        n += sum(1 for f in fns if os.path.splitext(f)[1] in SOURCE_EXTS)
    return n


def iter_files(roots, exts, skip_dirs=SKIP_DIRS):
    """Files under the given paths with one of the extensions, skipping dependency and build folders.
    Every skipped folder that holds source files is recorded in SKIPPED, so the report names it."""
    for root in roots:
        root = pathlib.Path(root)
        if root.is_file():
            if root.suffix in exts or root.name in exts:
                yield root
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dp = pathlib.Path(dirpath)
            keep = []
            for dn in sorted(dirnames):
                sub = dp / dn
                why = skip_reason(sub, skip_dirs)
                if why is None:
                    keep.append(dn)
                elif dn != ".git" and str(sub) not in SKIPPED:
                    n = count_sources(sub)
                    if n:
                        SKIPPED[str(sub)] = (why, n)
            dirnames[:] = keep
            for fn in sorted(filenames):
                p = dp / fn
                if p.suffix in exts or fn in exts:
                    yield p


def skipped_text() -> str:
    """The "not reviewed" list: every skipped folder holding source files, with its file count."""
    if not SKIPPED:
        return ""
    lines = ["Not reviewed (skipped folders that hold source files; pass one as a path to review it):"]
    for path, (why, n) in sorted(SKIPPED.items()):
        lines.append(f"  {path}: {n} source file{'s' if n != 1 else ''} ({why})")
    return "\n".join(lines) + "\n"


def read(path) -> str:
    try:
        return pathlib.Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def line_of(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def strip_comments(text: str, lang: str) -> str:
    """Blank out comments (keeping line numbers and column positions) so that a comment that mentions
    CheckWitness doesn't count as a check. String contents are kept: event names and method names live there."""
    out, i, n = [], 0, len(text)
    in_str = None
    while i < n:
        c = text[i]
        if in_str:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1]); i += 2; continue
            if c == in_str:
                in_str = None
            i += 1
            continue
        if lang == "py":
            if c in "\"'":
                in_str = c; out.append(c); i += 1; continue
            if c == "#":
                j = text.find("\n", i); j = n if j < 0 else j
                out.append(" " * (j - i)); i = j; continue
        else:
            if c == '"' or (c == "'" and lang != "go") or (c == "`" and lang == "go"):
                in_str = c; out.append(c); i += 1; continue
            if text.startswith("//", i):
                j = text.find("\n", i); j = n if j < 0 else j
                out.append(" " * (j - i)); i = j; continue
            if text.startswith("/*", i):
                j = text.find("*/", i + 2); j = n if j < 0 else j + 2
                out.append("".join(ch if ch == "\n" else " " for ch in text[i:j])); i = j; continue
        out.append(c); i += 1
    return "".join(out)


def suppression(raw_lines, line: int, rule: str):
    """The reason in a `review-ok: RULE reason` comment on this line or the one above, else None."""
    for ln in (line, line - 1):
        if 1 <= ln <= len(raw_lines):
            m = re.search(r"review-ok:\s*([\w\-, ]+?)\s+(\S.*)$", raw_lines[ln - 1])
            if m and rule in [r.strip() for r in m.group(1).split(",")]:
                return m.group(2).strip(" */#-")
    return None


def apply_suppressions(findings):
    cache = {}
    for f in findings:
        if f.path not in cache:
            cache[f.path] = read(f.path).splitlines()
        f.suppressed = suppression(cache[f.path], f.line, f.rule)
    return findings


def match_brace(text: str, open_idx: int) -> int:
    """Index just past the brace that closes the one at open_idx (text has comments stripped)."""
    depth, i, n, in_str = 0, open_idx, len(text), None
    while i < n:
        c = text[i]
        if in_str:
            if c == "\\":
                i += 2; continue
            if c == in_str:
                in_str = None
        elif c in "\"`'":
            in_str = c
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def report(findings, as_json=False, show_all=False, out=sys.stdout) -> int:
    """Print findings; return the exit code (1 if any unsilenced high or medium finding)."""
    findings = sorted(findings, key=lambda f: (SEVERITIES.index(f.severity), f.path, f.line))
    shown = [f for f in findings if show_all or not f.suppressed]
    if as_json:
        json.dump([dataclasses.asdict(f) for f in shown], out, indent=1)
        out.write("\n")
        sys.stderr.write(skipped_text())
    else:
        for f in shown:
            out.write(f.text() + "\n")
        live = [f for f in findings if not f.suppressed]
        counts = {s: sum(1 for f in live if f.severity == s) for s in SEVERITIES}
        out.write(skipped_text())
        out.write(f"{len(live)} findings ({', '.join(f'{v} {k}' for k, v in counts.items())}); "
                  f"{len(findings) - len(live)} silenced with review-ok. Guide: {GUIDE}\n")
    return 1 if any(f.severity in ("high", "medium") and not f.suppressed for f in findings) else 0


def main_for(checker, description: str):
    import argparse
    ap = argparse.ArgumentParser(description=description)
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--all", action="store_true", help="also list findings silenced with review-ok")
    a = ap.parse_args()
    sys.exit(report(apply_suppressions(list(checker(a.paths))), a.json, a.all))
