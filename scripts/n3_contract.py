#!/usr/bin/env python3
"""Pay N3 contracts safely: get a contract's address FROM THE CHAIN, and check the contract reacted after you paid it.

  n3_contract.py address     <rpc> <contract>          → prints the contract's N-address (stdout), name + hash (stderr)
  n3_contract.py is-contract <rpc> <address|hash>      → exit 0 if a contract is deployed there, 1 if it's a plain account
  n3_contract.py check-event <rpc> <txid> <contract> [Event] [--to A] [--from A] [--amount I] [--confirm N]
                             [--wait S] [--no-backups] [--trust-node]
                                                       → exit 0 if the tx HALTed and <contract> emitted [Event]
                                                         (any event if none named); 1 if not; 2 if the tx FAULTed;
                                                         3 if the outcome is UNKNOWN (no node reachable, the tx not
                                                         found on any node within --wait, default 90 s, or two nodes
                                                         disagree)

Before crediting a deposit, the event name isn't enough: any transfer of the token has a Transfer event. Name the
recipient and the amount, and ask two nodes:
  check-event <rpc1>,<rpc2> <txid> <token hash> Transfer --to <your address> --amount <raw integer> --confirm 2
--to, --from and --amount match one single Transfer event of <contract> (amount exact, in the token's smallest unit).
--confirm N needs the same answer from N nodes of different operators (told apart by domain: mainnet1 and mainnet2
.neo.coz.io count as one). The matching events are listed on stderr with their number in the tx (from 0) and the payer.
The check says the transfer happened. It doesn't say WHOSE deposit it is, or that you haven't credited it already:
  - txids are public. If users hand in a txid, a stranger can hand in somebody else's. Tie the payment to the customer:
    a deposit address per customer, an order id your contract stores with the payment, or --from with an address the
    customer has proved is theirs by signing in.
  - credit each txid + event number once, not each txid: one tx can hold several deposits.

<rpc> may be several URLs separated by commas. The script also tries the known public nodes of the same network
(checked by its magic; TestNet and MainNet lists below) unless --no-backups is given, and retries until --wait runs
out: a public node can refuse connections for minutes (rpc.t5.n3.nspcc.ru did on 2026-12-09, G181).
On MainNet and TestNet a node's answer is used only once the state validators have confirmed the tx's block on that
node (getstateheight: validatedrootindex >= the tx's height, and not far behind its own root). A node not upgraded
for a hardfork, upgraded too late, or running a build that computes differently (G209) has the right block hashes but
can report FAULT for a tx that succeeded and HALT for one that failed (G207); its validated index stops at the block
where its state left the state validators'. A node with no StateService, or whose validated index never reaches the
tx's block within --wait, isn't used: exit 3. --trust-node skips the state check; use it only for your own node on a
chain without state validators.
Exit 3 never means "the payment failed". Don't send it again: re-run check-event later or look the txid up on an
explorer. A tx that isn't in a block by its ValidUntilBlock never will be; only then is it safe to send a new one.

<contract> = 0x… hash (display order), 40 hex chars, N… address, a native contract name (GasToken, NeoToken, …) or a
contract id. The node's `getcontractstate` decides: nothing is converted by hand or read from `neo-go util convert`
output (its "BE"/"LE" lines are both plausible-looking addresses; on 2026-12-07 the BE one cost 0.9 TestNet GAS, G141).
If the input names no contract but its byte-reversed form does, it says so and exits 1.

Why check-event: a NEP-17 transfer to a plain account always HALTs, so "HALT" doesn't mean the contract got paid.
A contract that accepts payments runs onNEP17Payment and usually emits its own event (NeoFS: Deposit, an auction: Bid).

Stdlib only. Tests: scripts/tests/test_n3_contract.py (offline, recorded TestNet replies; --live hits TestNet).
"""
import base64, hashlib, ipaddress, itertools, json, sys, time, urllib.error, urllib.parse, urllib.request

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
ADDRESS_VERSION = 0x35
_ids = itertools.count(1)  # fresh id per request (G70)

