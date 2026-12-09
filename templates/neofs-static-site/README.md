# Template: static website on NeoFS

A small multi-page site to deploy to a NeoFS container and serve through the REST gateway, with a headless Chromium checker and a reverse proxy for your own domain. Recipe: `recipes/neofs-static-site.md`. Deploy script: `scripts/neofs_site_deploy.sh`.

**Status:** ✅ 2026-12-09: `npm test` passes offline; deployed to NeoFS TestNet and checked through `rest.t5.fs.neo.org` with `scripts/verify_neofs_site.sh` (Node 24.22.3, Playwright 1.65.2, `neofs-cli` v0.59.0). Live: <https://rest.t5.fs.neo.org/v1/objects/2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6/by_attribute/FilePath/index.html>

```
site/                 the website: put your own files here
  index.html          links style.css, app.js, img/, docs/guide.html and a missing page
  style.css  app.js   (app.js copies <meta name="site-build"> into the footer, so a check sees it ran)
  img/logo.png  img/favicon.svg
  docs/guide.html     a subfolder page with ../ links
  404.html            used by proxy.mjs (the gateway's own 404 is JSON)
proxy.mjs             reverse proxy for your own domain: / → index.html, 404.html, Cache-Control, GET/HEAD only
Caddyfile             own domain with Caddy alone (TLS, index pages, plain 404, Cache-Control); G179
test/check.mjs        headless Chromium checks against any deployed URL
test/local.mjs        npm test: the same checks against a local stand-in for the gateway
test/proxy-check.mjs  the checks through proxy.mjs against a real deploy
```

## Use
```bash
# deploy (owner's wallet unlock file by path; see the recipe for the container)
scripts/neofs_site_deploy.sh --cid <cid> --site my-site --dir templates/neofs-static-site/site --config <unlock.yml> --address <N3 address>
# more sites in the same container: own --site name and --prefix folder (G180)
# check
cd templates/neofs-static-site/test && npm install && npx playwright install chromium-headless-shell
npm test                                   # offline
node check.mjs "<URL the deploy printed>"  # live
GATEWAY=https://rest.t5.fs.neo.org CID=<cid> node proxy-check.mjs
```

## Writing pages for NeoFS
- **Relative links** (`style.css`, `docs/guide.html`, `../index.html`) work through the gateway. Root-relative links (`/style.css`) only work behind the proxy, where `/` is the site root; `404.html` uses them because only the proxy serves it.
- **Link to files, not folders:** the gateway has no index page (`docs/` → 404); link to `docs/index.html`, or use the proxy.
- **A page that connects a wallet must not be served from the gateway URL.** Every site on the gateway shares one origin, so a user's wallet approval (NeoLine, MetaMask, a WalletConnect session) would also cover other people's pages there (G177). Serve a dApp through `proxy.mjs` on your own domain. For the same reason, keep no secrets in browser storage on a gateway-hosted site.
- The deploy script sets `Content-Type` from the extension (G176); add a line to its `content_type` table for a type it doesn't know (it falls back to `application/octet-stream`).
