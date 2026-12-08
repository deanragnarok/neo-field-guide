// Probe: two Meshline accounts (your own throwaway N3 accounts A and B) exchange a contact request and
// encrypted direct messages through a relay found in the MainNet MeshlineRegistry. Each account keeps one
// device: its store and device-secret key stay in <workdir>/a and <workdir>/b, so keep that folder between
// runs (a new folder is a new device, and an account holds at most 8, G166). Prints each account's device
// list size and whether this run reused its device. Reads the chain only; sends no transactions.
// Usage: MESHLINE_WALLET_A=<a.yml> MESHLINE_WALLET_B=<b.yml> node chat.mjs <workdir> [--devices]
//   MESHLINE_WALLET_A/B: neo-go --wallet-config files (Path + Password). Read here only; never printed.
//   --devices: only set up both accounts (reusing their devices) and print the device lists.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { join } from 'node:path';
import { MeshlineClient, RelayClientPool, NetworkContext, RpcRelayRegistry, systemClock } from '@meshline/sdk';
import { signerFromWalletConfig } from './wallet-config.mjs';

// Workaround (SDK 0.1.0-alpha.8 and main 05cba0f): MeshlineClient's authorization watch asks for a
// delay of (expiry - now) ms, but systemClock.delay refuses > 60 000 ms, so start() fails. Split long waits.
const longDelayClock = { ...systemClock, async delay(ms, signal) {
  if (process.env.NO_CLOCK_FIX) return systemClock.delay(ms, signal);
  while (ms > 60000) { await systemClock.delay(60000, signal); ms -= 60000; }
  return systemClock.delay(ms, signal);
} };
import { NodeSqliteStore } from '@meshline/storage-node';
import { createNodeRelayFetch, createNodeSocketFactory } from '@meshline/transport-node';

const CONTEXT = process.env.MESHLINE_NETWORK ?? 'neo:860833102:0x5979ba79431672a38a18a32cdc48fd7317818b70';
const RPC = process.env.MESHLINE_RPC ?? 'https://mainnet1.neo.coz.io:443';
const work = process.argv[2];
const devicesOnly = process.argv.includes('--devices');
if (!work || !process.env.MESHLINE_WALLET_A || !process.env.MESHLINE_WALLET_B) {
  console.error('usage: MESHLINE_WALLET_A=<a.yml> MESHLINE_WALLET_B=<b.yml> node chat.mjs <workdir> [--devices]'); process.exit(2);
}
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// Device-secret protection: AES-256-GCM with a per-profile random key kept in the work folder
// (protects the SDK's device keys at rest; not a wallet key). Purpose bound as AAD.
async function fileProtector(path) {
  let key;
  if (existsSync(path)) key = await readFile(path);
  else { key = randomBytes(32); await writeFile(path, key, { mode: 0o600 }); }
  return {
    async protect(plain, purpose) {
      const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(purpose));
      const ct = Buffer.concat([c.update(plain), c.final()]);
      return new Uint8Array(Buffer.concat([iv, c.getAuthTag(), ct]));
    },
    async unprotect(data, purpose) {
      const b = Buffer.from(data); const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAAD(Buffer.from(purpose)); d.setAuthTag(b.subarray(12, 28));
      return new Uint8Array(Buffer.concat([d.update(b.subarray(28)), d.final()]));
    },
  };
}

async function open(name, walletConfig, dir) {
  const context = NetworkContext.parse(CONTEXT);
  const fetch = createNodeRelayFetch();
  const registry = new RpcRelayRegistry({ context, rpcUrl: RPC });
  const signer = await signerFromWalletConfig(walletConfig, context);
  const accountId = signer.accountId;
  await mkdir(join(work, dir), { recursive: true, mode: 0o700 });
  const store = new NodeSqliteStore(join(work, dir, 'meshline.db'));
  const pool = new RelayClientPool({ context, accountId, fetch, socketFactory: createNodeSocketFactory() }, registry);
  const secretProtector = await fileProtector(join(work, dir, 'device-protect.key'));
  const client = new MeshlineClient({ context, accountId, registry, secretProtector, accountSigner: signer, store, relayClients: pool, clock: longDelayClock });
  await store.migrate();
  await client.initialize();
  return { name, client, accountId, async dispose() { for (const r of [client, pool, store]) { try { await r.dispose(); } catch (e) { log(name, 'dispose', e.message); } } signer.dispose(); } };
}

