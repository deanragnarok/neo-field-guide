#!/usr/bin/env python3
"""Reference map of N3 RPC methods, N3 native contracts and Neo X system contracts, built from source and checked
against live nodes; `diff` re-checks live nodes against the stored map so upstream changes show up (release check).

  refmap.py build [--src DIR] [--local LABEL=URL …]   rebuild knowledge/reference/refmap.json + the three .md pages
  refmap.py diff  [--local LABEL=URL …] [--json] [--map FILE]   live nodes vs refmap.json; exit 1 if anything changed

Sources (build only; default --src ~/neo-work/src):
  neo-node/plugins (C# RPC methods, [RpcMethod] attributes; tag recorded below), neo-go module source in GOMODCACHE
  (rpcHandlers / rpcWsHandlers), neox-geth/contracts/solidity (bane-labs/go-ethereum system contracts) and
  bridge-evm-contracts/contracts (bridge contracts at 0x1212…0004/5/9). Selectors via `cast sig` (Foundry).
Live (build and diff): getversion, listplugins (C#), every known RPC method probed with empty params
(-32601 = not there), getnativecontracts (method/event signatures per contract), Neo X: EIP-1967 implementation
of each system contract, its code hash, and which source selectors its bytecode contains (PUSH4).
Read-only: no keys, no transactions. Stdlib only (plus `cast` and `go env` for build).
"""
import glob, hashlib, itertools, json, os, pathlib, re, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

KB = pathlib.Path(__file__).resolve().parent.parent
OUT = KB / "knowledge" / "reference"
MAP = OUT / "refmap.json"
N3_NODES = {
    "testnet-neogo": "https://testnet1.neo.coz.io:443",
    "testnet-csharp": "http://seed1t5.neo.org:20332",
    "mainnet-neogo": "https://mainnet1.neo.coz.io:443",
    "mainnet-csharp": "http://seed1.neo.org:10332",
}
NEOX_NODES = {"neox-mainnet": "https://mainnet-1.rpc.banelabs.org", "neox-t4": "https://neoxt4seed1.ngd.network"}
NEOX_SYSTEM = [  # address suffix, name, source file(s) relative to the two repos
    (0x0, "GovProxyAdmin", "neox:GovProxyAdmin.sol"), (0x1, "Governance", "neox:Governance.sol"),
    (0x2, "Policy", "neox:Policy.sol"), (0x3, "GovReward", "neox:GovReward.sol"),
    (0x4, "Bridge", "bridge:bridge/BridgeImpl.sol"), (0x5, "BridgeManagement", "bridge:management/BridgeManagementImpl.sol"),
    (0x6, "Treasury", "neox:Treasury.sol"), (0x7, "CommitteeMultiSig", "neox:CommitteeMultiSig.sol"),
    (0x8, "KeyManagement", "neox:KeyManagementV1.sol"), (0x9, "MessageBridge", "bridge:messageBridge/MessageBridge.sol"),
    (0xA, "GovPaymaster", "neox:GovPaymaster.sol"),
]
EIP1967_IMPL = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"
HDR = {"content-type": "application/json", "user-agent": "neo-kb-check"}  # G15
_ids = itertools.count(1)


def rpc(url, method, params, timeout=30):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params}).encode(), HDR)  # fresh ids (G70)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:  # some nodes answer errors with HTTP 4xx/5xx and a JSON body
        try: return json.load(e)
        except Exception: return {"error": {"code": e.code, "message": f"HTTP {e.code}"}}


def each_node(jobs):
    """{key: fn} → {key: result or the exception}. All nodes at the same time, one request at a time per node."""
    def run(fn):
        try: return fn()
        except Exception as e: return e
    with ThreadPoolExecutor(max(1, len(jobs))) as ex:
        return dict(zip(jobs, ex.map(run, jobs.values())))


def all_ok(results):
    for k, x in results.items():
        if isinstance(x, Exception): raise RuntimeError(f"{k}: {x}") from x
    return results


