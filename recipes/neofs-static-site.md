# Recipe: host a static website on NeoFS (TestNet)

**Status:** ✅ Tested end to end 2026-12-09 on NeoFS TestNet with `scripts/verify_neofs_site.sh` (deploy, headless Chromium through the public gateway, re-deploy, anonymous writes refused, reverse proxy).
**Tested with:** `neofs-cli` v0.59.0 (built from `nspcc-dev/neofs-node` tag v0.59.0, prints `Version: dev`), neo-go v0.124.0 (deposit), REST gateway `https://rest.t5.fs.neo.org` (`neofs-rest-gw` v0.21.0 behind nginx), storage nodes st1–st4.t5 (neofs-node 0.59.0), Node 24.22.3, Playwright 1.65.2 (Chromium headless shell).
**Files:** `scripts/neofs_site_deploy.sh` (deploy a folder), `templates/neofs-static-site/` (example site, Chromium checker, reverse proxy, offline test).
> **A dApp that connects a wallet must not be served from the gateway URL.** Every site on a gateway shares its origin, and wallets remember approvals per origin or hostname, so other people's pages on the gateway would inherit your users' wallet connection (G177, security review §8.5). Serve such a dApp from your own domain (step 6). The gateway URL is fine for a site without a wallet.

**Background:** `knowledge/concepts/n3-services.md` §3 (*Static websites*). **Gotchas:** G176, G177, G178, G179; also G108 (eACL), G147 (fees), G110 (12-decimal units).

The live example: <https://rest.t5.fs.neo.org/v1/objects/2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6/by_attribute/FilePath/index.html> (TestNet; it stays up while the container's owner keeps a NeoFS balance).

## How it works
Every file is a NeoFS object with a `FilePath` attribute (its path in the site, e.g. `docs/guide.html`) and a `Content-Type` attribute. The REST gateway serves an object by attribute:
```
https://rest.t5.fs.neo.org/v1/objects/<container ID>/by_attribute/FilePath/<path>
```
So the site's address is that URL with `index.html`, and ordinary relative links work: from `…/FilePath/docs/guide.html`, `../style.css` resolves to `…/FilePath/style.css`. A raw `/` in the path is fine (`%2F` works too). The gateway doesn't find `index.html` for a folder URL and answers a missing file with a JSON 404 (G179); a reverse proxy adds those (step 6).

## 1. Fund NeoFS (N3 side)
A container costs **0.035 GAS** from your NeoFS balance (G147). Deposit a little more than that, exactly as in `recipes/neofs-testnet-cli.md` §1 (contract address from the chain, `Deposit` event checked):
```bash
R=https://rpc.t5.n3.nspcc.ru:20331
TO="$(python3 scripts/n3_contract.py address $R 0x3c3f4b84773ef0141576e48c3ff60e5078235891)"   # NZAUkYbJ1Cb2HrNmwZ1pg9xYHBhm2FgtKV
neo-go wallet nep17 transfer -r $R --wallet-config ~/.neo-go/wallets/neofs-account.yml --from <address> --to "$TO" --token GAS --amount 0.04 --force --await | tee deposit.log
python3 scripts/n3_contract.py check-event $R "$(grep -Eo '^[0-9a-f]{64}' deposit.log | head -1)" 0x3c3f4b84773ef0141576e48c3ff60e5078235891 Deposit   # ok: Deposit
curl -s https://rest.t5.fs.neo.org/v1/accounting/balance/<address>     # precision 12
```
Run 2026-12-09: tx `0x13b81884c1c42bc368b06156d69d677f3314b0ded9d31c8d8906a4f1c4bca752`, 0.04 GAS + 0.00194 GAS fees; the FS chain credited 40,000,000,000 (0.04 GAS) within a minute.

## 2. Create the container (public read, writes only by you)
```bash
neofs-cli acl extended create -r 'deny put others' -r 'deny delete others' --out eacl.json
neofs-cli -c ~/.neo-go/wallets/neofs-account.yml --address <address> container create -r grpcs://st1.t5.fs.neo.org:8082 \
  --name my-site --policy 'REP 2' --basic-acl eacl-public-read-write --eacl eacl.json -t 120s
```
→ `container ID: 2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6` in 12 s; `GET /v1/containers/<cid>` showed it (`cannedAcl: eacl-public-read-write`) and `GET /v1/containers/<cid>/eacl` the two DENY records shortly after. **Cost 0.035 GAS**; setting the eACL with `--eacl` cost nothing extra (balance 0.055 → 0.02). `eacl-public-read-write` plus this eACL is the G108 pattern: anyone reads, a stranger's PUT or DELETE is refused, and the same container can later take browser uploads with the owner's bearer token. If you'll only ever upload with `neofs-cli` as the owner, `--basic-acl public-read` alone also keeps strangers out.

Don't pass `--global-name`: that registers the name in NNS for **0.63 GAS** (G147), and the REST gateway can't use container names in URLs anyway (G179).

