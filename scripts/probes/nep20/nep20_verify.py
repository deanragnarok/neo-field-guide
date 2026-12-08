#!/usr/bin/env python3
"""Server-side check of a NEP-20 "Sign in with Neo" response (reference code).

What a wallet signs (NEP-20, PR neo-project/proposals#134, branch `authentication-scheme`;
same layout as NeoLine >= 5.9.7, `cross-runtime/neo3-sign-data.ts`):

    uint64_le(nonce) || uint32_le(response timestamp) || uint32_le(network magic)
      || UInt160(script hash, serialised order = the 20 bytes inside the address)
      || VarString(action) || VarString(domain)

signed with ECDSA secp256r1 over SHA-256 of those bytes; `signature` is base64 of r||s (64 bytes).
`action` and `domain` are not in the response: take them from the challenge you stored.

Self-test: `python3 -I nep20_verify.py` checks NeoLine's published test vector
(`src/app/popup/_lib/neo3-sign-data.spec.ts`; its key is the P-256 generator point, i.e. private key 1,
a public test key). Needs the `cryptography` package. Read 2026-12-07 from source; not yet run
against a live wallet (see knowledge/concepts/n3-dapp-wallets.md, NEP-20 section).
"""
import base64
import hashlib
import sys
import time

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
ADDRESS_VERSION = 0x35  # N3 addresses start with "N"


def b58decode_check(s: str) -> bytes:
    n = 0
    for c in s:
        n = n * 58 + B58.index(c)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    raw = b"\x00" * (len(s) - len(s.lstrip("1"))) + raw
    data, check = raw[:-4], raw[-4:]
    if hashlib.sha256(hashlib.sha256(data).digest()).digest()[:4] != check:
        raise ValueError("bad address checksum")
    return data


