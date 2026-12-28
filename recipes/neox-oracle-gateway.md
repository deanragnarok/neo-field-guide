# Recipe: live web data in a Neo X contract through the Neo Oracle Gateway (T4)

**Status:** ✅ Tested 2026-12-24 and 2026-12-28 on Neo X T4 and N3 TestNet: request sent, executed on N3 and answered by the public services with nobody stepping in from our side, answer used by the contract inside its deadline. **Request to answer: 41 s** (under a minute both times). Not run on MainNet.
**Tested on:** macOS arm64 · Foundry 1.11.0 · Solidity ^0.8.24 · `AxLabs/neo-serializer-evm` `e1938f3` · Neo X T4 (chain 12227332). The contract was deployed and used on T4; the fork tests ran on the current source, which has one more check than the deployed copy (`settle` ignores an answer with a code other than 0).
**Goal:** a contract on Neo X asks for the current wind speed and direction (Open-Meteo) and stores the answer.
**Code:** `scripts/probes/oracle-gateway-t4/` (`src/WindConsumer.sol`, `run.sh`). Background: `knowledge/concepts/bridge.md` §10. **Read first:** G197 (no callback, deadlines, who pays), G198 (value rules), G206 (exact fees).

**You need:** Foundry, git, python3, and a Foundry keystore account with about 1.2 T4 GAS (deploy ≈ 0.085, one request ≈ 1.056, settling ≈ 0.005). Test accounts only; `run.sh` refuses any chain but T4.

## 1. Free check on a fork
```bash
bash scripts/probes/oracle-gateway-t4/run.sh fork
```
Expected: 4 tests pass, `quote total 1045000000000000000` (1.045 GAS), then `PASS`.

## 2. Deploy the consumer
```bash
NEOX_ACCOUNT=<your-keystore> bash scripts/probes/oracle-gateway-t4/run.sh deploy
```
Note the `Deployed to:` address. The deployer is the owner, and only the owner can send requests.

## 3. Send a request
```bash
NEOX_ACCOUNT=<your-keystore> bash scripts/probes/oracle-gateway-t4/run.sh request <consumer>
```
It compares the bridge nonces first and doesn't send if N3 lags. It then pays exactly `quote()`: 0.5 + 0.5 GAS for the N3 executor, 0.01 bridge fee and 0.035 message fee, all read live. Expected: `status 1 (success)`, 263,458 gas (0.0105 GAS at 40 gwei).

To ask for something else, set `GW_URL` (`https`, JSON, at most 256 bytes) and `GW_FILTER` (JSONPath).

## 4. Read the answer
Nothing calls your contract back, so poll:
```bash
bash scripts/probes/oracle-gateway-t4/run.sh status <consumer>
```
Answered looks like this (result, code 0 = success, exists):
```
Gateway getOracleResult(4) on Neo X:
"[11.3,255]"
0
true
```
The result is text: 11.3 knots from 255°. Parse it in your contract or your app.

## 5. Use it, within one hour
```bash
cast send <consumer> "settle()" --priority-gas-price 20gwei --gas-price 60gwei --account <your-keystore> --rpc-url https://testnet.rpc.banelabs.org
```
Expected: `status 1 (success)`, 114,846 gas; `status` then shows `consumer pending: false` and `consumer last: code 0 result "[11.3,255]"`. Anyone may call `settle()`. After the 1-hour deadline it drops the answer instead (`WindExpired`).

## Measured, 2026-12-24 (UTC)
| Step | Time | After sending |
|---|---|---|
| Request on T4 | 11:52:39 | 0 s |
| Executed on N3 (`requestOracleData`) | 11:52:53 | 14 s |
| Answer sent back from N3 (`sendOracleResponse`) | 11:53:03 | 24 s |
| Answer stored on T4 | 11:53:20 | 41 s |

Request and settle together cost **1.0601 T4 GAS** (1.0588 on 2026-12-28 with the contract already deployed; 1.045 of it is `quote()`).

## When it goes wrong
| What you see | Meaning and what to do |
|---|---|
| `relay not in sync: not sending` | N3 lags behind Neo X. Wait; a message that expires is lost, with no refund (G197). |
| No answer after a few minutes | Look the message nonce up on <https://3vm.axlabs.net> (no wallet needed). "Stored but not executed" means the Watchtower hasn't picked it up. One TestNet request on 2026-12-23 waited 8 h 48 min, so your app must work without an answer. |
| `StillPending` | One request at a time: settle it, or wait out the deadline. |
| `NoAnswerYet` | `settle()` was called before the answer arrived. |
| `ExactFeeRequired` | The message fee must equal `MessageBridge.sendingFee()` exactly (G206). |
| `WrongValue` | Send exactly `quote()`. |
| Code other than 0 | Oracle error, or 32 = answer too large (G198). `settle()` drops it. |

## Before you build on it
- `WindConsumer` is safe with free `url` and `filter` parameters only because it's owner-only. If players trigger requests, follow G197: the contract builds the URL, the caller pays, one request per round. Model: `CallerPaysRequester` in `scripts/probes/oracle-gateway-deadline`.
- Don't settle money on an answer without the checks in `knowledge/security-review.md` §6.8.
- Test the rest of your app against the mock Gateway in `scripts/probes/oracle-gateway-deadline`.
