// Writes ../web/walletconnect.local.json ({ "projectId": … }) for the page, from $WALLETCONNECT_PROJECT_ID
// or ~/.config/neo-dev-kb/walletconnect-project-id. The file is git-ignored: the ID isn't secret but is
// tied to one Reown account, so each user/project brings their own (cloud.reown.com → create project).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const file = path.join(os.homedir(), ".config", "neo-dev-kb", "walletconnect-project-id");
const id = (process.env.WALLETCONNECT_PROJECT_ID ?? (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "")).trim();
if (!/^[0-9a-f]{32}$/i.test(id)) {
  console.error(`No WalletConnect project ID: set WALLETCONNECT_PROJECT_ID or write it to ${file} (32 hex characters).`);
  process.exit(1);
}
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "walletconnect.local.json");
fs.writeFileSync(out, JSON.stringify({ projectId: id }) + "\n");
console.log(`wrote ${path.relative(process.cwd(), out)}`);
