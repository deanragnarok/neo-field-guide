#!/usr/bin/env python3
"""Run every automated security check on a project. The manual list is knowledge/security-review.md.

  python3 scripts/review.py <project folder>...   [--json] [--all]

Runs review_n3.py (N3 contracts + manifests), review_neox.py (Solidity), review_web.py (pages, keys, scopes,
Neo X sends) and review_sends.py (payments to N3 contracts). Exit code 1 if any unsilenced high or medium
finding. Silence a deliberate one in place with a `review-ok: <RULE> <reason>` comment.
"""
import itertools, pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import review_n3, review_neox, review_sends, review_web  # noqa: E402
from review_lib import main_for  # noqa: E402


def check(paths):
    seen = set()
    for f in itertools.chain(review_n3.check(paths), review_neox.check(paths), review_web.check(paths), review_sends.check(paths)):
        key = (f.rule, f.path, f.line)
        if key not in seen:      # N3-REVERSED-HASH comes from two checkers
            seen.add(key)
            yield f


if __name__ == "__main__":
    main_for(check, "All automated security checks (knowledge/security-review.md)")