## 3. Deploy a folder
```bash
scripts/neofs_site_deploy.sh --cid <cid> --dir ./site --config ~/.neo-go/wallets/neofs-account.yml --address <address>
```
```
deploy 20261209T021753Z-15707: 7 files from templates/neofs-static-site/site to container 2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6
  put 404.html (text/html; charset=utf-8) -> GUDAWwnAfkVhpFZBVbyeFVDyPkbni7YFQLSWEWBfyb7U
  …
  put style.css (text/css; charset=utf-8) -> EuwxFdeUK7NohQt9a32W8HppgRL37uud8HYZEUeSouT3
removing 7 objects from earlier deploys
URL: https://rest.t5.fs.neo.org/v1/objects/2fKW7qiDFHBbVfaiHKcU8RfWEa4Teu6zXhmtiMAKrVD6/by_attribute/FilePath/index.html
```
For each file the script runs `neofs-cli object put` with `--attributes "FilePath=<path>,Content-Type=<type>,SiteDeploy=<deploy id>"`. It:
- sets **`Content-Type` from the extension**. Without it the gateway guesses (`text/plain` for CSS) and sends `nosniff`, so the browser drops the stylesheet (G176);
- refuses paths containing `,` or `=` (`--attributes` is comma-separated) and skips dotfiles;
- deletes earlier deploys' objects **only after every upload succeeded** (G178), anywhere in the container: keep **one site per container**, or deploy several sites as subfolders of one folder (G180); Until then the gateway already serves the newer objects (newest `Timestamp` wins), so visitors never see a half-deployed site. A failed upload leaves the old deploy untouched;
- options: `--rpc`, `--gateway`, `--index`, `--lifetime <epochs>` (objects expire by themselves), `--keep-old`, `--dry-run` (lists files and types, needs no wallet).

Time: 66 s for 7 files (7 puts + 7 deletes, ≈ 4–5 s per operation against st1.t5). Puts and deletes cost nothing beyond storage: the NeoFS balance stayed at 0.01999988372 GAS across four deploys.

## 4. Check it in a browser
```bash
cd templates/neofs-static-site/test && npm install && npx playwright install chromium-headless-shell
node check.mjs "<URL>" --build dev
```
Checks in headless Chromium: every response 200 with the right `Content-Type`, the stylesheet applied (computed colour), the PNG decoded, the script ran, the SVG favicon, the link into `docs/guide.html` and its `../` links back, no console errors, and `missing.html` → 404. `--gone`/`--present` check paths after a re-deploy. `npm test` runs the same checks offline against a local stand-in for the gateway.

## 5. Update the site
Run the deploy script again on the changed folder. In `scripts/verify_neofs_site.sh` a v2 deploy (new build id, `old.html` dropped) showed the new build at once, `old.html` → 404, and the container held only v2's objects.

## 6. Your own domain, index pages, a real 404 page, caching
The gateway gives none of these, and a CNAME to it fails (TLS name, nginx host; G179). Put a reverse proxy in front: `templates/neofs-static-site/proxy.mjs` (Node, no dependencies):
```bash
GATEWAY=https://rest.t5.fs.neo.org CID=<cid> PORT=8080 MAX_AGE=60 node templates/neofs-static-site/proxy.mjs
```
It maps `/x/y.css` to `…/by_attribute/FilePath/x/y.css`, `/` and `…/` to `index.html`, a missing object to the site's own `404.html` (status 404), adds `Cache-Control: public, max-age=60`, passes `Range`, and refuses anything but GET/HEAD (405). Run behind TLS (Caddy, nginx or a CDN). Tested 2026-12-09 with `test/proxy-check.mjs` (the Chromium checks plus `/`, the 404 page, `Cache-Control` and PUT → 405) against the TestNet deploy. Your own domain also gives the site its own browser origin; on the gateway every site shares one, including wallet approvals (G177). **For a dApp with a wallet connection this step is required**, not optional.

## Costs
| | TestNet | MainNet |
|---|---|---|
| Container | 0.035 GAS (measured) | 0.035 GAS (same fee, `/v1/network-info`) |
| Named container (NNS) | 0.63 GAS; no use for gateway URLs | same |
| Upload, delete | free (measured) | free |
| Storage | 0.0001 GAS per GiB per epoch to **each storage node** holding the data; epoch = 3600 blocks × 1 s = 1 h | 0.000005 GAS per GiB per epoch per node; epoch = 3600 blocks × 0.5 s = 30 min |
| Small site | at least 1 unit (10⁻¹² GAS) per node per epoch | same |

The storage rule is from the Balance contract (`neofs-contract` v0.29.0 `SettleContainerPayment`: `rate × size / 2^30` per node per epoch, minimum 1), with `rate` = the network's `StoragePrice` and the block time from `neofs-cli netmap netinfo` (2026-12-09). So **1 GiB kept a year with REP 2 on MainNet ≈ 0.000005 × 17,520 epochs × 2 ≈ 0.18 GAS**; a few-KB site costs next to nothing; the container fee dominates. Measured: a TestNet container with one 49-byte object (REP 2) took 116,280 units (≈ 1.2 × 10⁻⁷ GAS) over about two days; the site container's charges hadn't shown yet after the first hour.

## Troubleshooting
- **Page loads unstyled:** the CSS has no or a wrong `Content-Type` (G176). `curl -sI <url>/style.css` must show `text/css`.
- **Old content still served:** an older object with the same `FilePath` has a newer `Timestamp` (an upload from a machine with a clock ahead), or a deploy didn't reach its delete step. List and delete: `neofs-cli … object search --cid <cid> --filters 'FilePath EQ index.html'`, then `object delete --oid …` (G178).
- **400 `invalid container id`:** a container name or a typo in the URL; only the base58 ID works (G179).
- **403 on upload through the gateway:** expected without the owner's bearer token (G108); the deploy script uploads with `neofs-cli` as the owner.
