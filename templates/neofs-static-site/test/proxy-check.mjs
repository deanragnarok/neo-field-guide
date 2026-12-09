// Runs proxy.mjs against a deployed site and checks it in headless Chromium.
//   GATEWAY=https://rest.t5.fs.neo.org CID=<container> node proxy-check.mjs [--build <id>]
import { checkSite } from "./check.mjs";
const { server } = await import("../proxy.mjs");
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const root = `http://127.0.0.1:${server.address().port}/`;
const build = process.argv[3];
let failed = 0;
const check = (c, m) => { console.log(`  ${c ? "✅" : "❌"} ${m}`); if (!c) failed++; };
console.log(`== proxy ${root} → ${process.env.GATEWAY}, container ${process.env.CID}`);
failed += await checkSite(root + "index.html", { build });
const home = await fetch(root);
const body = await home.text();
check(home.status === 200 && home.headers.get("content-type").startsWith("text/html") && (!build || body.includes(`content="${build}"`)), `/ → index.html (${home.status})`);
check(/max-age=\d+/.test(home.headers.get("cache-control") ?? ""), `Cache-Control added: ${home.headers.get("cache-control")}`);
const miss = await fetch(root + "no/such/page.html");
const missBody = await miss.text();
check(miss.status === 404 && miss.headers.get("content-type").startsWith("text/html") && missBody.includes("Page not found"), `missing page → 404 with the site's 404.html (${miss.status} ${miss.headers.get("content-type")})`);
const put = await fetch(root + "index.html", { method: "PUT", body: "x" });
check(put.status === 405, `PUT → ${put.status}`);
server.close();
console.log(failed ? `FAIL (${failed})` : "PASS");
process.exit(failed ? 1 : 0);
