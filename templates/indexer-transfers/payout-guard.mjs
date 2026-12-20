// Call this in your payout code before every send. Fails closed: payouts stop when an alert is open AND when the
// watcher can't be reached, isn't watching, is behind, or hasn't stored a block lately (dead, stuck, RPC down).
//   const why = await payoutsBlocked(["http://10.0.0.5:8080/status"], { from: payingAddress });   // one URL per asset feed
//   if (why) throw new Error(`payouts stopped: ${why}`);
// `from`: refuse to pay from an account that isn't on the watch list (add new accounts to --watch-file first).
// The watcher only knows stored blocks, so it can't stop a burst: sends made before the first one is indexed all hear
// "allowed". Keep your own limit on amount and number of sends per window in the payout code, counted when you send.
// Command line: node payout-guard.mjs [--from <address>] <status url>…   exit 0 = allowed, 1 = stopped (reason printed)
import { pathToFileURL } from "node:url";

export async function payoutsBlocked(urls, { from = null, maxAgeS = 60, maxLag = 20, timeoutMs = 5000 } = {}) {
  if (!urls?.length) return "no watcher configured";
  for (const url of urls) {
    let s;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return `${url}: HTTP ${r.status}`;
      s = await r.json();
    } catch (e) { return `${url}: watcher unreachable (${e.message})`; }
    if (!s?.watch) return `${url}: not watching any account`;
    if (s.watch.stop !== false) return `${url}: ${s.watch.listError ? `watch list broken (${s.watch.listError})` : "outflow alert open"}`;
    if (!(s.lag <= maxLag) || s.lag == null) return `${url}: watcher is ${s.lag} blocks behind`;
    if (from) {
      let w; try { w = await (await fetch(new URL(`/watched?address=${encodeURIComponent(from)}`, url), { signal: AbortSignal.timeout(timeoutMs) })).json(); } catch { /* refused below */ }
      if (w?.watched !== true) return `${url}: ${from} is not on the watch list`;
    }
    const age = (Date.now() - Date.parse(s.lastCommit)) / 1000;
    if (!(age <= maxAgeS)) return `${url}: no new block stored for ${Number.isFinite(age) ? Math.round(age) + " s" : "an unknown time"}`;
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), i = args.indexOf("--from"), from = i >= 0 ? args.splice(i, 2)[1] ?? "" : null;
  const why = from === "" ? "--from needs an address" : await payoutsBlocked(args, { from });
  console.log(why ? `STOPPED ${why}` : "payouts allowed"); process.exitCode = why ? 1 : 0;
}
