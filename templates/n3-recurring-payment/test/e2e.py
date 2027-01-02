#!/usr/bin/env python3
"""End to end on a local private chain (scripts/verify_recurring_payment.sh starts it). Every case checks the recipient's balance.
  e2e.py <rpc> <wallet config> <payer address> <hash of a contract that accepts tokens only in a test run>"""
import json, os, pathlib, subprocess, sys, tempfile, time

HERE = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parent))
import pay   # noqa: E402

RPC, WALLET, ME, TWO_FACED = sys.argv[1:5]
CRYPTOLIB = "0x726cb6e0cd8628a1350a611384688911ab75f51b"     # a contract without onNEP17Payment
NET = pay.http_rpc(RPC, "getversion", [])["protocol"]["network"]
assert NET not in pay.PUBLIC, "private chain only"
DIR = pathlib.Path(tempfile.mkdtemp(prefix="recurring-")); FAULT = DIR / "fault"
TODAY = pay.dt.datetime.now(pay.UTC).date()
failed = 0; READY = "ready"


def check(ok, what, extra=""):
    global failed
    print(f"  {'✅' if ok else '❌'} {what}" + ("" if ok else f"\n{extra}")); failed += not ok


def b58(le):
    b = b"\x35" + le; b += pay.hashlib.sha256(pay.hashlib.sha256(b).digest()).digest()[:4]
    n, s = int.from_bytes(b, "big"), ""
    while n: n, i = divmod(n, 58); s = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[i] + s
    return s


def balance(a): return int(pay.http_rpc(RPC, "invokefunction", [pay.GAS, "balanceOf", [{"type": "Hash160", "value": pay.shown(pay.address_hash(a))}]])["stack"][0]["value"])


class Case:
    """A new recipient (an address nobody has a key for) and its own config."""
    n = 0
    def __init__(self, to=None, top=None, **p):
        Case.n += 1; self.id = f"case{Case.n}"; self.to = to or b58(bytes([Case.n]) * 20)
        self.cfg = DIR / f"{self.id}.json"
        self.cfg.write_text(json.dumps({"network": NET, "rpc": [RPC], "minNodes": 1, "from": ME, "walletConfig": WALLET, "neoGo": str(HERE / "faulty-neo-go.sh"),
            "validBlocks": 10, "waitSeconds": 90, "payments": [{"id": self.id, "to": self.to, "amount": "1.5", "every": "day", "start": str(TODAY), **p}], **(top or {})}))
        self.state = DIR / f"{self.id}.state.json"
    def cmd(self, *a): return [sys.executable, str(HERE.parent / "pay.py"), str(self.cfg), *a]
    env = {**os.environ, "FAULT_FILE": str(FAULT)}
    def run(self, *a):
        if a == (READY,):       # as if --init had been run a while ago: no waiting
            self.state.write_text(json.dumps({"network": NET, "from": ME, "since": str(TODAY), "quietUntil": 0, "schedules": {}, "payments": {}})); a = ()
        r = subprocess.run(self.cmd(*a), capture_output=True, text=True, env=self.env, timeout=240); self.out = r.stdout + r.stderr; return r.returncode
    def got(self): return balance(self.to) / 1e8
    def attempts(self): return json.loads(self.state.read_text())["payments"][self.id][str(TODAY)]["attempts"]


c = Case()
check(c.run() == 2 and "--init" in c.out, "no state file: refuses to start without --init", c.out)
check(c.run("--dry-run") == 0 and "would pay" in c.out and c.got() == 0 and not c.state.exists(), "dry run: priced, nothing sent, no state file", c.out)
check(c.run("--init") == 0 and "waiting for block" in c.out and c.got() == 1.5, "first run waits for old transactions to expire, then pays 1.5 GAS", c.out)
fee = c.attempts()[0]["fee"]
check(c.run() == 0 and c.got() == 1.5, f"second run pays nothing (fee of the payment: {fee} GAS)", c.out)
c.state.unlink()
check(c.run("--init") == 0 and "found on chain" in c.out and c.got() == 1.5 and "waiting for block" not in c.out, "state file lost, --init: found on chain by its reference, not paid again", c.out)

for mode, what in (("die-before-sign", "killed before signing"), ("die-after-sign", "killed after signing, before the signed file was kept"), ("die-after-send", "killed right after sending")):
    c = Case(); FAULT.write_text(mode); rc = c.run(READY); tx = c.attempts()[0]["txid"]
    rc2 = c.run(); a = c.attempts()
    check(rc == -9 and rc2 == 0 and c.got() == 1.5 and len(a) == 1 and a[0]["txid"] == tx, f"{what}: next run finishes the same transaction, paid once", c.out)

c = Case(); FAULT.write_text("die-after-send"); c.run(READY); c.state.unlink()
rc = c.run("--init")
check(rc == 0 and "found on chain" in c.out and c.got() == 1.5, "killed after sending and the state file lost: not paid again", c.out)
# The worst case: the signed transaction is with somebody else (a node we don't ask) when the state file is lost.
c = Case(top={"waitSeconds": 1}); FAULT.write_text("never-sent"); c.run(READY); tx = c.attempts()[0]["txid"]; FAULT.unlink()
signed = DIR / f"{c.id}.state.tx" / f"{tx}.signed.json"; c.state.unlink()
c.cfg.write_text(c.cfg.read_text().replace('"waitSeconds": 1', '"waitSeconds": 90'))
p1 = subprocess.Popen(c.cmd("--init"), env=c.env, stdout=subprocess.PIPE, text=True); time.sleep(1.5)
r = subprocess.run(["neo-go", "util", "sendtx", "-r", RPC, str(signed)], capture_output=True, text=True); out = p1.communicate()[0]
check(r.returncode == 0 and p1.returncode == 0 and "waiting for block" in out and "found on chain" in out and c.got() == 1.5, "state file lost while another node still holds the transaction, which is mined during the wait: paid once", out + r.stderr)
c = Case(); FAULT.write_text("lost-answer")
check(c.run(READY) == 0 and c.got() == 1.5 and len(c.attempts()) == 1, "sent, but neo-go reports an error: recognised as paid", c.out)

