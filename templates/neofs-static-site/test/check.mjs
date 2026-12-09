// Checks the example site in headless Chromium, through a NeoFS REST gateway (or the local stand-in).
//   node check.mjs <index URL> [--build <id>] [--gone a.html,b.css] [--present c.html]
// <index URL> is what scripts/neofs_site_deploy.sh prints: <gateway>/v1/objects/<cid>/by_attribute/FilePath/index.html
// Checks: every request the pages make answers 200 with the right Content-Type; the stylesheet, image,
// favicon and script all take effect; the subfolder link and its ../ links work; a missing page gives 404;
// --build matches the deployed build id; --gone paths answer 404 and --present ones 200 (re-deploy).
import { chromium } from "playwright";

const WANT_TYPE = { html: "text/html", css: "text/css", js: "text/javascript", png: "image/png", svg: "image/svg+xml" };

export async function checkSite(indexUrl, { build, gone = [], present = [] } = {}) {
  let failed = 0;
  const pass = (m) => console.log(`  ✅ ${m}`);
  const fail = (m) => { console.log(`  ❌ ${m}`); failed++; };
  const check = (c, m, extra = "") => (c ? pass(m) : fail(extra ? `${m}: ${extra}` : m));
  const base = indexUrl.replace(/[^/]*$/, "");          // …/by_attribute/FilePath/
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const seen = [];
    page.on("response", (r) => seen.push({ url: r.url(), status: r.status(), type: r.headers()["content-type"] ?? "" }));
    const errors = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));

    const styled = () => page.evaluate(() => getComputedStyle(document.querySelector("header")).borderBottomColor);
    const imgOk = () => page.evaluate(() => { const i = document.querySelector("header img"); return i.complete && i.naturalWidth === 64; });

    // 1. Home page
    const r = await page.goto(indexUrl, { waitUntil: "networkidle" });
    check(r.status() === 200, "index.html 200", String(r.status()));
    check((await styled()) === "rgb(0, 168, 107)", "style.css applied (header border colour)", await styled());
    check(await imgOk(), "img/logo.png decoded (64 px wide)");
    check((await page.evaluate(() => document.documentElement.dataset.js)) === "ok", "app.js ran");
    if (build) check((await page.textContent("#build")) === build, `build is ${build}`, await page.textContent("#build"));
    const fav = await page.evaluate(async () => { const h = document.querySelector('link[rel=icon]').href; const x = await fetch(h); return [x.status, x.headers.get("content-type")]; });
    check(fav[0] === 200 && fav[1].startsWith("image/svg+xml"), "favicon 200 image/svg+xml", fav.join(" "));

    // 2. Subfolder page and back, by clicking the links
    await Promise.all([page.waitForURL(/docs\/guide\.html$/), page.click("#to-guide")]);
    await page.waitForLoadState("networkidle");
    check(page.url() === base + "docs/guide.html", "link to docs/guide.html", page.url());
    check((await styled()) === "rgb(0, 168, 107)", "guide: ../style.css applied");
    check(await imgOk(), "guide: ../img/logo.png decoded");
    await Promise.all([page.waitForURL(/index\.html$/), page.click("#to-home")]);
    check(page.url() === indexUrl, "guide: ../index.html link back home", page.url());

    // 3. Every response the pages got
    for (const s of seen) {
      const ext = new URL(s.url).pathname.split(".").pop();
      const want = WANT_TYPE[ext];
      check(s.status === 200 && (!want || s.type.startsWith(want)), `${s.url.slice(base.length) || s.url} ${s.status} ${s.type}`);
    }
    check(errors.length === 0, "no console errors", errors.join(" | "));

    // 4. Missing page: a link to it gives a 404
    const [miss] = await Promise.all([page.waitForNavigation(), page.click("#to-missing")]);
    check(miss.status() === 404, "missing.html → 404", `${miss.status()} ${miss.headers()["content-type"]}`);
    console.log(`     (404 body: ${(await page.textContent("body")).trim().slice(0, 80)})`);

    // 5. Re-deploy checks
    for (const p of gone) { const x = await page.request.get(base + p); check(x.status() === 404, `${p} gone (404)`, String(x.status())); }
    for (const p of present) { const x = await page.request.get(base + p); check(x.status() === 200, `${p} present (200)`, String(x.status())); }

    // 6. What the gateway does with a folder URL (information only; there's no index fallback)
    for (const p of ["", "docs/"]) { const x = await page.request.get(base + p); console.log(`     (GET …/FilePath/${p} → ${x.status()})`); }
  } finally {
    await browser.close();
  }
  return failed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [url, ...rest] = process.argv.slice(2);
  if (!url) { console.error("usage: node check.mjs <index URL> [--build id] [--gone a,b] [--present c]"); process.exit(2); }
  const opt = {};
  for (let i = 0; i < rest.length; i += 2) {
    const v = rest[i + 1];
    if (rest[i] === "--build") opt.build = v;
    else if (rest[i] === "--gone") opt.gone = v.split(",").filter(Boolean);
    else if (rest[i] === "--present") opt.present = v.split(",").filter(Boolean);
    else { console.error(`unknown option ${rest[i]}`); process.exit(2); }
  }
  console.log(`== ${url}`);
  const failed = await checkSite(url, opt);
  console.log(failed ? `FAIL (${failed})` : "PASS");
  process.exit(failed ? 1 : 0);
}