# ---------------- sources ----------------
def csharp_rpc(src):
    out = {}
    for f in sorted(glob.glob(f"{src}/neo-node/plugins/**/*.cs", recursive=True)):
        lines = pathlib.Path(f).read_text(errors="replace").splitlines()
        for i, l in enumerate(lines):
            m = re.search(r"\[RpcMethod(?:\(Name\s*=\s*\"(\w+)\"\))?\]", l)
            if not m: continue
            name = m.group(1)
            if not name:
                for l2 in lines[i + 1:i + 4]:
                    m2 = re.search(r"\b(\w+)\s*\(", l2.split("//")[0])
                    if m2 and m2.group(1) not in ("RpcMethod",): name = m2.group(1).lower(); break
            plugin = f.split("/plugins/")[1].split("/")[0]
            out[name] = {"plugin": plugin, "src": f.split("/neo-node/")[1]}
    return out


def neogo_rpc():
    mod = subprocess.run(["go", "env", "GOMODCACHE"], capture_output=True, text=True).stdout.strip()
    f = pathlib.Path(f"{mod}/github.com/nspcc-dev/neo-go@v0.125.0/pkg/services/rpcsrv/server.go").read_text()
    def block(name):
        b = f[f.index(f"var {name} = map"):]; b = b[:b.index("\n}\n")]
        return re.findall(r'^\s*"(\w+)":', b, re.M)
    return {m: {"ws_only": False} for m in block("rpcHandlers")} | {m: {"ws_only": True} for m in block("rpcWsHandlers")}


ELEM = re.compile(r"^(address|bool|string|bytes\d*|u?int\d*)(\[\d*\])*$")
def _canon(t):
    t = re.sub(r"\b(memory|calldata|storage|payable)\b", "", t).strip().split()[0] if t.strip() else ""
    t = re.sub(r"^uint(?=$|\[)", "uint256", t); t = re.sub(r"^int(?=$|\[)", "int256", t)
    return t


_KINDS = {}
def _resolve(t, root):
    """Contract/interface types are `address` in the ABI, enums `uint8`; structs stay as they are (selector not computed)."""
    base = t.split("[")[0]; suffix = t[len(base):]
    if ELEM.match(base) or "." in base: return t
    if base not in _KINDS:
        k = None
        for f in root.rglob("*.sol"):
            txt = f.read_text(errors="replace")
            if re.search(rf"\b(contract|interface|library)\s+{base}\b", txt): k = "address"; break
            if re.search(rf"\benum\s+{base}\b", txt): k = "uint8"; break
        _KINDS[base] = k
    return (_KINDS[base] + suffix) if _KINDS[base] else t


def sol_functions(path, root, seen=None):
    """External/public functions of a contract file and the contracts it inherits that live in the same repo."""
    seen = seen or set()
    if path in seen or not path.exists(): return {}
    seen.add(path)
    txt = re.sub(r"//[^\n]*", "", re.sub(r"/\*.*?\*/", "", path.read_text(errors="replace"), flags=re.S))
    funcs = {}
    for m in re.finditer(r"\bfunction\s+(\w+)\s*\(([^)]*)\)([^{;]*)", txt):
        name, params, mods = m.groups()
        if not re.search(r"\b(external|public)\b", mods): continue
        types = [_resolve(_canon(p), root) for p in params.split(",") if p.strip()]
        sig = f"{name}({','.join(types)})"
        funcs[sig] = {"view": bool(re.search(r"\b(view|pure)\b", mods)), "payable": "payable" in mods.split(),
                      "elementary": all(ELEM.match(t) for t in types), "file": str(path.relative_to(root))}
    inh = re.search(r"\bcontract\s+\w+\s+is\s+([^{]+)\{", txt)
    for base in ([b.strip().split("(")[0].strip() for b in inh.group(1).split(",")] if inh else []):
        for cand in root.rglob(f"{base}.sol"):
            if "test" in cand.parts or "node_modules" in cand.parts: continue
            for k, v in sol_functions(cand, root, seen).items(): funcs.setdefault(k, v)
    return funcs


def selectors(sigs):
    out = {}
    for s in sigs:
        r = subprocess.run(["cast", "sig", s], capture_output=True, text=True)
        out[s] = r.stdout.strip() if r.returncode == 0 else None
    return out


