// Open an N3 account from a neo-go --wallet-config file (YAML: `Path:` to a NEP-6 wallet, `Password:`) for the
// Meshline tests. This reads the unlock file's Password and decrypts the key into this Node process (the SDK's
// Nep6AccountSigner), so it is the one named exception to SKILL.md's headless-test rule, and only for it:
//   - accounts made for Meshline tests only, never funded: it refuses an account that holds GAS or NEO on N3 MainNet
//     or more than dust (0.001 GAS) on TestNet (native balanceOf, checked before the key is opened);
//   - message signing only (Meshline sends no transactions);
//   - the unlock file is passed by path (MESHLINE_WALLET_A/B), never copied; no key in page code, logs or committed files.
// Never point it at a wallet that pays for anything. Uses the wallet's first account. Never prints the password,
// and errors never quote the file's values.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { Nep6AccountSigner } from '@meshline/sdk';

const NODES = {   // several per network, tried in order (G181); MainNet: only nodes that pass check_huyao_live.py (G207)
  MainNet: ['https://mainnet1.neo.coz.io:443', 'https://mainnet2.neo.coz.io:443', 'https://rpc10.n3.nspcc.ru:10331', 'https://n3seed1.ngd.network:10332'],
  TestNet: ['https://n3seed1.ngd.network:20332', 'https://rpc.t5.n3.nspcc.ru:20331', 'https://testnet1.neo.coz.io:443'],
};
// Native tokens by hash: never by symbol or name, and never from getnep17balances, which on NeoGo MainNet nodes lists
// fake "GAS" tokens for every address (G185).
const GAS = '0xd2a4cff31913016155e38e474a2c06d08be276cf';
const NEO = '0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5';
const TESTNET_DUST = 100000n;   // 0.001 GAS
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function value(yaml, key, file) {
  const m = yaml.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'mi'));
  if (!m || !m[1]) throw new Error(`${file}: no ${key} line`);
  const v = m[1];
  if (v.startsWith('"')) { try { return JSON.parse(v); } catch { throw new Error(`${file}: ${key} is not a valid quoted string`); } }
  if (v.startsWith("'")) return v.slice(1, -1).replaceAll("''", "'");
  return v;
}

/** N3 address → 0x script hash (display order). The checksum isn't checked: the address comes from the wallet file. */
function addressHash(address) {
  let n = 0n;
  for (const c of address) { const d = B58.indexOf(c); if (d < 0) throw new Error('not an N3 address'); n = n * 58n + BigInt(d); }
  const hex = n.toString(16).padStart(50, '0');            // version (1) + hash (20) + checksum (4) bytes
  return '0x' + hex.slice(2, 42).match(/../g).reverse().join('');
}

async function balanceOf(net, token, hash) {
  for (const url of NODES[net]) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'neo-dev-kb' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'invokefunction', params: [token, 'balanceOf', [{ type: 'Hash160', value: hash }]] }),
        signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      if (j.result?.state === 'HALT') return BigInt(j.result.stack[0].value);
    } catch { /* next node */ }
  }
  throw new Error(`can't read ${net} balances from any node; not opening the account`);
}

/** Refuse unless the account is unfunded: no GAS or NEO on MainNet, at most dust GAS and no NEO on TestNet. */
export async function assertUnfunded(address) {
  const h = addressHash(address);
  if (await balanceOf('MainNet', GAS, h) > 0n || await balanceOf('MainNet', NEO, h) > 0n)
    throw new Error(`${address} holds GAS or NEO on N3 MainNet: these tests only use unfunded accounts (SKILL.md)`);
  if (await balanceOf('TestNet', GAS, h) > TESTNET_DUST || await balanceOf('TestNet', NEO, h) > 0n)
    throw new Error(`${address} holds more than dust on N3 TestNet: these tests only use unfunded accounts (SKILL.md)`);
}

export async function signerFromWalletConfig(file, context) {
  const yaml = await readFile(file, 'utf8');
  let path = value(yaml, 'Path', file).replace(/^~(?=\/)/, homedir());
  path = resolve(dirname(file), path);
  const wallet = await readFile(path, 'utf8');
  let address;
  try { address = JSON.parse(wallet).accounts[0].address; } catch { throw new Error(`${file}: Path is not a NEP-6 wallet`); }
  await assertUnfunded(address);
  try {
    return await Nep6AccountSigner.fromJson(wallet, value(yaml, 'Password', file), { context });
  } catch (e) {
    throw new Error(`${file}: can't open the account (${e.name}; wrong password or not a NEP-6 wallet?)`);
  }
}
