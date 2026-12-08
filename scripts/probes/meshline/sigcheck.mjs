// Which wallet signing formats does Meshline accept? Signs with your throwaway account A via the SDK's
// Nep6AccountSigner (key stays inside the SDK), then checks with the SDK's verifyAccount. Offline.
// Usage: MESHLINE_WALLET_A=<a.yml> node sigcheck.mjs   (neo-go --wallet-config file: Path + Password)
import { createHash, randomBytes } from 'node:crypto';
import { NetworkContext, verifyAccount, matchesAccount } from '@meshline/sdk';
import { signerFromWalletConfig } from './wallet-config.mjs';
const ctx = NetworkContext.parse('neo:860833102:0x5979ba79431672a38a18a32cdc48fd7317818b70');
const s = await signerFromWalletConfig(process.env.MESHLINE_WALLET_A, ctx);
const input = new TextEncoder().encode('{"$context":"neo:860833102:0x5979ba79431672a38a18a32cdc48fd7317818b70","$type":"probe","n":1}');
const varint = (n) => n < 0xfd ? Buffer.from([n]) : Buffer.from([0xfd, n & 255, n >> 8]);
const legacy = (msg, salt) => { const m = Buffer.concat([Buffer.from(salt ?? ''), Buffer.from(msg)]); return Buffer.concat([Buffer.from('010001f0', 'hex'), varint(m.length), m, Buffer.from('0000', 'hex')]); };
const salt = randomBytes(16).toString('hex');
const v2 = (msg) => { // NeoLine signMessageV2: tx-like envelope, sign magic(LE4) || sha256(envelope)
  const body = Buffer.concat([Buffer.from('000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000', 'hex'), varint(msg.length), Buffer.from(msg), Buffer.from('0000', 'hex')]);
  const magic = Buffer.alloc(4); magic.writeUInt32LE(860833102); return Buffer.concat([magic, createHash('sha256').update(body).digest()]); };
const cases = {
  'raw bytes (NEP-21 signMessage + isBase64Encoded, NeoLine V3)': input,
  'legacy NeoLine signMessage (salted 010001f0 envelope)': legacy(input, salt),
  'legacy signMessageWithoutSalt (010001f0 envelope)': legacy(input),
  'signMessageV2 (network magic + sha256 of tx-like envelope)': v2(input),
};
console.log('publicKey matches account:', matchesAccount(s.accountId, s.publicKey));
for (const [name, bytes] of Object.entries(cases)) {
  const sig = await s.sign(new Uint8Array(bytes));
  console.log(verifyAccount(input, sig, s.publicKey) ? 'ACCEPTED' : 'REJECTED', '-', name, `(sig ${sig.length} bytes)`);
}
s.dispose();