# ---------------- live ----------------
def n3_live(label, url, methods):
    v = rpc(url, "getversion", [])
    ver = v.get("result", {})
    info = {"url": url, "useragent": ver.get("useragent"), "network": ver.get("protocol", {}).get("network")}
    pl = rpc(url, "listplugins", [])
    info["plugins"] = sorted(p["name"] for p in pl["result"]) if "result" in pl else None
    support = {}
    for m in sorted(methods):
        r = rpc(url, m, [])
        e = r.get("error")
        support[m] = "missing" if e and e.get("code") == -32601 else ("disabled" if e and "disabled" in str(e.get("message", "")).lower() else "present")
        time.sleep(0.05)
    info["rpc"] = support
    nc = rpc(url, "getnativecontracts", []).get("result", [])
    natives = {}
    for c in nc:
        man = c["manifest"]
        natives[man["name"]] = {"hash": c["hash"], "id": c["id"],
            "methods": sorted(f"{m['name']}({','.join(p['type'] for p in m['parameters'])}) -> {m['returntype']}{' [safe]' if m.get('safe') else ''}" for m in man["abi"]["methods"]),
            "events": sorted(f"{e['name']}({','.join(p['type'] for p in e['parameters'])})" for e in man["abi"]["events"])}
    info["natives"] = natives
    return info


def neox_live(url, sources):
    out = {}
    for suffix, name, _ in NEOX_SYSTEM:
        addr = "0x1212" + f"{suffix:036x}"
        slot = rpc(url, "eth_getStorageAt", [addr, EIP1967_IMPL, "latest"]).get("result", "0x0")
        impl = "0x" + slot[-40:] if int(slot, 16) else None
        code = rpc(url, "eth_getCode", [impl or addr, "latest"]).get("result", "0x")
        sels = sources.get(name, {})
        present = {s: ("63" + sel[2:]) in code for s, sel in sels.items() if sel}
        out[name] = {"address": addr, "implementation": impl, "code_sha256": hashlib.sha256(bytes.fromhex(code[2:])).hexdigest()[:16],
                     "code_bytes": (len(code) - 2) // 2, "selectors_found": sum(present.values()), "selectors_total": len(present), "not_checked": sorted(s for s, sel in sels.items() if not sel),
                     "missing": sorted(s for s, ok in present.items() if not ok)}
    return out


# ---------------- pages ----------------
# Short notes shown after a method name in n3-rpc-methods.md (kept here so a rebuild doesn't drop them).
NOTES = {
    "getnep17balances": "NeoGo lists fake \"GAS\" tokens on MainNet: match by hash, G185",
    "traverseiterator": "off on most public nodes; read iterators in the VM, G186",
    "terminatesession": "off on most public nodes, G186",
}