function waitFor(emitter, event, pred, ms, what) {
  return new Promise((res, rej) => {
    const timer = setTimeout(() => { off(); rej(new Error(`timeout ${ms} ms waiting for ${what}`)); }, ms);
    const off = emitter.on(event, (v) => { try { if (pred(v)) { clearTimeout(timer); off(); res(v); } } catch (e) { clearTimeout(timer); off(); rej(e); } });
  });
}

const a = await open('alice', process.env.MESHLINE_WALLET_A, 'a');
const b = await open('bob', process.env.MESHLINE_WALLET_B, 'b');
const devId = (c) => Buffer.from(c.signingPublicKey).toString('hex').slice(0, 12);
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failed++; };
try {
  log('alice', a.accountId); log('bob', b.accountId);
  for (const p of [a, b]) {
    const before = p.client.deviceManager.local;
    const t = Date.now();
    await p.client.establishAccount();
    log(p.name, 'established in', Date.now() - t, 'ms');
    const own = devId(p.client.deviceManager.certificate);
    const list = (await p.client.deviceManager.refreshDeviceState())?.certificates ?? [];
    const others = list.map(devId).filter((d) => d !== own);
    console.log(`DEVICES ${p.name}: ${list.length} on the relay; this one ${own} ${before ? 'reused' : 'NEW'}${others.length ? '; others ' + others.join(' ') : ''}`);
    if (devicesOnly) continue;
    await p.client.start();
  }
  if (devicesOnly) throw Object.assign(new Error('done'), { devicesOnly: true });
  check(true, 'both accounts established on a registry relay and started');

  // Contact exchange (skipped if already contacts from an earlier run).
  const existing = await a.client.messageManager.getContact(b.accountId);
  if (!existing || existing.state !== 'active') {
    const reqSeen = waitFor(a.client.messageManager, 'contactRequestChanged', (c) => c.accountId === b.accountId && c.direction === 'incoming', 120000, 'incoming request at alice');
    const invite = await a.client.messageManager.createInvite(Math.floor(Date.now() / 1000) + 3600);
    log('invite created (bytes of JSON):', JSON.stringify(invite).length);
    await b.client.messageManager.addContact(invite);
    await reqSeen; log('alice sees bob\'s request');
    await a.client.messageManager.acceptContactRequest(b.accountId);
    await new Promise((r) => setTimeout(r, 3000));
  } else log('already contacts:', JSON.stringify(existing).slice(0, 200));
  log('alice contact', JSON.stringify(await a.client.messageManager.getContact(b.accountId)).slice(0, 300));
  log('bob contact', JSON.stringify(await b.client.messageManager.getContact(a.accountId)).slice(0, 300));

  // Direct messages both ways.
  for (const [from, to, text] of [[a, b, `hello bob ${new Date().toISOString()}`], [b, a, `hi alice ${new Date().toISOString()}`]]) {
    const got = waitFor(to.client.messageManager, 'messageReceived', (list) => list.some((m) => JSON.stringify(m).includes(text)), 120000, `${to.name} receives`);
    const t = Date.now();
    const q = await from.client.messageManager.sendMessage(to.accountId, { body: { contentType: 'text/plain', text } });
    const st = await from.client.messageManager.waitForSendStatus(q.messageId, 'targetAccepted');
    log(from.name, '->', to.name, 'status', JSON.stringify(st).slice(0, 160), Date.now() - t, 'ms');
    const list = await got;
    const m = list.find((x) => JSON.stringify(x).includes(text));
    log(to.name, 'received after', Date.now() - t, 'ms:', JSON.stringify(m).slice(0, 400));
    check(true, `${from.name} -> ${to.name} delivered and decrypted`);
  }
} catch (e) {
  if (!e.devicesOnly) { console.log(e.stack); check(false, `${e.name}: ${e.message}${e.reason ? ' reason=' + e.reason : ''}`); }
} finally {
  await a.dispose(); await b.dispose();
}
process.exit(failed ? 1 : 0);
