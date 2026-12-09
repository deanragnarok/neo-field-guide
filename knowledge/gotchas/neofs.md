# Gotchas: NeoFS

Read this when the task involves NeoFS containers, objects, the REST gateway, fees. Read the core list in [`../gotchas.md`](../gotchas.md) first.

Each entry: **Gotcha** (symptom and cause) → **Fix** → **Confirmed** (how and when it was checked). G-numbers never change; [`index.md`](index.md) finds any of them.

**Also relevant, in other files:** [G99](neox.md#g99).

<a id="g108"></a>
### G108 · NeoFS
**Gotcha:** **A bearer token can't authorise uploads to an `eacl-public-read` container.** Its basic ACL (0x0FBF8CFF) has the bearer bit **off** for PUT, so `POST /v1/objects/<cid>` with a valid, correctly signed bearer token (ALLOW PUT for OTHERS) still returns 403 `code 2048 access to object operation denied`. Nothing says the token was ignored.

**Fix:** Create the container with `eacl-public-read-write` (0x0FBFBFFF: bearer bit on for every op) **plus** an eACL that denies **both `PUT` and `DELETE`** to OTHERS (REST: `eacl` in the `POST /v1/containers` body, session token with `CONTAINER_SET_EACL`): `[{operation:"PUT",action:"DENY",filters:[],targets:[{role:"OTHERS"}]},{operation:"DELETE",action:"DENY",filters:[],targets:[{role:"OTHERS"}]}]`. Uploads without a token are then refused and uploads with the owner's bearer token pass. **`DENY PUT OTHERS` alone (this entry's fix until 2026-12-07) leaves DELETE open: `eacl-public-read-write` gives OTHERS every op, so anyone can delete the stored objects** (checked 2026-12-07: a stranger's DELETE → 200 and the object gone with PUT-only, 403 and the object kept with PUT + DELETE). Consider denying OTHERS the other write-like ops you don't need as well. Bit layout in `n3-services.md` §3.

**Confirmed:** **Run** 2026-12-03 on `neofs-aio` 0.58.0 / REST gw 0.21.0 (`scripts/probes/neofs-rest/rest.ts`): 403 with `eacl-public-read`; with the pattern above: no token → 403, token → 200, in `scripts/verify_neofs.sh` (one run hit G109). Bits from `neofs-sdk-go` `container/acl/acl_basic.go`. DELETE hole: 2026-12-07 on `neofs-aio` 0.59.0; PUT + DELETE pattern re-run 2026-12-08 on `neofs-aio` 0.59.0 / REST gw 0.21.0 with `scripts/verify_neofs.sh`, which checks that a stranger's DELETE is refused (403, object kept; with PUT-only the same request returns 200 and deletes the object)

<a id="g109"></a>
### G109 · NeoFS / local dev
**Gotcha:** **On arm64 hosts (Apple Silicon, arm64 Linux) the REST gateway in `neofs-aio` is an x86-64 binary run under qemu, and it can stop answering.** The `linux/arm64` variant of `nspccdev/neofs-rest-gw:0.21.0` ships a `GOARCH=amd64` binary (the rest-gw `Makefile` defaults `BUILD_ARCH ?= amd64`), and `neofs-aio` 0.58.0 and 0.59.0 include it: `docker exec aio ps` shows `qemu-x86_64 /usr/bin/neofs-rest-gw`, while `neofs-node` and `neofs-cli` are native aarch64. The gateway works but is slower, and under emulation it has crashed with Go runtime fatal errors, a different one each time (the first: `unexpected fault address … fatal error: fault` in `neofs-sdk-go@v1.0.0-rc.24/proto/refs.(*ObjectID).MarshaledSize`, during `NewUploadContainerObject`). After a crash, everything on :8090 fails with connection errors (`fetch failed` / `other side closed`) while the `aio` container still shows Up: the other services keep running, and `restart: always` doesn't restart the gateway. Reported upstream: [nspcc-dev/neofs-rest-gw#460](https://github.com/nspcc-dev/neofs-rest-gw/issues/460).

**Fix:** `docker restart aio` (gateway back in ~8 s). In tests, treat a connection error on :8090 as this and restart, not as an auth failure. On amd64 hosts the gateway runs natively.

**Confirmed:** **Crash seen once** 2026-12-03 on `neofs-aio` 0.58.0 on an arm64 host (gateway under qemu), in ~12 probe runs: an upload **without** a bearer token to an eACL container, right after creating it. **Not reproduced** 2026-12-09 on `neofs-aio` 0.59.0 (same gateway binary, `neofs-sdk-go` rc.24): 12 runs of the original sequence and ≈ 47,900 stress requests (1,060 fresh eACL containers, 33,824 uploads without a token mixed with bearer uploads) on the emulated gateway, and the same again (12 runs, ≈ 45,500 requests) on v0.21.0 built with `-race` and run natively: all refusals 403, no crash, no data race reported. **Three more crashes** 2026-12-07 on `neofs-aio` 0.59.0 (REST gw 0.21.0, `neofs-sdk-go` rc.24, gRPC 1.83.2), gateway under qemu on an arm64 host (the traces run through `runtime/asm_amd64.s`), while building an app on local NeoFS. Raw `docker logs aio` excerpts show three different fatal errors and none matches the `MarshaledSize` stack: `found pointer to free object` (GC sweep, after a nil-pointer panic in an HTTP handler, right after a DELETE refused with 403); `receive on synctest channel from outside bubble` (in `pool.ObjectDelete` → gRPC `newClientStream`, right after a PUT refused with 403); `gp.waiting != nil` (in `runtime.selectgo` under `client.(*PayloadReader).readHeader`, during object GETs). A different fault inside the Go runtime each time points to corrupted memory rather than one code path, which fits an emulation fault. Architecture checked 2026-12-09: ELF machine x86-64 for `/usr/bin/neofs-rest-gw` in the arm64 image of `nspccdev/neofs-aio` 0.58.0 and 0.59.0 (byte-identical binary).

<a id="g110"></a>
### G110 · NeoFS
**Gotcha:** **NeoFS fees are in 12-decimal GAS, not datoshi.** `/v1/network-info` `containerFee: 5000000000` reads like 50 GAS in datoshi but is **0.005 GAS**; `namedContainerFee 90000000000` = 0.09 GAS; MainNet `storagePrice 5000000` = 0.000005 GAS per GB per epoch. Balances (`/v1/accounting/balance`) also use precision 12. The exception is the main-chain NeoFS contract's withdraw fee, which is moved with `GAS.transfer` and is therefore in datoshi.

**Fix:** Divide by 10^12 (or read `precision` from the balance endpoint). Deposits on N3 are ordinary GAS (10^8); the NeoFS Balance contract converts.

**Confirmed:** **Source** 2026-12-03: `neofs-node` `pkg/innerring/config.go` ("in GAS per container (NeoFS Balance contract's decimals)"), `neofs-contract` balance `decimals = 12`, neofs `Withdraw` uses `gas.Transfer(…, fee, …)`. **Run:** REST `/v1/accounting/balance` returned `precision: 12` on `neofs-aio`; TestNet/MainNet network-info values read 2026-12-03

<a id="g144"></a>
### G144 · NeoFS / N3 side
**Gotcha:** **The NeoFS contract on N3 has its own `listConfig`, and its fee and epoch values are not the ones NeoFS charges.** On TestNet it says `ContainerFee` 1,000,000,000 and `EpochDuration` 240; MainNet says the same. NeoFS actually uses the FS chain's network config: container fee 5,000,000,000 at **12 decimals** (0.005 GAS, G110) and epoch 3600 blocks. Only `WithdrawFee` on N3 (100,000,000 datoshi = **1 GAS**) is used on N3 itself, by `withdraw`.

**Fix:** Read NeoFS fees, epoch and size limits from the FS chain: the REST gateway's `GET /v1/network-info`, or `neofs-cli netmap netinfo`. Use the N3 contract only for deposit (a GAS transfer to it; `data` = receiving account or null) and withdraw. Budget 1 GAS per withdrawal.

**Confirmed:** read-only on 2026-12-07 (`scripts/probes/neofs-rest/n3_side_checks.py`). NeoFS contract `0x3c3f4b84773ef0141576e48c3ff60e5078235891` (TestNet, contract id 60) and `0x2cafa46838e8b564468ebd868dcafdd99dce6221` (MainNet, id 4), both manifest name `NeoFS`, `version` 26000. `listConfig`: TestNet `ContainerFee=1000000000, EpochDuration=240, WithdrawFee=100000000, ContainerAliasFee=90000000000, MaxObjectSize=67108864`; MainNet the same apart from AuditFee/BasicIncomeRate and no alias fee. Same day, `https://rest.t5.fs.neo.org/v1/network-info`: `containerFee 5000000000, epochDuration 3600, namedContainerFee 90000000000, storagePrice 100000000, withdrawalFee 100000000`.

<a id="g147"></a>
### G147 · NeoFS fees
**Gotcha:** **NeoFS charges the listed container fee and the withdrawal fee once per alphabet (inner ring) node, and both networks have 7.** `network-info` says `containerFee` 0.005 GAS, but creating a container took **0.035 GAS** from the NeoFS balance (a named container would be 7 × 0.09 = **0.63 GAS**). `withdraw` on the N3 NeoFS contract pays `WithdrawFee` 1 GAS **to each alphabet node**, so a withdrawal costs **7 GAS** on N3, on top of the N3 fees. Both networks run with notary disabled, which is the branch that does this.

**Fix:** Budget fees as listed × the alphabet count: deposit at least 0.04 GAS for one container, and don't plan small withdrawals (below about 7 GAS it costs more than you get back). Measure with `neofs-cli accounting balance` before and after.

**Confirmed:** **Run-confirmed** 2026-12-07 on TestNet (`neofs-cli` v0.59.0 built from source): NeoFS balance 0.05 → 0.015 GAS after `container create` (`GrsHZ65hXqDAXdsf6GGQQNVSrZm6mfarQtyRCgoNf26p`, REP 2, public-read). `withdraw(user, 1)` test runs (nothing sent) on TestNet `0x3c3f4b84…5891` and MainNet `0x2cafa468…6221` HALT with **7 GAS transfers of 1 GAS** before the `Withdraw` event (`scripts/probes/neofs-rest/withdraw_dryrun.py`). Source: `nspcc-dev/neofs-contract` v0.29.0 `contracts/container/contract.go` lines 385–392 (`ownerBalance < fee*len(alphabet)`, one `TransferX` per alphabet node) and `contracts/neofs/contract.go` `Withdraw` (`notaryDisabled` branch: `gas.Transfer(user, alphabet node, fee)` in a loop).

<a id="g148"></a>
### G148 · NeoFS withdraw
**Gotcha:** **`withdraw(user, amount)` on the N3 NeoFS contract takes `amount` in whole GAS, and the user must sign with a scope that reaches the GAS contract.** The contract multiplies `amount` by 10^8, so `amount = 1000000` (meant as 0.01 GAS in datoshi) FAULTs `out of max amount limit`; you can't withdraw less than 1 GAS. With `CalledByEntry` alone it FAULTs `failed to transfer withdraw fee, aborting` (the contract itself calls `GAS.transfer(user, …)` for the fee). With `CustomContracts: [GAS]` alone it FAULTs `you should be the owner of the wallet` (its own `CheckWitness(user)`).

**Fix:** Pass whole GAS. Sign with `CalledByEntry, CustomContracts` and `allowedcontracts: [GAS]`, or a WitnessRule allowing the NeoFS contract and GAS. Hold the fee (7 GAS, G147) in the user's N3 account, not in NeoFS. Test-invoke first: the cheque that returns the GAS comes later from the alphabet nodes, so a HALT on N3 isn't the end of it.

**Confirmed:** test runs 2026-12-07 against TestNet NSPCC NeoGo 0.124.0: all four FAULT messages above, then HALT with both scopes for an account holding 36.8 GAS; one holding 0.096 GAS FAULTs on the fee. `scripts/probes/neofs-rest/withdraw_dryrun.py` repeats the scope checks (TestNet). Source: `neofs-contract` v0.29.0 `contracts/neofs/contract.go` `Withdraw` (`amount = amount * 100000000`).

<a id="g176"></a>
### G176 · NeoFS static sites
**Gotcha:** **A stylesheet or script uploaded without a `Content-Type` attribute doesn't load in the browser.** The REST gateway then guesses a type from the content (a CSS file comes back as `text/plain; charset=utf-8`) and always sends `X-Content-Type-Options: nosniff`, so Chromium refuses it: `Refused to apply style from '…/by_attribute/FilePath/…css' because its MIME type ('text/plain') is not a supported stylesheet MIME type, and strict MIME checking is enabled.` The page loads unstyled with no error from NeoFS. `neofs-cli object put` sets only `FileName` and `Timestamp` by itself.

**Fix:** Set `Content-Type` on every object from its file extension (`text/css; charset=utf-8`, `text/javascript; charset=utf-8`, `text/html; charset=utf-8`, `image/svg+xml`, …). `scripts/neofs_site_deploy.sh` does this.

**Confirmed:** **Run** 2026-12-09 on NeoFS TestNet (`rest.t5.fs.neo.org`, `neofs-cli` v0.59.0): a CSS object with only `FilePath` was served as `text/plain; charset=utf-8` with `nosniff`, and headless Chromium (Playwright 1.65.2) fired the link's `error` event with the message above; the same file with `Content-Type=text/css; charset=utf-8` applied (`scripts/verify_neofs_site.sh`).

<a id="g177"></a>
### G177 · NeoFS static sites / security
**Gotcha:** **Every site served through a gateway shares one browser origin.** A page at `https://rest.t5.fs.neo.org/v1/objects/<your cid>/…` has origin `https://rest.t5.fs.neo.org`, the same as any other container's pages on that gateway. `localStorage`, `sessionStorage`, IndexedDB, cookies and service workers are shared with all of them, and anyone can upload a page to their own container that reads or overwrites what your site stored.

**Fix:** Don't keep secrets, session keys or login state in browser storage on a gateway-hosted site (also see G175). For a dApp that needs any of that, serve it from your own domain through a reverse proxy (`templates/neofs-static-site/proxy.mjs`), so it gets its own origin.

**Confirmed:** **Run** 2026-12-09 on NeoFS TestNet in headless Chromium: a value written to `localStorage` on a page of container `2fKW…rVD6` was read back on an object of a different container (`GrsHZ…f26p`); `location.origin` was `https://rest.t5.fs.neo.org` for both.

<a id="g178"></a>
### G178 · NeoFS static sites / updates
**Gotcha:** **Re-uploading a file doesn't replace it.** Objects are immutable, so a new upload with the same `FilePath` is a second object. `GET …/by_attribute/FilePath/<path>` returns the one with the highest `Timestamp` attribute among the first 1000 search results. `Timestamp` is whole seconds from the uploader's clock: two uploads in the same second are picked arbitrarily, an object without `Timestamp` counts as 0, and an older upload from a machine whose clock ran fast keeps winning. Old objects stay readable by object ID and keep costing storage, and files dropped from the site keep being served.

**Fix:** Upload the new version, then delete the old objects (the owner can: `neofs-cli object delete --cid … --oid …`, free, gone at once). `scripts/neofs_site_deploy.sh` tags each upload with `SiteDeploy=<id>` and, only after every upload succeeded, deletes objects whose `SiteDeploy` differs. `--filters 'SiteDeploy NE <id>'` doesn't match objects that lack the attribute, so the script never touches other uploads. Alternatively give objects an expiry (`--lifetime <epochs>`) so stale ones expire.

**Confirmed:** **Run** 2026-12-09 on NeoFS TestNet: two objects with `FilePath=probe/dup.txt` uploaded 2 s apart → the newer one on 5 of 5 reads; after deleting both → 404. Picking rule from `neofs-rest-gw` v0.21.0 `handlers/objects.go` (`search`: sort by `Timestamp`, take the last). Re-deploys with the script (`scripts/verify_neofs_site.sh`): the new build was served, a file dropped from the site → 404, and the container held only the new deploy's objects.

<a id="g179"></a>
### G179 · NeoFS static sites / gateway
**Gotcha:** **The REST gateway serves objects, not websites.** On `rest.t5.fs.neo.org` (nginx in front of `neofs-rest-gw`) there is no index page (`…/FilePath/` and `…/FilePath/docs/` → 404), a missing file is a JSON 404 (`{"message":"object not found","type":"GW"}`), there's no `Cache-Control` or `ETag` (`If-Modified-Since` still gets 200), and `X-Frame-Options: SAMEORIGIN` with `frame-ancestors 'none'` stops other sites from framing your pages. The URL needs the base58 container ID: a container's NNS name (`<name>.container`, 0.63 GAS, G147) is refused (400 `invalid container id: decode base58`), because gateway v0.21.0 only parses IDs. A CNAME from your domain fails: the TLS certificate is for the gateway's name, and nginx answers 404 for an unknown host. The old `/v1/get_by_attribute/…` route answers 404, and the old HTTP-gateway hosts (`http.fs.neo.org`, `http.t5.fs.neo.org`) don't accept connections.

**Fix:** Link to `<gateway>/v1/objects/<cid>/by_attribute/FilePath/index.html`; ordinary relative links work, including `../` and subfolders (a raw `/` in the path is fine, `%2F` also works). For your own domain, an index page, your own 404 page or caching, put a reverse proxy in front (`templates/neofs-static-site/proxy.mjs`: GET/HEAD only, maps `/` and folder URLs to `index.html`, serves `404.html`, adds `Cache-Control`) behind your own TLS. A named container buys nothing for sites served this way.

**Confirmed:** **Run** 2026-12-09 against `rest.t5.fs.neo.org` with `curl` (headers, folder URLs, `If-Modified-Since`, `neodevkb-site.container` as container, `--resolve` with a foreign host name → TLS error, and with `-k` → 404) and headless Chromium (relative links, subfolder, the proxy). Source: `neofs-rest-gw` v0.21.0 `handlers/newObjects.go` (`cnrID.DecodeString`, no name lookup).