def write_pages(m):
    OUT.mkdir(parents=True, exist_ok=True)
    d = m["checked"]
    # fixed column order (public nodes as in N3_NODES, then --local ones), also when re-rendering from refmap.json
    m = {**m, "n3_live": {k: m["n3_live"][k] for k in sorted(m["n3_live"], key=lambda k: (list(N3_NODES).index(k) if k in N3_NODES else len(N3_NODES), k))}}
    nodes = list(m["n3_live"])
    L = [f"# N3 RPC methods: C# (neo-node plugins) and NeoGo", "",
         f"**Generated by** `scripts/refmap.py build` on {d}. **Sources:** C# `neo-project/neo-node` {m['sources']['neo-node']} (`[RpcMethod]` in `plugins/`), NeoGo {m['sources']['neo-go']} (`pkg/services/rpcsrv/server.go` `rpcHandlers`/`rpcWsHandlers`). **Live:** each method called with empty params; `-32601` = not served. Re-check with `python3 scripts/refmap.py diff`.",
         "", "Nodes: " + "; ".join(f"`{k}` = {v['url']} ({v['useragent']}, plugins: {', '.join(v['plugins']) if v['plugins'] else 'n/a (NeoGo has no listplugins)'})" for k, v in m["n3_live"].items()), "",
         "| Method | C# plugin | NeoGo | " + " | ".join(nodes) + " |", "|---|---|---|" + "---|" * len(nodes)]
    for meth in sorted(set(m["rpc_csharp"]) | set(m["rpc_neogo"])):
        cs = m["rpc_csharp"].get(meth); ng = m["rpc_neogo"].get(meth)
        mark = {"present": "✅", "missing": "—", "disabled": "🔒", "ws-only": "WS"}
        L.append(f"| `{meth}`" + (f" ({NOTES[meth]})" if meth in NOTES else "") + f" | {cs['plugin'] if cs else '—'} | {('WS only' if ng['ws_only'] else '✅') if ng else '—'} | " + " | ".join(mark[m['n3_live'][n]['rpc'].get(meth, 'missing')] for n in nodes) + " |")
    L += ["", "✅ served · — not served (`Method not found`) · 🔒 disabled by the node's config · WS = WebSocket only. A ✅ in the live columns only means the method exists; public nodes may still refuse heavy calls.", ""]
    (OUT / "n3-rpc-methods.md").write_text("\n".join(L))

    ref = m["n3_live"][nodes[0]]["natives"]
    L = [f"# N3 native contracts: methods and events", "",
         f"**Generated by** `scripts/refmap.py build` on {d} from `getnativecontracts` on {', '.join(f'`{n}`' for n in nodes)}. **Source:** C# `neo-project/neo` {m['sources']['neo']} `src/Neo/SmartContract/Native/<Contract>.cs`; NeoGo `pkg/core/native/`. Signatures are `name(param types) -> return`, `[safe]` = read-only (callable with ReadStates). Differences between nodes are listed under each contract.", ""]
    for name, c in ref.items():
        L += [f"## {name}", f"`{c['hash']}` (id {c['id']}) · [C# source](https://github.com/neo-project/neo/tree/{m['sources']['neo'].split()[0]}/src/Neo/SmartContract/Native)", ""]
        L += [f"- `{x}`" for x in c["methods"]]
        if c["events"]: L += ["", "Events: " + ", ".join(f"`{e}`" for e in c["events"])]
        diffs = []
        for n in nodes[1:]:
            o = m["n3_live"][n]["natives"].get(name)
            if not o: diffs.append(f"`{n}`: contract not present"); continue
            a, b = set(c["methods"]), set(o["methods"])
            if a != b: diffs.append(f"`{n}`: only here {sorted(b - a)}; missing {sorted(a - b)}")
            if c["hash"] != o["hash"]: diffs.append(f"`{n}`: hash {o['hash']}")
        if diffs: L += ["", "**Differences vs `" + nodes[0] + "`:** " + "; ".join(diffs)]
        L.append("")
    ex = m.get("examples", [])
    if ex:
        L += ["## Verified examples (read-only `invokefunction`, run by `refmap.py build`)", "", "| Call | " + " | ".join(nodes) + " |", "|---|" + "---|" * len(nodes)]
        for e in ex: L.append(f"| `{e['call']}` | " + " | ".join(f"{e['results'].get(n, '')}" for n in nodes) + " |")
        L.append("")
    (OUT / "n3-native-contracts.md").write_text("\n".join(L))

    L = [f"# Neo X system contracts (0x1212…)", "",
         f"**Generated by** `scripts/refmap.py build` on {d}. **Sources:** `bane-labs/go-ethereum` {m['sources']['neox-geth']} `contracts/solidity/` and `bane-labs/bridge-evm-contracts` {m['sources']['bridge']} `contracts/` (bridge, management, message bridge). External/public functions of each contract and its in-repo bases (OpenZeppelin bases not listed). **Live:** the EIP-1967 implementation of each proxy and whether its bytecode contains each source selector (a function whose selector isn't in the deployed code is missing or differs on chain).", ""]
    for name, info in m["neox_sources"].items():
        addr = info["address"]
        L += [f"## {name} `{addr}`", f"Source: `{info['file']}`"]
        for net, live in m["neox_live"].items():
            x = live[name]
            L.append(f"- **{net}:** implementation `{x['implementation']}` ({x['code_bytes']} bytes, sha256 `{x['code_sha256']}…`), selectors in code {x['selectors_found']}/{x['selectors_total']}" + (f"; **not found: {', '.join('`'+s+'`' for s in x['missing'][:12])}{' …' if len(x['missing']) > 12 else ''}**" if x["missing"] else "") + (f"; not checked (struct parameters): {len(x['not_checked'])}" if x.get("not_checked") else ""))
        L += ["", "| Function | Selector | |", "|---|---|---|"]
        for sig, f in sorted(info["functions"].items()):
            L.append(f"| `{sig}` | `{f['selector']}` | {'view' if f['view'] else ('payable' if f['payable'] else '')} |")
        L.append("")
    (OUT / "neox-system-contracts.md").write_text("\n".join(L))


