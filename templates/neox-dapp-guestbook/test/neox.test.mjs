// Unit tests for web/neox.js (no dependencies): node --test neox.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAINS, resolveConfig, toHexChainId, parseChainId, addChainParams, isUnknownChain, isUserRejection, neoxFees,
  parseGas, formatGas, checkMessage, utf8Length, describeRevert, getLogsChunked, GWEI,
} from "../web/neox.js";

const C = "0x" + "ab".repeat(20);

test("built-in chains: ids, names, RPC order", () => {
  assert.equal(CHAINS[12227332].rpcs[0], "https://neoxt4seed1.ngd.network");
  assert.equal(CHAINS[47763].rpcs.length, 3);
  assert.equal(toHexChainId(12227332), "0xba9304");
  assert.equal(toHexChainId(47763), "0xba93");
  assert.equal(parseChainId("0xba9304"), 12227332);
  assert.equal(parseChainId(47763n), 47763);
  assert.equal(parseChainId("31337"), 31337);
});

test("resolveConfig: built-in chain, rpc override, custom chain, bad input", () => {
  const t4 = resolveConfig({ chainId: 12227332, contract: C, deployBlock: 5 });
  assert.equal(t4.chain.name, "Neo X Testnet T4");
  assert.equal(t4.deployBlock, 5n);
  assert.equal(t4.logChunk, 100000n);
  const o = resolveConfig({ chainId: 47763, contract: C, rpcs: ["http://x"] });
  assert.deepEqual(o.chain.rpcs, ["http://x"]);
  const a = resolveConfig({ chainId: 31337, contract: C, chain: { name: "Anvil", rpcs: ["http://127.0.0.1:8545"] } });
  assert.equal(a.chain.explorer, "");
  assert.throws(() => resolveConfig({ chainId: 1, contract: C }), /not built in/);
  assert.throws(() => resolveConfig({ chainId: 47763, contract: "0x12" }), /contract/);
  assert.throws(() => resolveConfig({ chainId: "x", contract: C }), /chainId/);
});

test("addChainParams: EIP-3085 shape with GAS as the native coin", () => {
  assert.deepEqual(addChainParams(CHAINS[12227332]), {
    chainId: "0xba9304", chainName: "Neo X Testnet T4",
    nativeCurrency: { name: "GAS", symbol: "GAS", decimals: 18 },
    rpcUrls: ["https://neoxt4seed1.ngd.network", "https://neoxt4seed2.ngd.network"],
    blockExplorerUrls: ["https://xt4scan.ngd.network"],
  });
  assert.equal(addChainParams({ id: 31337, name: "Anvil", rpcs: ["http://l"], explorer: "" }).blockExplorerUrls, undefined);
});

test("wallet error codes: 4902 (also nested), 4001 (also wrapped by viem)", () => {
  assert.ok(isUnknownChain({ code: 4902 }));
  assert.ok(isUnknownChain({ code: -32603, data: { originalError: { code: 4902 } } }));
  assert.ok(!isUnknownChain({ code: 4001 }));
  assert.ok(isUserRejection({ code: 4001 }));
  assert.ok(isUserRejection({ name: "UserRejectedRequestError", cause: { code: 4001 } }));
  assert.ok(isUserRejection({ message: "User denied transaction signature." }));
  assert.ok(!isUserRejection({ code: -32000, message: "execution reverted" }));
});

test("neoxFees: floors at 20 gwei tip and 2×20 + tip cap; follows higher values", () => {
  assert.deepEqual(neoxFees({}), { maxPriorityFeePerGas: 20n * GWEI, maxFeePerGas: 60n * GWEI });
  assert.deepEqual(neoxFees({ baseFeePerGas: 1n, suggestedTip: 1n }), { maxPriorityFeePerGas: 20n * GWEI, maxFeePerGas: 60n * GWEI });
  assert.deepEqual(neoxFees({ baseFeePerGas: 25n * GWEI, suggestedTip: 30n * GWEI }), { maxPriorityFeePerGas: 30n * GWEI, maxFeePerGas: 80n * GWEI });
  const f = neoxFees({ baseFeePerGas: 20n * GWEI, suggestedTip: 20n * GWEI });
  assert.ok(f.maxFeePerGas >= 40n * GWEI && f.maxPriorityFeePerGas >= 20n * GWEI);   // G7
});

test("parseGas / formatGas: 18 decimals, BigInt exact", () => {
  assert.equal(parseGas("0.001"), 10n ** 15n);
  assert.equal(parseGas("1"), 10n ** 18n);
  assert.equal(parseGas(" 2.5 "), 25n * 10n ** 17n);
  assert.equal(parseGas("0.000000000000000001"), 1n);
  assert.throws(() => parseGas("0.0000000000000000001"), /18 decimals/);
  for (const bad of ["", "-1", "1e3", "1,5", "abc", ".5"]) assert.throws(() => parseGas(bad), /amount/);
  assert.equal(formatGas(10n ** 15n), "0.001");
  assert.equal(formatGas(123456789n * 10n ** 12n), "123.456789");
  assert.equal(formatGas(1n), "0.000001");
  assert.equal(formatGas(0n), "0");
  assert.equal(formatGas(10n ** 15n, 18), "0.001");
  assert.equal(formatGas(2_412_340n * 40n * GWEI, 8), "0.0964936");
});

