// Open an N3 account from a neo-go --wallet-config file (YAML: `Path:` to a NEP-6 wallet, `Password:`), so
// the password is passed only as a file path. Uses the wallet's first account. Never prints the password,
// and errors never quote the file's values.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { Nep6AccountSigner } from '@meshline/sdk';

function value(yaml, key, file) {
  const m = yaml.match(new RegExp(`^${key}:[ \\t]*(.*?)[ \\t]*$`, 'mi'));
  if (!m || !m[1]) throw new Error(`${file}: no ${key} line`);
  const v = m[1];
  if (v.startsWith('"')) { try { return JSON.parse(v); } catch { throw new Error(`${file}: ${key} is not a valid quoted string`); } }
  if (v.startsWith("'")) return v.slice(1, -1).replaceAll("''", "'");
  return v;
}

export async function signerFromWalletConfig(file, context) {
  const yaml = await readFile(file, 'utf8');
  let path = value(yaml, 'Path', file).replace(/^~(?=\/)/, homedir());
  path = resolve(dirname(file), path);
  try {
    return await Nep6AccountSigner.fromJson(await readFile(path, 'utf8'), value(yaml, 'Password', file), { context });
  } catch (e) {
    throw new Error(`${file}: can't open the account (${e.name}; wrong password or not a NEP-6 wallet?)`);
  }
}
