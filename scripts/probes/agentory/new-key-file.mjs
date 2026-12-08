// Writes a fresh throwaway EVM key to a new file (mode 600) and prints only its address. For Agentory projects'
// PRIVATE_KEY_FILE: the CLI doesn't save a generated key for Neo X (G170). Never reuse a main wallet here (G171).
//   cd <agent project> && node <this file> .agent-key     (uses the project's viem)
// Refuses to overwrite an existing file. The key is never printed; add the file to the project's .gitignore.
import { createRequire } from "node:module";
import { openSync, writeSync, closeSync } from "node:fs";
import { join, resolve } from "node:path";
const file = resolve(process.argv[2] ?? ".agent-key");
const require = createRequire(join(process.cwd(), "package.json"));
const { generatePrivateKey, privateKeyToAccount } = require("viem/accounts");
const key = generatePrivateKey();
const fd = openSync(file, "wx", 0o600);   // fails if the file exists
writeSync(fd, key + "\n"); closeSync(fd);
console.log(privateKeyToAccount(key).address);