def b58encode_check(data: bytes) -> str:
    data += hashlib.sha256(hashlib.sha256(data).digest()).digest()[:4]
    n = int.from_bytes(data, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = B58[r] + out
    return "1" * (len(data) - len(data.lstrip(b"\x00"))) + out


def script_hash_of_pubkey(pubkey: bytes) -> bytes:
    """UInt160 in serialised order: RIPEMD160(SHA256(single-sig verification script))."""
    # PUSHDATA1 33 <pubkey> SYSCALL System.Crypto.CheckSig
    script = b"\x0c\x21" + pubkey + b"\x41\x56\xe7\xb3\x27"
    return hashlib.new("ripemd160", hashlib.sha256(script).digest()).digest()


def address_of_pubkey(pubkey: bytes) -> str:
    return b58encode_check(bytes([ADDRESS_VERSION]) + script_hash_of_pubkey(pubkey))


def var_string(s: str) -> bytes:
    b = s.encode("utf-8")
    n = len(b)
    if n < 0xFD:
        prefix = bytes([n])
    elif n <= 0xFFFF:
        prefix = b"\xfd" + n.to_bytes(2, "little")
    elif n <= 0xFFFFFFFF:
        prefix = b"\xfe" + n.to_bytes(4, "little")
    else:
        prefix = b"\xff" + n.to_bytes(8, "little")
    return prefix + b


def sign_data(nonce: str, timestamp: int, network: int, address: str, action: str, domain: str) -> bytes:
    payload = b58decode_check(address)
    if len(payload) != 21 or payload[0] != ADDRESS_VERSION:
        raise ValueError("not an N3 address")
    return (
        int(nonce).to_bytes(8, "little")  # nonce is a decimal string: keep all 64 bits
        + int(timestamp).to_bytes(4, "little")
        + int(network).to_bytes(4, "little")
        + payload[1:]  # serialised UInt160 (reverse of the 0x… display form)
        + var_string(action)
        + var_string(domain)
    )


def verify_response(challenge: dict, response: dict, now: int | None = None, max_skew: int = 300) -> None:
    """Raise ValueError unless `response` answers `challenge` (the challenge you issued and stored).

    You must also: look the challenge up by nonce, refuse unknown/expired/used nonces, and
    delete it after one use (NEP-20: 5 min expiry; NEP-33: single use).
    """
    now = int(time.time()) if now is None else now
    if response.get("algorithm") not in challenge["allowed_algorithms"] or response["algorithm"] != "ECDSA-P256":
        raise ValueError("algorithm not allowed")
    if str(response["nonce"]) != str(challenge["nonce"]):
        raise ValueError("nonce mismatch")
    if response["network"] not in challenge["networks"]:
        raise ValueError("network not offered in the challenge")
    if abs(now - int(response["timestamp"])) > max_skew:
        raise ValueError("response timestamp outside the allowed window")
    pubkey = bytes.fromhex(response["pubkey"])
    if len(pubkey) != 33 or address_of_pubkey(pubkey) != response["address"]:
        raise ValueError("pubkey does not belong to address")
    data = sign_data(challenge["nonce"], response["timestamp"], response["network"],
                     response["address"], challenge["action"], challenge["domain"])
    sig = base64.b64decode(response["signature"], validate=True)
    if len(sig) != 64:
        raise ValueError("signature must be 64 bytes r||s")
    der = encode_dss_signature(int.from_bytes(sig[:32], "big"), int.from_bytes(sig[32:], "big"))
    key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pubkey)
    try:
        key.verify(der, data, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        raise ValueError("bad signature") from None


def _self_test() -> None:
    # NeoLine v5.9.10 src/app/popup/_lib/neo3-sign-data.spec.ts ("acceptance vector")
    v = dict(nonce="1234567890123456789", timestamp=1710000001, network=894710606,
             address="NVHt5YtAnadMwntAVAJLUy36M2nLYKHUeK", action="Authentication",
             domain="test.nexo.example")
    pub = "036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"
    expected = ("1581e97df41022118187ec654e33543566de052617e55519358c3885e049e3d3e07efe7e"
                "0e41757468656e7469636174696f6e11746573742e6e65786f2e6578616d706c65")
    sig = "SQulFepdhnVtCN5tebiE0/lMHPESOyCo9noxrmBDi+Nbw6WURIR3WfnPKo6I/2r7QXeV8numITL7RJUCuG3XJA=="
    checks = []
    data = sign_data(**v)
    checks.append(("sign data bytes", data.hex() == expected))
    checks.append(("sha256", hashlib.sha256(data).hexdigest()
                   == "3927aa5ab9853d8fa8209b1b47749661d6a1aff481b57aefafbc30b2e6c99ec7"))
    checks.append(("pubkey -> address", address_of_pubkey(bytes.fromhex(pub)) == v["address"]))
    checks.append(("display hash", script_hash_of_pubkey(bytes.fromhex(pub))[::-1].hex()
                   == "7efe7ee0d3e349e085388c351955e5172605de66"))
    challenge = dict(action=v["action"], allowed_algorithms=["ECDSA-P256"], domain=v["domain"],
                     networks=[894710606], nonce=v["nonce"])
    response = dict(algorithm="ECDSA-P256", network=v["network"], pubkey=pub, address=v["address"],
                    nonce=v["nonce"], timestamp=v["timestamp"], signature=sig)
    try:
        verify_response(challenge, response, now=v["timestamp"])
        checks.append(("signature verifies", True))
    except ValueError as e:
        checks.append((f"signature verifies ({e})", False))

    def refused(**changes) -> bool:
        c, r = dict(challenge), dict(response)
        for k, val in changes.items():
            (c if k in ("domain", "action") else r)[k] = val
        try:
            verify_response(c, r, now=v["timestamp"])
            return False
        except ValueError:
            return True

    checks.append(("other domain refused", refused(domain="evil.example")))
    checks.append(("other timestamp refused", refused(timestamp=v["timestamp"] + 1)))
    checks.append(("network not offered refused", refused(network=860833102)))
    checks.append(("other address refused", refused(address="NeE74mYMVjMmF7pCo78ohvT9G8j8qTiVxU")))
    # Pre-5.9.7 NeoLine layout: network || nonce || timestamp || display-order hash, no action/domain
    old = (v["network"].to_bytes(4, "little") + int(v["nonce"]).to_bytes(8, "little")
           + v["timestamp"].to_bytes(4, "little") + bytes.fromhex("7efe7ee0d3e349e085388c351955e5172605de66"))
    checks.append(("old layout differs", old != data))
    ok = all(p for _, p in checks)
    for name, p in checks:
        print(("PASS " if p else "FAIL ") + name)
    print(f"{sum(p for _, p in checks)}/{len(checks)} passed")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    _self_test()