# Known public nodes by network magic (checked 2026-12-09: getversion, getapplicationlog, getrawmempool; G181).
BACKUPS = {
    894710606: ["https://n3seed1.ngd.network:20332", "https://n3seed2.ngd.network:20332", "https://testnet1.neo.coz.io:443",
                "https://testnet2.neo.coz.io:443", "https://rpc.t5.n3.nspcc.ru:20331", "http://seed1t5.neo.org:20332"],   # TestNet T5
    860833102: ["https://mainnet1.neo.coz.io:443", "https://mainnet2.neo.coz.io:443",
                "https://rpc10.n3.nspcc.ru:10331", "https://n3seed1.ngd.network:10332", "https://n3seed2.ngd.network:10332",
                "http://seed1.neo.org:10332"],   # MainNet: all passed check_huyao_live.py after Huyao, 2026-12-25 (G207); NeoGo and C# builds (G209)
}
# Hardfork heights (neo-cli v3.11.3 configs). A node past the height that doesn't list the fork computes wrong results.
FORKS = {860833102: ("Huyao", 15_990_000), 894710606: ("Huyao", 21_560_000)}
NET_ERRORS = (urllib.error.URLError, OSError, ValueError)   # refused, timeout, TLS, HTTP 5xx, a non-JSON reply


class Fail(Exception):
    def __init__(self, msg, code=1):
        super().__init__(msg); self.code = code


def rpc(url, method, params):
    req = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params}).encode(),
                                 {"content-type": "application/json", "user-agent": "neo-kb-check"})  # G15
    with urllib.request.urlopen(req, timeout=20) as r:
        d = json.load(r)
    if "error" in d:
        raise Fail(f"{method}: {d['error'].get('message')} ({d['error'].get('code')})", 3)
    return d["result"]


