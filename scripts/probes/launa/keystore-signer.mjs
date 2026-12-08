// An x402 EVM client signer backed by a Foundry keystore: `cast wallet sign --data` signs EIP-712 typed data.
// This code never sees the key or the password, only the password file's path
// ($NEOX_PASSWORD_DIR/<name>, default ~/.foundry/password-files/<name>; cast prompts if it doesn't exist).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export function keystoreSigner(name, { onSign } = {}) {
  const pw = `${process.env.NEOX_PASSWORD_DIR ?? `${homedir()}/.foundry/password-files`}/${name}`;
  const flags = ["--account", name, ...(existsSync(pw) ? ["--password-file", pw] : [])];
  const cast = (args) => execFileSync("cast", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  const address = cast(["wallet", "address", ...flags]);
  return {
    address,
    async signTypedData(td) {
      onSign?.(td);
      // cast wants the full EIP-712 JSON including the EIP712Domain type.
      const domainFields = [["name", "string"], ["version", "string"], ["chainId", "uint256"], ["verifyingContract", "address"], ["salt", "bytes32"]]
        .filter(([k]) => td.domain[k] !== undefined).map(([n, type]) => ({ name: n, type }));
      const json = JSON.stringify({ ...td, types: { EIP712Domain: domainFields, ...td.types } }, (_, v) => (typeof v === "bigint" ? v.toString() : v));
      const dir = mkdtempSync(join(tmpdir(), "x402sig-"));
      try {
        const f = join(dir, "typed.json");
        writeFileSync(f, json, { mode: 0o600 });
        return cast(["wallet", "sign", "--data", "--from-file", f, ...flags]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
  };
}
