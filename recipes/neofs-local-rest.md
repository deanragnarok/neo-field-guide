# Recipe: NeoFS locally, the way a dApp writes to it (neofs-aio + REST gateway v2 auth)

**Status:** ✅ Run 2026-12-08 (`scripts/verify_neofs.sh`, including a stranger's DELETE refused).
**Tested with:** `nspcc-dev/neofs-aio` `bc6bbd5`, image `nspccdev/neofs-aio:0.59.0` (neofs-node/cli 0.59.0, neofs-rest-gw **0.21.0**, NeoGo 0.123.0 FS chain) · Colima 0.10.3 · docker-compose 5.8.1 · neon-js 5.10.1 · Node 24.
**What it shows:** a user wallet (not the gateway's) creates a container it owns, then lets the gateway upload into it with a bearer token. Both tokens are signed in the **NEP-21 / NeoLine `signMessage` format**, so a browser dApp does exactly the same with `neoline.signMessage`. Uses only the public test wallets that ship with neofs-aio; no keys are created.

## 1. Start NeoFS (≈ 20 s once images are pulled)
```bash
mkdir -p ~/neo-work && cd ~/neo-work
git clone https://github.com/nspcc-dev/neofs-aio.git
cd neofs-aio
docker compose up -d
```
Check the storage node is in the network map:
```bash
docker exec aio neofs-cli netmap snapshot -c /config/cli-cfg-sn.yaml --rpc-endpoint 127.0.0.1:8080
```
Expect `Node 1: 022bb404… ONLINE`. If not, `make tick.epoch` and check again. Endpoints: REST `http://localhost:8090` (OpenAPI at `/v1/docs`), gRPC `localhost:8080`, FS-chain RPC `localhost:30333`, S3 `localhost:9000`. All fees are 0 here (G110 for real values).

## 2. CLI round trip
`neofs-cli` is inside the container. Give it a config with the REST gateway's test wallet (password `one`). **Don't use this wallet to own a container whose write protection you want to test** (a site container with the G108 eACL): the gateway signs anonymous requests with the same key, so a stranger's PUT and DELETE through the gateway succeed as the owner. Own such a container with the aio's s3-gw test wallet instead (G108). If Docker runs in Colima, bind-mount folders under `$HOME` only; Colima shares only `$HOME` with its VM (G107):
```bash
printf 'wallet: /config/wallet-rest.json\npassword: one\nrpc-endpoint: 127.0.0.1:8080\n' | docker exec -i aio sh -c 'cat > /tmp/kb-cli.yaml'
```
```bash
docker exec aio neofs-cli -c /tmp/kb-cli.yaml container create --policy "REP 1" --basic-acl public-read
```
Prints `container ID: <cid>` (synchronous; `--await` is deprecated). Then:
```bash
docker exec aio sh -c "echo hello > /tmp/h.txt && neofs-cli -c /tmp/kb-cli.yaml object put --cid <cid> --file /tmp/h.txt --attributes Content-Type=text/plain"
```
Prints `OID: <oid>`. `FileName` is set from the file; putting it in `--attributes` is refused. Read it back over REST without auth:
```bash
curl -i http://localhost:8090/v1/objects/<cid>/by_id/<oid>
```

## 3. REST write path with a user wallet
```bash
# from the repo root
cd scripts/probes/neofs-rest && npm install
npx tsx rest.ts ~/neo-work/neofs-aio
```
Output (2026-12-08):
```
user NUUb82KR2JrVByHs2YSKgtK29gKnF5q6Vt (neofs-aio s3-gw public test wallet)
gateway NPFCqWHfi9ixCJRu7DABRbVfXRbkSEr9Vo
container CfqqK6nQRBtZ3bXLwrPe4gtL47YvWL6Yah83hZHu6Nvo (11 ms)
  owner NUUb82KR2JrVByHs2YSKgtK29gKnF5q6Vt acl eacl-public-read-write fbfbfff policy REP 1
  eACL [{"action":"DENY","filters":[],"operation":"PUT","targets":[{"role":"OTHERS"}]},{"action":"DENY","filters":[],"operation":"DELETE","targets":[{"role":"OTHERS"}]}]
upload without bearer refused: … 403 {"code":2048,"message":"… access to object operation denied" …
object CfqqK6…/4HZ6dFNcMBT7ACiCasmeFbz57inJVqHyEoGtzy6PdEhX {"container_id":"…","object_id":"…"}
GET 200 content-type text/plain owner NPFCqWHfi9ixCJRu7DABRbVfXRbkSEr9Vo body-match true
stranger DELETE refused: 403 {"code":2048,"message":"failed to delete object: … access to object operation denied","type":"API"} | object still there: true
balance {"address":"NUUb82KR2JrVByHs2YSKgtK29gKnF5q6Vt","precision":12,"value":"0"}
RESULT OK
```
The "stranger" is the gateway's own key on a request without a token: OTHERS on the user's container. With the PUT-only eACL the same request returns 200 and the object is gone, and the script prints `RESULT FAIL`.
The steps, the request bodies and the signature format are in `knowledge/concepts/n3-services.md` §3. In a browser, replace `signMessageLikeNeoLine()` with:
```js
const r = await neoline.signMessage({ message: token });
const body = { token, signature: r.data + r.salt, key: r.publicKey, scheme: "WALLETCONNECT" };
```
Serve such a page from your own domain: on a shared NeoFS gateway origin another site would get the NeoLine approval and could ask for the same signature, which is a NeoFS bearer token (G177). (Not clicked through with NeoLine yet; the byte layout matches `neofs-sdk-go`'s WalletConnect verifier and was accepted by the gateway.)

## 4. Everything at once
```bash
# from the repo root
bash scripts/verify_neofs.sh
```
Ends with `RESULT: ALL CHECKS PASSED`, after printing the TestNet and MainNet fees from the public gateways.

## Traps hit on the way
- **G108:** a bearer token can't open uploads on an `eacl-public-read` container (no bearer bit for PUT). Use `eacl-public-read-write` + eACL `DENY PUT OTHERS` **and `DENY DELETE OTHERS`**: with PUT only, anyone can delete the stored objects. The script checks that a stranger's DELETE is refused.
- **G109:** on an arm64 host the REST gateway runs as x86-64 under qemu; it crashed (Go runtime fatal error) and stayed down while the container showed Up. `docker restart aio`.
- **G110:** fees are in 12-decimal GAS.
- Objects uploaded through the REST gateway are owned (`x-owner-id`) by the **gateway**, even in the user's container.

## Clean up
```bash
cd ~/neo-work/neofs-aio && docker compose down -v
```