def _b58(b):
    n, s = int.from_bytes(b, "big"), ""
    while n:
        n, r = divmod(n, 58); s = B58[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s


def hash_to_address(h):
    """0x display-order hash → N-address (the stored bytes are the reverse of the display form, G12)."""
    raw = bytes.fromhex(h.removeprefix("0x"))[::-1]
    p = bytes([ADDRESS_VERSION]) + raw
    return _b58(p + hashlib.sha256(hashlib.sha256(p).digest()).digest()[:4])


def address_to_hash(a):
    n = 0
    for c in a:
        if c not in B58: raise Fail(f"not an N3 address: {a!r}")
        n = n * 58 + B58.index(c)
    b = n.to_bytes(25, "big")
    if b[0] != ADDRESS_VERSION or hashlib.sha256(hashlib.sha256(b[:21]).digest()).digest()[:4] != b[21:]:
        raise Fail(f"not an N3 address (bad version or checksum): {a!r}")
    return "0x" + b[1:21][::-1].hex()


def _norm(x):
    x = str(x).strip()
    if x.startswith("N") and len(x) == 34: return address_to_hash(x)
    h = x.lower().removeprefix("0x")
    if len(h) == 40 and all(c in "0123456789abcdef" for c in h): return "0x" + h
    return x  # native name or id: the node resolves it


def _reverse(h): return "0x" + bytes.fromhex(h[2:])[::-1].hex()


def contract_state(url, contract):
    """getcontractstate via the node; Fail(1) with a byte-order hint when only the reversed hash is a contract."""
    key = _norm(contract)
    try:
        return rpc(url, "getcontractstate", [key])
    except Fail as e:
        if e.code != 3: raise
        hint = ""
        if key.startswith("0x") and len(key) == 42:
            try:
                other = rpc(url, "getcontractstate", [_reverse(key)])
                hint = (f"\n  but its byte-reversed hash {other['hash']} IS the contract {other['manifest']['name']} "
                        f"(address {hash_to_address(other['hash'])}): you have the stored byte order (G141). Don't send to {contract}.")
            except Fail:
                pass
        raise Fail(f"{contract}: no contract deployed there ({e}).{hint}", 1)


def contract_address(url, contract):
    st = contract_state(url, contract)
    return hash_to_address(st["hash"]), st


def operator(url):
    """Who runs a node, as far as its URL tells: the last two labels of the host name; host:port for an IP or a bare name."""
    p = urllib.parse.urlsplit(url); host = (p.hostname or url).rstrip(".")
    try: ipaddress.ip_address(host); named = False
    except ValueError: named = "." in host
    return ".".join(host.split(".")[-2:]) if named else f"{host}:{p.port or ''}"


class Nodes:
    """The given URLs (comma-separated) first; when they fail, the known public nodes of the same network (BACKUPS),
    each added only after its own getversion reports the magic of a given node (or TestNet's, if none answered)."""
    def __init__(self, rpcs, backups=True):
        self.urls = list(dict.fromkeys(u.strip().rstrip("/") for u in rpcs.split(",") if u.strip()))
        self.backups, self.extended = backups, False

    def extend(self):
        if self.extended or not self.backups: return False
        self.extended, magic = True, None
        for u in self.urls:
            try: magic = rpc(u, "getversion", [])["protocol"]["network"]; break
            except (Fail, *NET_ERRORS): continue
        added = []
        for u in BACKUPS.get(magic if magic is not None else 894710606, []):
            if u in self.urls: continue
            try:
                if rpc(u, "getversion", [])["protocol"]["network"] == (magic or 894710606): added.append(u)
            except (Fail, *NET_ERRORS): continue
        if added:
            print(f"n3_contract: also trying {', '.join(added)}"
                  + ("" if magic else " (no given node answered; assuming TestNet, pass --no-backups if it isn't)"), file=sys.stderr)
        self.urls += added
        return bool(added)


UNKNOWN = ("The payment's outcome is UNKNOWN, not failed. Don't send it again: re-run check-event later (e.g. --wait 300, "
           "another RPC) or look the txid up on an explorer. Only once the chain is past the tx's ValidUntilBlock and no "
           "node has it is it safe to send a new one.")


MAX_UNVALIDATED = 20   # blocks a node's latest state-validator-signed root may trail its own; more = its state stopped matching


def behind_fork(url, height=None, trust=False):
    """Why this node's results can't be used ("" if they can). On MainNet/TestNet: its chain is past a hardfork it
    doesn't list (G207), or its state isn't confirmed by the state validators: `getstateheight` → validatedrootindex
    below `height` (the tx's block) or far behind its own localrootindex. A node stores the state validators' signed
    root only when it equals its own (C# StateService StateStore.OnNewStateRoot, NeoGo stateroot AddStateRoot), so
    once its state differs (not upgraded, upgraded late, or a build that prices differently, G209) its validated index
    stops. This doesn't depend on which build any reference node runs. trust=True skips the state check, for your own
    node on a chain without state validators."""
    try: v = rpc(url, "getversion", [])
    except Fail as e: return "" if trust else f"no getversion, can't tell its hardforks: {e}"
    net = v["protocol"]["network"]
    name, at = FORKS.get(net, (None, None))
    if name is None: return ""                 # a private chain: no known fork height, no state validators
    try: count = rpc(url, "getblockcount", [])
    except Fail as e: return "" if trust else f"no getblockcount, can't tell if it's past {name}: {e}"
    if count > at and not any(h["name"].removeprefix("HF_") == name for h in v["protocol"].get("hardforks", [])):
        return f"{v['useragent']} doesn't know {name}, active since block {at}"
    if trust: return ""
    try: st = rpc(url, "getstateheight", [])
    except Fail as e: return f"no getstateheight (StateService), can't check its state against the state validators': {e}"
    local, valid = st.get("localrootindex"), st.get("validatedrootindex")
    if not isinstance(local, int) or not isinstance(valid, int):
        return "no validated state root yet, can't check its state against the state validators'"
    if height is not None and valid < height:
        return f"the state validators haven't confirmed block {height} on this node yet (validated up to {valid})"
    if local - valid > MAX_UNVALIDATED:
        return (f"its state stopped matching the state validators' after block {valid} (own root at {local}): "
                "not upgraded, upgraded late without a resync, or a build that computes differently (G207, G209)")
    return ""


def first_up(nodes, fn):
    """fn(url) on the first node that answers; network errors move on to the next node (and then the backups)."""
    errs, last = [], None
    while True:
        for u in nodes.urls:
            if u in errs: continue
            try: return fn(u)
            except NET_ERRORS as e: errs.append(u); last = e
        if not nodes.extend():
            raise Fail(f"no RPC answered ({', '.join(nodes.urls)}; last error: {last})", 3)


def _transfer(n):
    """(from, to, amount) of a NEP-17/NEP-11 Transfer notification: 0x hashes (None = mint/burn) and an int; None if it isn't one."""
    v = n.get("state", {}).get("value") if isinstance(n.get("state"), dict) else None
    if n.get("eventname") != "Transfer" or not isinstance(v, list) or len(v) < 3: return None
    def acct(x):
        if not isinstance(x, dict) or x.get("type") not in ("ByteString", "Buffer"): return None
        b = base64.b64decode(x.get("value") or "")
        return "0x" + b[::-1].hex() if len(b) == 20 else None
    if not isinstance(v[2], dict): return None
    try: amount = (int(v[2]["value"]) if v[2]["type"] == "Integer"
                   else int.from_bytes(base64.b64decode(v[2]["value"]), "little", signed=True))
    except (KeyError, TypeError, ValueError): return None
    return acct(v[0]), acct(v[1]), amount


def judge(log, want, event, to, sender, amount):
    """→ (exit code, matching event names, why not, the matching events in words) for one node's application log."""
    if not log.get("executions"): raise Fail("its application log lists no executions", 3)   # no verdict, so not "no event"
    ex = log["executions"][0]
    if ex["vmstate"] != "HALT":
        return 2, [], f"{ex['vmstate']} {ex.get('exception') or ''} (a FAULTed tx moves no tokens; only its fees are spent)", []
    notes = ex.get("notifications", [])
    mine = [(i, n) for i, n in enumerate(notes) if n["contract"].lower() == want and (not event or n["eventname"] == event)]
    name = lambda h: hash_to_address(h) if h else "null"
    if to or sender or amount is not None:
        moves = [(i, *t) for i, t in ((i, _transfer(n)) for i, n in mine) if t]
        hits = [f"event {i}: {n} from {name(f)} to {name(t)}" for i, f, t, n in moves
                if (not to or t == to) and (not sender or f == sender) and (amount is None or n == amount)]
        if hits: return 0, ["Transfer"], "", hits
        asked = " ".join(x for x in (f"of {amount}" if amount is not None else "", f"from {name(sender)}" if sender else "", f"to {name(to)}" if to else "") if x)
        return 1, [], (f"HALTed but {want} made no Transfer {asked} (its transfers: "
                       + ("; ".join(f"{n} from {name(f)} to {name(t)}" for _, f, t, n in moves) or "none") + "). Don't credit it."), []
    if mine: return 0, [n["eventname"] for _, n in mine], "", [f"event {i}: {n['eventname']}" for i, n in mine]
    seen = ", ".join(f"{n['eventname']} from {n['contract']}" for n in notes) or "none"
    return 1, [], (f"HALTed but {want} emitted {'no ' + event if event else 'no event'} (events: {seen}). "
                   "If you meant to pay that contract, the tokens went to a plain account instead."), []


def check_event(url, txid, contract, event=None, wait=90, backups=True, trust=False, to=None, sender=None, amount=None, confirm=1):
    nodes = Nodes(url, backups)
    if (to or sender or amount is not None) and event not in (None, "Transfer"):
        raise Fail("--to, --from and --amount match Transfer events: name Transfer (or no event)", 64)
    if not backups and len({operator(u) for u in nodes.urls}) < confirm:   # one operator's nodes aren't a second opinion
        raise Fail(f"--confirm {confirm} with --no-backups needs RPC URLs of {confirm} different operators (domains)", 64)
    parties = []
    for a in (to, sender):
        h = _norm(a) if a else None
        if h and not (h.startswith("0x") and len(h) == 42): raise Fail(f"not an address or script hash: {a!r}", 64)
        parties.append(h)
    try:
        want = first_up(nodes, lambda u: contract_state(u, contract))["hash"].lower()
    except Fail as e:
        if e.code == 3: raise Fail(f"{e}. {UNKNOWN}", 3)
        raise
    txid = "0x" + txid.lower().removeprefix("0x")
    deadline = time.time() + wait
    seen, pending, said = {}, False, {}      # said: node → its verdict, only from nodes whose state is confirmed
    while len(said) < confirm:
        for u in nodes.urls:
            if operator(u) in map(operator, said): continue
            try:
                found = rpc(u, "getapplicationlog", [txid])
                old = behind_fork(u, rpc(u, "gettransactionheight", [txid]), trust)
                if old: seen[u] = f"ignored, its result isn't confirmed ({old})"; continue
                said[u] = judge(found, want, event, *parties, amount); seen.pop(u, None)
                if len(said) == confirm: break
                continue
            except Fail as e: seen[u] = f"no usable result ({e})"
            except NET_ERRORS as e: seen[u] = f"unreachable ({e})"
            try: pending = pending or txid in rpc(u, "getrawmempool", [])
            except (Fail, *NET_ERRORS): pass
        if len(said) < confirm and not nodes.extend():
            if time.time() > deadline:
                where = "; ".join(f"{u}: {v}" for u, v in seen.items())
                state = (f"answered by {len(said)} of the {confirm} operators asked for" if said
                         else "found, but on no node whose state the state validators confirmed" if any(v.startswith("ignored") for v in seen.values())
                         else "in a node's mempool (still pending)" if pending else "not found on any node")
                raise Fail(f"{txid}: {state} after {wait:g} s ({where}). {UNKNOWN}", 3)
            time.sleep(3)
    if len({(c, tuple(m), tuple(d)) for c, m, _, d in said.values()}) > 1:
        raise Fail(f"{txid}: the nodes disagree (" + "; ".join(f"{u}: {'ok ' + ', '.join(d) if c == 0 else why}" for u, (c, _, why, d) in said.items())
                   + f"). {UNKNOWN}", 3)
    code, mine, why, hits = next(iter(said.values()))
    if code: raise Fail(f"{txid} {why}" if code == 1 else f"{txid}: {why}", code)
    print(f"n3_contract: matching in {txid}: {'; '.join(hits)}", file=sys.stderr)
    return mine


def main(argv):
    args, opt, flags, it = [], {}, set(), iter(argv)
    for a in it:
        if a in ("--wait", "--to", "--from", "--amount", "--confirm"): opt[a] = next(it, "")
        elif a in ("--no-backups", "--trust-node"): flags.add(a)
        elif a.startswith("--"): print(f"n3_contract: unknown option {a}", file=sys.stderr); return 64
        else: args.append(a)
    try:
        wait, confirm = float(opt.get("--wait", 90)), int(opt.get("--confirm", 1))
        amount = int(opt["--amount"]) if "--amount" in opt else None
        if confirm < 1 or (amount is not None and amount < 0) or "" in opt.values(): raise ValueError
    except ValueError:
        print("n3_contract: --wait needs seconds, --confirm a number of nodes, --amount a whole number in the token's smallest unit, "
              "--to/--from an address", file=sys.stderr); return 64
    backups = "--no-backups" not in flags
    if len(args) < 3: print(__doc__, file=sys.stderr); return 64
    cmd, url = args[0], args[1]
    try:
        if cmd == "address":
            addr, st = first_up(Nodes(url, backups), lambda u: contract_address(u, args[2]))
            print(f"{st['manifest']['name']} {st['hash']} (id {st['id']})", file=sys.stderr)
            print(addr)
        elif cmd == "is-contract":
            _, st = first_up(Nodes(url, backups), lambda u: contract_address(u, args[2]))
            print(f"contract {st['manifest']['name']} {st['hash']}")
        elif cmd == "check-event" and len(args) >= 4:
            mine = check_event(url, args[2], args[3], args[4] if len(args) > 4 else None, wait, backups, "--trust-node" in flags,
                               opt.get("--to"), opt.get("--from"), amount, confirm)
            print(f"ok: {', '.join(mine)}")
        else:
            print(__doc__, file=sys.stderr); return 64
        return 0
    except Fail as e:
        print(f"n3_contract: {e}", file=sys.stderr); return e.code
    except NET_ERRORS as e:
        print(f"n3_contract: RPC {url}: {e}", file=sys.stderr); return 3



if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