EXAMPLES = [  # (contract, method, args) commonly used read-only calls
    ("GasToken", "symbol", []), ("GasToken", "decimals", []), ("GasToken", "totalSupply", []),
    ("NeoToken", "getGasPerBlock", []), ("NeoToken", "getRegisterPrice", []), ("NeoToken", "getCommittee", []),
    ("PolicyContract", "getFeePerByte", []), ("PolicyContract", "getExecFeeFactor", []), ("PolicyContract", "getStoragePrice", []),
    ("ContractManagement", "getMinimumDeploymentFee", []), ("LedgerContract", "currentIndex", []),
    ("OracleContract", "getPrice", []), ("RoleManagement", "getDesignatedByRole", [{"type": "Integer", "value": "4"}, {"type": "Integer", "value": "1"}]),
    ("StdLib", "itoa", [{"type": "Integer", "value": "255"}, {"type": "Integer", "value": "16"}]),
    ("CryptoLib", "sha256", [{"type": "ByteArray", "value": "aGVsbG8="}]),
]


def run_examples(live):
    out = []
    for c, meth, args in EXAMPLES:
        row = {"call": f"{c}.{meth}({', '.join(str(a['value']) for a in args)})", "results": {}}
        for n, info in live.items():
            h = info["natives"].get(c, {}).get("hash")
            if not h: row["results"][n] = "no contract"; continue
            r = rpc(info["url"], "invokefunction", [h, meth, args]).get("result", {})
            st = r.get("stack") or [{}]
            v = st[0].get("value")
            if isinstance(v, list): v = f"[{len(v)} items]"
            elif isinstance(v, str) and len(v) > 24: v = v[:20] + "…"
            row["results"][n] = f"{r.get('state')} {st[0].get('type', '')} {v}" if r.get("state") == "HALT" else f"{r.get('state')} {str(r.get('exception'))[:40]}"
        out.append(row)
    return out


def parse_local(argv):
    loc = {}
    for i, a in enumerate(argv):
        if a == "--local": k, v = argv[i + 1].split("=", 1); loc[k] = v
    return loc


def build(argv):
    src = pathlib.Path(argv[argv.index("--src") + 1] if "--src" in argv else os.path.expanduser("~/neo-work/src"))
    git = lambda p: subprocess.run(["git", "-C", str(p), "describe", "--tags", "--always"], capture_output=True, text=True).stdout.strip() + " " + subprocess.run(["git", "-C", str(p), "log", "-1", "--format=%h %cs"], capture_output=True, text=True).stdout.strip()
    m = {"checked": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
         "sources": {"neo-node": git(src / "neo-node"), "neo": git(src / "neo"), "neo-go": "v0.125.0",
                     "neox-geth": git(src / "neox-geth"), "bridge": git(src / "bridge-evm-contracts")}}
    m["rpc_csharp"], m["rpc_neogo"] = csharp_rpc(src), neogo_rpc()
    allm = set(m["rpc_csharp"]) | set(m["rpc_neogo"])
    m["n3_live"] = all_ok(each_node({k: (lambda k=k, u=u: n3_live(k, u, allm)) for k, u in (N3_NODES | parse_local(argv)).items()}))
    m["examples"] = run_examples(m["n3_live"])
    srcs = {}
    for suffix, name, rel in NEOX_SYSTEM:
        repo, path = rel.split(":")
        root = src / ("neox-geth/contracts/solidity" if repo == "neox" else "bridge-evm-contracts/contracts")
        fn = sol_functions(root / path, root)
        sel = selectors([s for s, f in fn.items() if f["elementary"]])
        srcs[name] = {"address": "0x1212" + f"{suffix:036x}", "file": f"{'bane-labs/go-ethereum contracts/solidity' if repo == 'neox' else 'bane-labs/bridge-evm-contracts contracts'}/{path}",
                      "functions": {s: {**f, "selector": sel.get(s) or "n/a (struct/enum/contract type)"} for s, f in fn.items()}}
    m["neox_sources"] = srcs
    sels = {n: {s: (f["selector"] if f["selector"].startswith("0x") else None) for s, f in v["functions"].items()} for n, v in srcs.items()}
    m["neox_live"] = all_ok(each_node({k: (lambda u=u: neox_live(u, sels)) for k, u in NEOX_NODES.items()}))
    OUT.mkdir(parents=True, exist_ok=True)
    MAP.write_text(json.dumps(m, indent=1, sort_keys=True))
    write_pages(m)
    print(f"wrote {MAP.relative_to(KB)} and 3 pages; {len(allm)} RPC methods, {len(m['n3_live'][next(iter(m['n3_live']))]['natives'])} natives, {len(srcs)} Neo X system contracts")