c = Case(top={"waitSeconds": 2}); FAULT.write_text("never-sent")
check(c.run(READY) == 3 and c.got() == 0, "no node takes it: exit 3, unknown", c.out)
first = c.attempts()[0]
while pay.http_rpc(RPC, "getblockcount", []) <= first["validUntilBlock"]: time.sleep(0.5)
FAULT.unlink(); c.cfg.write_text(c.cfg.read_text().replace('"waitSeconds": 2', '"waitSeconds": 90'))
rc = c.run(); a = c.attempts()
check(rc == 0 and c.got() == 1.5 and [x["state"] for x in a] == ["gone", "paid"], "its lifetime is over: a new transaction, paid once", c.out)
signed = DIR / f"{c.id}.state.tx" / f"{first['txid']}.signed.json"
r = subprocess.run(["neo-go", "util", "sendtx", "-r", RPC, str(signed)], capture_output=True, text=True); time.sleep(2)
check(r.returncode != 0 and c.got() == 1.5, f"the old one sent by hand afterwards is refused ({(r.stderr.strip().splitlines() or ['?'])[-1][:90]})")

c = Case(); FAULT.write_text("slow-sign")
p1 = subprocess.Popen(c.cmd("--init"), env=c.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(2)
rc = c.run(); p1.wait(); FAULT.unlink(missing_ok=True)
check(rc == 3 and "another run" in c.out and p1.returncode == 0 and c.got() == 1.5, "two runs at once: the second stops, paid once", c.out)

c = Case(to=b58(bytes.fromhex(CRYPTOLIB[2:])[::-1]))
check(c.run(READY) == 1 and "Nothing was sent" in c.out and not json.loads(c.state.read_text())["payments"].get(c.id), "the recipient contract refuses tokens: exit 1, nothing sent", c.out)
c = Case(to=b58(bytes.fromhex(TWO_FACED[2:])[::-1]))
check(c.run(READY) == 1 and "FAULTed" in c.out and c.got() == 0, "the recipient accepts in the test run and FAULTs in the block (G214): exit 1", c.out)
check(c.run() == 1 and len(c.attempts()) == 1, "the next run doesn't try again by itself", c.out)
check(c.run("--retry", c.id) == 1 and len(c.attempts()) == 2 and c.got() == 0, "--retry: one more transaction", c.out)
check(c.run("--retry", c.id, "--dry-run") == 2 and len(c.attempts()) == 2, "--retry with --dry-run is refused", c.out)
s = json.loads(c.state.read_text()); rec = s["payments"][c.id][str(TODAY)]; good = json.loads((DIR / "case1.state.json").read_text())["payments"]["case1"][str(TODAY)]["txid"]
rec["attempts"][-1]["txid"] = good; c.state.write_text(json.dumps(s))
check(c.run("--retry", c.id) == 2 and "no retry" in c.out, "--retry asks the chain: refused when the transaction went through", c.out)
c = Case(amount="999999999"); check(c.run(READY) == 1 and "Nothing was sent" in c.out, "not enough balance: exit 1, nothing sent", c.out)
c = Case(top={"maxFee": "0.0001"}); check(c.run(READY) == 1 and "above maxFee" in c.out and c.got() == 0, "fee above maxFee: exit 1, nothing sent", c.out)
c = Case(top={"rpc": ["http://127.0.0.1:1"]}); check(c.run(READY) == 3 and c.got() == 0, "node down: exit 3, nothing sent", c.out)
c = Case(amount="0.000000001"); check(c.run(READY) == 2 and c.got() == 0, "more decimals than the token has: exit 2, nothing sent", c.out)
c = Case(start=str(TODAY - pay.dt.timedelta(days=3))); c.run(READY)
check(c.got() == 1.5 and "NOT PAID" not in c.out, "start in the past: only the current period is paid", c.out)
s = json.loads(c.state.read_text()); s["since"] = str(TODAY - pay.dt.timedelta(days=2)); c.state.write_text(json.dumps(s))
check(c.run() == 1 and c.out.count("NOT PAID") == 1 and c.got() == 1.5, "periods without a run: exit 1, not paid", c.out)
days = [str(TODAY - pay.dt.timedelta(days=k)) for k in (2, 1)]
check(c.run("--skip", c.id, days[0]) == 1 and c.run("--skip", c.id, days[1]) == 0 and c.run() == 0 and c.got() == 1.5, "--skip for each: exit 0 again", c.out)
check(c.run("--skip", c.id, str(TODAY)) == 2, "--skip of a paid period is refused", c.out)
c.cfg.write_text(c.cfg.read_text().replace('"every": "day"', '"every": "week"'))
check(c.run() == 1 and "was changed" in c.out and c.got() == 1.5, "every changed under the same id: exit 1, nothing paid", c.out)
c.state.unlink(); check(c.run("--init") == 1 and "schedule" in c.out and c.got() == 1.5, "the same with the state file lost: found on chain, nothing paid", c.out)
print("E2E: ALL PASSED" if not failed else f"E2E: {failed} FAILED"); sys.exit(bool(failed))
