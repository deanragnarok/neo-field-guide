// Unit tests for web/neox.js (no dependencies): node --test neox.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAINS, resolveConfig, toHexChainId, parseChainId, addChainParams, isUnknownChain, isUserRejection, neoxFees,
  parseGas, formatGas, describeRevert, getLogsChunked, GWEI, phase, CLOSING_SECONDS, formatLeft, paidTip, outbidTip,
  MAX_AUTO_TIP, stuffingCost, withMargin,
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


test("phase: only a block's time ends the round, not this device's clock", () => {
  const D = 1000; const at = (blockTime, now) => phase({ hasLeader: true, deadline: D, blockTime, now });
  assert.equal(phase({ hasLeader: false, deadline: 0, blockTime: 5, now: 5 }), "empty");
  assert.equal(at(500, 505), "open");
  assert.equal(at(950, D - CLOSING_SECONDS), "closing");
  assert.equal(at(D - 1, D + 500), "waiting");     // a stalled chain or a late stamp: a deposit can still get in
  assert.equal(at(D, D - 5), "over");              // stamped exactly at the deadline is enough, whatever this clock says
  assert.equal(at(D + 1, D + 1), "over");
});

test("formatLeft", () => {
  assert.equal(formatLeft(600), "10:00"); assert.equal(formatLeft(59.9), "0:59");
  assert.equal(formatLeft(-3), "0:00"); assert.equal(formatLeft(3661), "1:01:01");
});

test("outbidTip: bids over the transaction after which this one no longer fits", () => {
  const n = 20n * GWEI, mine = 60n;
  const tx = (tip, gas, hash) => ({ hash, gas, maxPriorityFeePerGas: tip * GWEI, maxFeePerGas: 1000n * GWEI });
  const block = (gasUsed, transactions) => ({ gasLimit: 1000n, gasUsed, baseFeePerGas: 20n * GWEI, transactions });
  const bid = (b, used) => { const r = outbidTip(b, n, mine, used); return [r.tip / GWEI, r.raised, r.short]; };
  assert.deepEqual(bid(block(290n, [tx(90n, 290n)])), [20n, false, false]);                      // room left
  assert.deepEqual(bid(block(1000n, [tx(40n, 1000n)])), [50n, true, false]);
  // one tiny transaction at the lowest tip in the last gap must not pull the bid down
  assert.deepEqual(bid(block(1000n, [tx(20n, 21n), tx(300n, 979n)])), [375n, true, false]);
  assert.deepEqual(bid(block(1000n, [tx(300n, 500n), tx(20n, 500n)])), [25n, true, false]);      // half the block is cheap: outbid that half
  assert.deepEqual(bid(block(1000n, [tx(900n, 1000n)])), [500n, true, true]);                    // above the page's limit, and it says so
  assert.deepEqual(bid(block(1000n, [tx(450n, 1000n)])), [500n, true, false]);
  assert.deepEqual(bid(block(100n, [tx(90n, 990n, "0xa")]), new Map([["0xa", 100n]])), [20n, false, false]);   // used, not limit
  assert.deepEqual(bid(block(1000n, [])), [20n, false, false]);
  assert.equal(outbidTip(block(1000n, [tx(40n, 1000n)]), 60n * GWEI, mine).raised, false);
  assert.equal(MAX_AUTO_TIP, 500n * GWEI);
  const paid = (o) => paidTip(o, 20n * GWEI);
  assert.equal(paid({ maxPriorityFeePerGas: 50n * GWEI, maxFeePerGas: 60n * GWEI }), 40n * GWEI);  // the cap limits what is paid
  assert.equal(paid({ gasPrice: 45n * GWEI }), 25n * GWEI);
});

test("stuffingCost: MainNet figures for a 10-minute period", () => {
  const cost = stuffingCost({ gasLimit: 60_000_000n, baseFee: 20n * GWEI, period: 600, blockSeconds: 8.73 });
  assert.equal(formatGas(cost), "163.2");                         // 68 blocks × 2.4 GAS
  assert.equal(stuffingCost({ gasLimit: 1n, baseFee: 0n, period: 1, blockSeconds: 0 }), 20n * GWEI);
});

test("withMargin covers the 2,800 gas a same-second estimate can miss (G208)", () => {
  assert.ok(withMargin(30_000n) - 30_000n >= 2_800n);
});

test("describeRevert: every custom error has a sentence", () => {
  assert.match(describeRevert("DepositTooSmall", [10n ** 15n, 10n ** 16n]), /0\.001 GAS, the minimum is 0\.01 GAS/);
  assert.match(describeRevert("WrongRound", [1n, 2n]), /Round 1 is over.*round 2 is on/);
  for (const [n, a] of [["RoundOver", [1n, 2n]], ["NotOver", [2n, 1n]], ["NoDeposits"], ["NothingOwed"], ["ZeroAddress"], ["TransferFailed"]])
    assert.doesNotMatch(describeRevert(n, a), /^Reverted/);
  assert.equal(describeRevert("Other", [1]), "Reverted: Other(1)");
});
