# Read-only (2026-12-07): NeoFS contract on N3 TestNet/MainNet (version, listConfig), designated roles incl. P2PNotary,
# submitnotaryrequest on COZ, and a free invokefunction dry run of a NeoFS deposit from n3-account (address only, no wallet).

import json, urllib.request, base64
B58="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def a2h(a):
    n=0
    for c in a: n=n*58+B58.index(c)
    return "0x"+n.to_bytes(25,"big")[1:21][::-1].hex()
def rpc(url, m, p):
    r = urllib.request.urlopen(urllib.request.Request(url, json.dumps({"jsonrpc":"2.0","id":1,"method":m,"params":p}).encode(), {"content-type":"application/json","user-agent":"kb-probe/1"}), timeout=30)
    return json.load(r)
def item(x):
    t=x["type"]; v=x.get("value")
    if t=="ByteString":
        b=base64.b64decode(v)
        try: s=b.decode(); return s if s.isprintable() else b.hex()
        except: return b.hex()
    if t=="Integer": return int(v)
    if t in("Array","Struct"): return [item(y) for y in v]
    if t=="Map": return {str(item(k["key"])):item(k["value"]) for k in v}
    return v
GAS="0xd2a4cff31913016155e38e474a2c06d08be276cf"; ROLES="0x49cf4e5378ffcd4dec034fd98a174c5491e395e2"
import os, sys
N3T=os.environ.get("N3_ACCOUNT") or sys.exit("set N3_ACCOUNT to a TestNet address holding > 1 GAS (read only)")
for net,url,h in [("TestNet","https://testnet1.neo.coz.io:443","0x3c3f4b84773ef0141576e48c3ff60e5078235891"),("MainNet","https://mainnet1.neo.coz.io:443","0x2cafa46838e8b564468ebd868dcafdd99dce6221")]:
    print("==",net)
    for m in ("version","listConfig"):
        r=rpc(url,"invokefunction",[h,m,[]])["result"]; print(" ",m,r["state"],item(r["stack"][0]) if r["stack"] else r.get("exception"))
    height=rpc(url,"getblockcount",[])["result"]
    for role,name in [(32,"P2PNotary"),(8,"Oracle"),(16,"NeoFSAlphabet"),(4,"StateValidator")]:
        r=rpc(url,"invokefunction",[ROLES,"getDesignatedByRole",[{"type":"Integer","value":role},{"type":"Integer","value":height}]])["result"]
        print(f"  role {role} {name}: {len(item(r['stack'][0])) if r['state']=='HALT' else r['exception']}")
    r=rpc(url,"submitnotaryrequest",[""]) ; print("  submitnotaryrequest:", r.get("error",{}).get("message","ok")[:90])
    if net=="TestNet":
        for amt in (100000000, 50000000, 1):
            r=rpc(url,"invokefunction",[GAS,"transfer",[{"type":"Hash160","value":a2h(N3T)},{"type":"Hash160","value":h},{"type":"Integer","value":amt},{"type":"Any"}],[{"account":a2h(N3T),"scopes":"CalledByEntry"}]])["result"]
            ev=[(n["eventname"],item(n["state"])) for n in r.get("notifications",[])]
            print(f"  dry-run deposit {amt/1e8} GAS as n3-account: {r['state']} gas {int(r['gasconsumed'])/1e8} {r.get('exception') or ''} events {[e[0] for e in ev]}")
            for e in ev:
                if e[0]=="Deposit": print("    Deposit", e[1])