def diff(argv):
    mp = pathlib.Path(argv[argv.index("--map") + 1]) if "--map" in argv else MAP
    m = json.loads(mp.read_text())
    sels = {n: {s: (f["selector"] if f["selector"].startswith("0x") else None) for s, f in v["functions"].items()} for n, v in m["neox_sources"].items()}
    allm = set(m["rpc_csharp"]) | set(m["rpc_neogo"])
    changes = []
    nodes = {k: v["url"] for k, v in m["n3_live"].items() if k in N3_NODES} | parse_local(argv)
    live = each_node({k: (lambda k=k, u=u: n3_live(k, u, allm)) for k, u in nodes.items()} | {k: (lambda u=u: neox_live(u, sels)) for k, u in NEOX_NODES.items()})
    for k, url in nodes.items():
        now = live[k]
        if isinstance(now, Exception): changes.append(f"{k}: unreachable ({now})"); continue
        old = m["n3_live"].get(k)
        if not old: changes.append(f"{k}: new node (no stored entry) {now['useragent']}"); old = m["n3_live"][next(iter(m["n3_live"]))] | {"useragent": None, "plugins": None}
        if now["useragent"] != old["useragent"]: changes.append(f"{k}: version {old['useragent']} → {now['useragent']}")
        if now["plugins"] != old["plugins"]: changes.append(f"{k}: plugins {old['plugins']} → {now['plugins']}")
        for meth in sorted(allm):
            if now["rpc"].get(meth) != old["rpc"].get(meth): changes.append(f"{k}: RPC {meth} {old['rpc'].get(meth)} → {now['rpc'].get(meth)}")
        for c in sorted(set(now["natives"]) | set(old["natives"])):
            a, b = old["natives"].get(c), now["natives"].get(c)
            if not a or not b: changes.append(f"{k}: native {c} {'added' if b else 'removed'}"); continue
            for key in ("hash", "methods", "events"):
                if a[key] != b[key]:
                    if key == "hash": changes.append(f"{k}: {c} hash {a['hash']} → {b['hash']}")
                    else: changes.append(f"{k}: {c} {key} +{sorted(set(b[key]) - set(a[key]))} -{sorted(set(a[key]) - set(b[key]))}")
    for k, url in NEOX_NODES.items():
        now = live[k]
        if isinstance(now, Exception): changes.append(f"{k}: unreachable ({now})"); continue
        for name, x in now.items():
            o = m["neox_live"][k][name]
            for key in ("implementation", "code_sha256", "missing"):
                if x[key] != o[key]: changes.append(f"{k}: {name} {key} {o[key]} → {x[key]}")
    if "--json" in argv: print(json.dumps(changes, indent=1))
    else:
        print(f"refmap diff vs {mp} (built {m['checked']}): " + ("no changes" if not changes else f"{len(changes)} change(s)"))
        for c in changes: print("  " + c)
    return 1 if changes else 0


if __name__ == "__main__":
    a = sys.argv[1:]
    if not a or a[0] not in ("build", "diff"): print(__doc__); sys.exit(64)
    sys.exit(build(a) if a[0] == "build" else diff(a))