test("checkMessage: UTF-8 bytes, not characters", () => {
  assert.equal(utf8Length("👋"), 4);
  assert.equal(utf8Length("é"), 2);
  assert.equal(checkMessage(""), "Write a message.");
  assert.equal(checkMessage("a".repeat(280)), null);
  assert.match(checkMessage("a".repeat(281)), /281 bytes/);
  assert.match(checkMessage("👋".repeat(71)), /284 bytes/);          // 71 characters, 284 bytes
  assert.equal(checkMessage("👋".repeat(70)), null);
});

test("describeRevert: custom errors in words", () => {
  assert.equal(describeRevert("TipTooSmall", [10n ** 15n, 10n ** 16n]), "Tip too small: sent 0.001 GAS, the minimum is now 0.01 GAS.");
  assert.match(describeRevert("NotOwner", ["0xabc"]), /Only the owner/);
  assert.match(describeRevert("MessageTooLong", [300n, 280n]), /300 bytes/);
  assert.equal(describeRevert("Other", [1n]), "Reverted: Other(1)");
  assert.equal(describeRevert(undefined), "Reverted.");
});

test("getLogsChunked: newest first, chunks, limit, halving on range errors", async () => {
  const logs = Array.from({ length: 30 }, (_, i) => ({ b: BigInt(i * 10) }));   // blocks 0..290
  const calls = [];
  const fetch = (cap) => async (a, b) => {
    calls.push([a, b]);
    if (cap && b - a + 1n > cap) throw new Error(`query exceeds max block range ${cap}`);
    return logs.filter((l) => l.b >= a && l.b <= b);
  };
  let r = await getLogsChunked(fetch(0n), 0n, 299n, { size: 1000n });
  assert.equal(r.logs.length, 30); assert.equal(r.logs[0].b, 290n); assert.equal(r.calls, 1);
  calls.length = 0;
  r = await getLogsChunked(fetch(0n), 0n, 299n, { size: 100n });
  assert.deepEqual(calls, [[200n, 299n], [100n, 199n], [0n, 99n]]);
  assert.deepEqual(r.logs.map((l) => l.b).slice(0, 3), [290n, 280n, 270n]);
  r = await getLogsChunked(fetch(0n), 0n, 299n, { size: 100n, limit: 5 });
  assert.equal(r.logs.length, 5); assert.equal(r.calls, 1);
  r = await getLogsChunked(fetch(40n), 0n, 299n, { size: 1000n, minSize: 10n });   // 1000 → 500 → 250 → 125 → 62 → 31
  assert.equal(r.logs.length, 30); assert.equal(r.chunk, 31n);
  assert.deepEqual(r.logs.map((l) => l.b), logs.map((l) => l.b).reverse());
  r = await getLogsChunked(fetch(0n), 100n, 199n, { size: 7n });                   // range bounds respected
  assert.deepEqual(r.logs.map((l) => l.b), [190n, 180n, 170n, 160n, 150n, 140n, 130n, 120n, 110n, 100n]);
  await assert.rejects(getLogsChunked(fetch(5n), 0n, 299n, { size: 100n, minSize: 10n }), /max block range 5/);
});

// ---------- WalletConnect ----------
import { wcChains } from "../web/walletconnect.js";

test("wcChains: the page's chain first, the other Neo X network next, RPCs from the page's list", () => {
  const t4 = resolveConfig({ chainId: 12227332, contract: C }).chain;
  assert.deepEqual(wcChains(t4), { optionalChains: [12227332, 47763],
    rpcMap: { 12227332: "https://neoxt4seed1.ngd.network", 47763: "https://mainnet-1.rpc.banelabs.org" } });
  const main = resolveConfig({ chainId: 47763, contract: C, rpcs: ["https://my.node"] }).chain;
  assert.deepEqual(wcChains(main).optionalChains, [47763, 12227332]);
  assert.equal(wcChains(main).rpcMap[47763], "https://my.node");
  const anvil = resolveConfig({ chainId: 31337, contract: C, chain: { name: "Anvil", rpcs: ["http://127.0.0.1:8545"] } }).chain;
  assert.deepEqual(wcChains(anvil), { optionalChains: [31337], rpcMap: { 31337: "http://127.0.0.1:8545" } });
});

test("a WalletConnect session proposal turned down (5000) is a user rejection", () => {
  assert.ok(isUserRejection({ code: 5000, message: "User rejected." }));
  assert.ok(isUserRejection({ code: 4001, message: "User rejected the request." }));
  assert.ok(!isUserRejection({ code: 4902, message: "Unrecognized chain ID" }));
});
