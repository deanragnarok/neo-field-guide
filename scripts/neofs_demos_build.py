#!/usr/bin/env python3
"""Build the live TestNet demos of the browser templates into one folder, ready for scripts/neofs_site_deploy.sh (--site neo-testnet-demos).

  python3 scripts/neofs_demos_build.py --out <folder> [--wc-project-id-file <file>]

One subfolder per demo, plus a landing page (index.html):
  nep17/      templates/n3-dapp-nep17/web           N3 TestNet, DEMO token, history from rpc.t5.n3.nspcc.ru (G111)
  guestbook/  templates/neox-dapp-guestbook/web     Neo X T4 guestbook contract
  onesig/     scripts/probes/onesig/page             onesig session wallet on T4

Every page gets the TestNet-demo marker (<meta name="neo-demo" content="testnet">) and a visible banner, because
these pages are served from the shared NeoFS gateway origin (G177): a wallet connection approved here also covers
other people's pages on that gateway. review_web.py accepts a wallet page on the gateway only with both, and only
when the demo has no MainNet config (rule WALLET-ON-SHARED-ORIGIN, security review §8.5).

Needs the vendor bundles: `npm install && npm run vendor` in templates/n3-dapp-nep17/test,
templates/neox-dapp-guestbook/test and scripts/probes/onesig/page/test. With --wc-project-id-file, the N3 and Neo X
pages offer WalletConnect: the project ID then becomes public in the deployed config.json (every WalletConnect
dApp ships its project ID); without it, WalletConnect isn't offered.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
G177 = "https://github.com/deanragnarok/neo-field-guide/blob/main/knowledge/gotchas/neofs.md#g177"
MARKER = '<meta name="neo-demo" content="testnet">'
# The banner text the review rule WALLET-ON-SHARED-ORIGIN looks for (scripts/review_web.py DEMO_BANNER). An address
# is the same on TestNet and MainNet and wallet approvals aren't scoped to a network, so "a test account on TestNet"
# isn't enough: other pages on the gateway can reuse the approval, switch the wallet to MainNet and ask for a transfer.
BANNER_TEXT = ("Use an account that holds no funds on any network, not your normal account switched to TestNet. "
               "This page shares its web address with other sites.")
BANNER = (
    '<div class="neo-demo-banner" role="note" style="background:#fff3cd;color:#5c4400;border:1px solid #e0c36c;'
    'padding:.6rem .9rem;margin:0 0 1rem;font:14px/1.4 system-ui,sans-serif">'
    f'<strong>TestNet demo.</strong> {BANNER_TEXT} <a href="{G177}">Why (G177)</a></div>'
)
N3_TESTNET_MAGIC = 894710606
T4_CHAIN_ID = 12227332

DEMOS = [
    {"dir": "nep17", "src": "templates/n3-dapp-nep17/web", "title": "NEP-17 token dApp (N3 TestNet)",
     "about": "Balance, transfer and history of the DEMO token with a NEP-21 wallet (NeoLine) or WalletConnect (Neon Wallet).",
     "config": "config.testnet-demo.json", "wc": True, "vendor": ["vendor/walletconnect.js"]},
    {"dir": "guestbook", "src": "templates/neox-dapp-guestbook/web", "title": "Guestbook dApp (Neo X T4)",
     "about": "Sign a guestbook with a GAS tip from MetaMask (EIP-6963) or a WalletConnect wallet.",
     "config": "config.t4-demo.json", "wc": True, "vendor": ["vendor/viem.js", "vendor/walletconnect.js"]},
    {"dir": "onesig", "src": "scripts/probes/onesig/page", "title": "onesig session wallet (Neo X T4)",
     "about": "One MetaMask signature makes a pocket-change session wallet that pays without popups.",
     "config": None, "wc": False, "vendor": ["vendor/onesig-viem.js"], "skip": ["test"]},
]


def mark(html: str) -> str:
    """Adds the marker in <head> and the banner as the first thing in <body>."""
    if MARKER in html:
        return html
    html, n1 = re.subn(r"(<head[^>]*>)", r"\1\n  " + MARKER, html, count=1, flags=re.I)
    html, n2 = re.subn(r"(<body[^>]*>)", lambda m: m.group(1) + "\n  " + BANNER, html, count=1, flags=re.I)
    if not (n1 and n2):
        raise SystemExit("page has no <head> or <body> tag")
    return html


def check_testnet(cfg: dict, name: str):
    """Refuses a MainNet config: the demo exception is for TestNet/T4 only."""
    if "network" in cfg and cfg["network"] != N3_TESTNET_MAGIC:
        raise SystemExit(f"{name}: N3 network {cfg['network']} isn't TestNet ({N3_TESTNET_MAGIC})")
    if "chainId" in cfg and cfg["chainId"] != T4_CHAIN_ID:
        raise SystemExit(f"{name}: chainId {cfg['chainId']} isn't T4 ({T4_CHAIN_ID})")
    if re.search(r"mainnet", json.dumps(cfg), re.I):
        raise SystemExit(f"{name}: config mentions mainnet")


def landing(demos) -> str:
    items = "\n".join(f'    <li><a href="{d["dir"]}/index.html">{d["title"]}</a>: {d["about"]}</li>' for d in demos)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Neo live demos (TestNet)</title>
  <style>body{{font:16px/1.5 system-ui,sans-serif;max-width:44rem;margin:2rem auto;padding:0 1rem}}li{{margin:.4rem 0}}</style>
</head>
<body>
  <h1>Neo live demos (TestNet)</h1>
  <p>The browser templates of the Neo field guide, served from NeoFS TestNet. Each one talks to N3 TestNet or Neo X T4.</p>
  <ul>
{items}
  </ul>
  <p><strong>Use an account that holds no funds on any network, not your normal account switched to TestNet.</strong>
  These pages share their web address with every other site on this NeoFS gateway, so a wallet connection you approve
  here also applies to those sites. An account's address is the same on TestNet and MainNet, and the approval isn't
  limited to one network: another page on the gateway can switch your wallet to MainNet and ask for a real transfer,
  and the wallet shows this trusted address (G177). Disconnect the site in your wallet when you're done.</p>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True)
    ap.add_argument("--wc-project-id-file")
    a = ap.parse_args()
    out = pathlib.Path(a.out)
    if out.exists():
        shutil.rmtree(out)
    wc = pathlib.Path(a.wc_project_id_file).expanduser().read_text().strip() if a.wc_project_id_file else None
    for d in DEMOS:
        src = ROOT / d["src"]
        for v in d["vendor"]:
            if not (src / v).is_file():
                sys.exit(f"{d['src']}/{v} missing: run `npm install && npm run vendor` in its test folder")
        skip = set(d.get("skip", [])) | {"walletconnect.local.json"}
        dst = out / d["dir"]
        shutil.copytree(src, dst, ignore=lambda folder, names: [n for n in names if n in skip
                        or (n.startswith("config") and n.endswith(".json") and pathlib.Path(folder) == src)])
        if d["config"]:
            cfg = json.loads((src / d["config"]).read_text())
            check_testnet(cfg, d["dir"])
            if d["wc"] and wc:
                cfg["walletConnectProjectId"] = wc
            (dst / "config.json").write_text(json.dumps(cfg, indent=2) + "\n")
        for page in dst.glob("*.html"):
            page.write_text(mark(page.read_text()))
    (out / "index.html").write_text(mark(landing(DEMOS)))
    print(f"built {len(DEMOS)} demos in {out}: " + ", ".join(d["dir"] for d in DEMOS))


if __name__ == "__main__":
    main()
