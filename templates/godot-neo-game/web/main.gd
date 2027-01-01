extends Control
# Web build: the same three patterns as the C# game (game/scripts/GameFlow.cs), in GDScript, because Godot 4.7
# can't export C# to the web. The wallet is NeoLine/MetaMask through neo_bridge.js (JavaScriptBridge); reads go
# straight to the chain's RPC (no wallet); the game server is the same one the desktop build uses.
# URL parameters: ?chain=n3|neox&server=http://…/  (&autorun=1 runs every step, used by the headless test;
# &autorun=unknown&paywait=5 is its "payment never seen" case)

signal js_done(result)

var status_label: Label
var bridge = null
var _cb = null            # keep the JavaScriptBridge callback alive until it fires
var server := "http://127.0.0.1:18080/"
var chain := "n3"
var cfg := {}
var session := ""
var player := ""
var player_hash := ""     # N3: 0x… script hash for RPC Hash160 args
var buttons := {}
var rpcs: Array = []      # RPC nodes from the server's config ("rpc": one URL or a list), failed over on every read
var rpc_index := 0        # the node that last answered
const VALID_BLOCKS := 40     # N3: blocks a payment stays valid, about 2 min (G216)
const MAX_LIFETIME := 5760   # N3: the network's MaxValidUntilBlockIncrement
var pay_wait := 90        # seconds to wait for the payment's log/receipt before saying "outcome unknown"
var pending := {}         # a payment whose outcome isn't known yet: {order, tx, stage}. Never pay again while it's set.

# Public N3 TestNet nodes with HTTPS and CORS (G181, checked 2026-12-09), added after the configured ones on TestNet.
const N3_TESTNET_RPCS := ["https://rpc.t5.n3.nspcc.ru:20331", "https://n3seed1.ngd.network:20332", "https://n3seed2.ngd.network:20332",
	"https://testnet1.neo.coz.io:443", "https://testnet2.neo.coz.io:443"]
const N3_TESTNET := 894710606
# Fee preview (G182): a standard single-signature account nobody can sign for (verification script = PUSHDATA1 <the
# secp256r1 generator point> SYSCALL CheckSig). Priced in place of the player, whose verification script NEP-21 doesn't give.
const FEE_PROBE_VERIFICATION := "DCEDaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZBVuezJw=="
const FEE_PROBE_ACCOUNT := "7efe7ee0d3e349e085388c351955e5172605de66"   # its script hash, display order

func _ready() -> void:
	var box := VBoxContainer.new()
	box.position = Vector2(24, 24)
	add_child(box)
	var title := Label.new()
	title.text = "Neo Item Shop (web)"
	box.add_child(title)
	status_label = Label.new()
	status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	status_label.custom_minimum_size = Vector2(700, 0)
	box.add_child(status_label)
	for b in [["connect", "Connect wallet and log in"], ["read", "Check my items (no wallet needed)"], ["buy", "Buy the sword"]]:
		var btn := Button.new()
		btn.text = b[1]
		btn.disabled = true
		btn.pressed.connect(_on_button.bind(b[0]))
		box.add_child(btn)
		buttons[b[0]] = btn
	if not OS.has_feature("web"):
		say("This is the browser build: export it for the Web (see README). The desktop game is the C# project in game/.")
		return
	bridge = JavaScriptBridge.get_interface("neoGameBridge")
	if bridge == null:
		say("neo_bridge.js didn't load: copy it next to index.html.")
		return
	var params: Dictionary = JSON.parse_string(bridge.params())
	server = params.get("server", server)
	chain = params.get("chain", chain)
	var c = await post("/config", {})
	if c.has("error"):
		say("Game server not reachable at %s: %s" % [server, c.error])
		return
	cfg = c[chain]
	var r = cfg.get("rpc")
	rpcs = (r if r is Array else [r]).filter(func(u): return u is String and u != "")
	if chain == "n3" and int(cfg.network) == N3_TESTNET:
		for u in N3_TESTNET_RPCS:
			if not rpcs.has(u): rpcs.append(u)
	say("Connected to the game server (%s). Connect your wallet to log in; reading items needs no wallet." % ("N3" if chain == "n3" else "Neo X"))
	buttons.connect.disabled = false
	pay_wait = int(params.get("paywait", "90"))
	if params.get("autorun", "") == "1":
		await run_all()
	elif params.get("autorun", "") == "unknown":
		await run_unknown()

func say(msg: String) -> void:
	status_label.text = msg
	print("[game] " + msg)

func check(name: String, ok: bool, detail := "") -> void:
	print("E2E %s %s%s" % ["PASS" if ok else "FAIL", name, (" — " + detail) if detail != "" else ""])

func _on_button(which: String) -> void:
	for b in buttons.values(): b.disabled = true
	match which:
		"connect": await login()
		"read": await read_items()
		"buy": await buy()
	buttons.connect.disabled = session != ""
	buttons.read.disabled = session == ""
	buttons.buy.disabled = session == ""
	buttons.buy.text = "Check my payment (don't pay again)" if not pending.is_empty() else "Buy the sword"

# ---- plumbing ----------------------------------------------------------------------------------------
func js(method: String, args: Dictionary) -> Dictionary:
	_cb = JavaScriptBridge.create_callback(func(a): js_done.emit(JSON.parse_string(a[0])))
	bridge.callAsync(method, JSON.stringify(args), _cb)
	var r: Dictionary = await js_done
	return r

func http_json(url: String, body: Dictionary, timeout := 0.0) -> Dictionary:
	var req := HTTPRequest.new()
	req.timeout = timeout
	add_child(req)
	var err := req.request(url, ["Content-Type: application/json"], HTTPClient.METHOD_POST, JSON.stringify(body))
	if err != OK:
		req.queue_free()
		return {"error": "request failed (%d)" % err, "_status": 0}
	var res = await req.request_completed
	req.queue_free()
	if res[0] != HTTPRequest.RESULT_SUCCESS:
		return {"error": "no answer (HTTPRequest result %d)" % res[0], "_status": 0, "_down": true}
	var parsed = JSON.parse_string(res[3].get_string_from_utf8())
	var d: Dictionary = parsed if parsed is Dictionary else {"error": "bad response", "_down": true}
	d["_status"] = res[1]
	if res[1] >= 500: d["_down"] = true
	return d

func post(path: String, body: Dictionary) -> Dictionary:
	return await http_json(server.trim_suffix("/") + path, body)

# Reads only (the wallet sends). A node that refuses the connection, times out, answers 5xx or not with JSON is skipped
# for the next one, at any point in the session; the one that answered is kept (G181). A JSON-RPC error is the node's
# answer and is not retried elsewhere. Returns {"result": …} or {"error": …} or {"down": "…"} when no node answered.
func rpc_call(method: String, params: Array) -> Dictionary:
	var last := ""
	for k in rpcs.size():
		var i := (rpc_index + k) % rpcs.size()
		var r := await http_json(rpcs[i], {"jsonrpc": "2.0", "id": randi(), "method": method, "params": params}, 15.0)
		if r.get("_down", false):
			last = "%s: %s" % [rpcs[i], r.get("error")]
			continue
		rpc_index = i
		if r.has("error"): return {"error": r.error.get("message", str(r.error)) if r.error is Dictionary else str(r.error)}
		return {"result": r.get("result")}
	return {"down": "no RPC node answered (%s)" % last}

func chain_rpc(method: String, params: Array) -> Variant:
	var r := await rpc_call(method, params)
	return r.get("result")

# ---- 1. login ----------------------------------------------------------------------------------------
func login() -> bool:
	say("Connecting your wallet…")
	if chain == "n3":
		var c := await js("n3Connect", {"network": int(cfg.network)})
		if c.has("err"): say(c.err); return false
		player = c.ok.address; player_hash = c.ok.hash
		var ch := await post("/n3/challenge", {})
		ch.erase("_status")
		ch.networks = [int(ch.networks[0])]; ch.timestamp = int(ch.timestamp)
		say("Sign the login message in your wallet. It proves you own %s; it costs nothing and sends no transaction." % player)
		var r := await js("n3Authenticate", {"challenge": ch})
		if r.has("err"): say("Login cancelled or refused by the wallet: " + r.err); return false
		# JSON.parse_string makes every number a float and JSON.stringify then writes 894710606.0, which a strict
		# server (System.Text.Json UInt32) refuses: turn the integer fields back into ints before sending (G163).
		var resp: Dictionary = r.ok
		resp.network = int(resp.network); resp.timestamp = int(resp.timestamp)
		var s := await post("/n3/login", resp)
		if s._status != 200: say("The server refused the login: " + str(s.get("error"))); return false
		session = s.session
	else:
		var c := await js("evmConnect", {"chainId": int(cfg.chainId), "rpc": rpcs})
		if c.has("err"): say(c.err); return false
		player = c.ok.address
		var ch := await post("/neox/challenge", {"address": player})
		say("Sign the login message in your wallet. It proves you own %s; it costs nothing and sends no transaction." % player)
		var sig := await js("evmSign", {"message": ch.message, "address": player})
		if sig.has("err"): say("Login cancelled or refused by the wallet: " + sig.err); return false
		var s := await post("/neox/login", {"nonce": ch.nonce, "signature": sig.ok})
		if s._status != 200: say("The server refused the login: " + str(s.get("error"))); return false
		session = s.session
	say("Logged in as %s. Your items are read from the chain next; no wallet needed for that." % player)
	return true

# ---- 2. read owned items (no wallet) -----------------------------------------------------------------
func item_count() -> int:
	if chain == "n3":
		var col: String = cfg.get("unlockCollection", cfg.items) if cfg.get("unlockCollection") != null else cfg.items
		var r = await chain_rpc("invokefunction", [col, "balanceOf", [{"type": "Hash160", "value": player_hash}]])
		if r == null or r.state != "HALT": return -1
		return int(r.stack[0].value)
	var data := "0x70a08231" + player.trim_prefix("0x").to_lower().lpad(64, "0")     # balanceOf(address)
	var r = await chain_rpc("eth_call", [{"to": cfg.items, "data": data}, "latest"])
	return -1 if r == null else str(r).hex_to_int()

func read_items() -> int:
	var n := await item_count()
	if n < 0: say("Couldn't read your items from the chain (RPC error). Try again.")
	elif n > 0: say("Unlocked: you hold %d item(s) from the game's collection. The sword is yours to use." % n)
	else: say("Locked: you don't hold the sword yet. Buy it below.")
	return n

# ---- 3. paid action through the game server -----------------------------------------------------------
func gas(v, decimals := 8) -> String:
	return String.num(float(v) / pow(10.0, decimals), decimals).rstrip("0").rstrip(".")

# G182: fee before the wallet opens. System fee = test run of the wallet's exact script (the call + ASSERT for
# abortOnFail) with the player as CalledByEntry signer; network fee = calculatenetworkfee of the same script signed by
# the stand-in account. Returns {"ok": bool, "text": …}; ok=false with "fails" means the test run FAULTs: don't send.
func n3_fee(order: Dictionary, order_b64: String) -> Dictionary:
	var inv := await rpc_call("invokefunction", ["0xd2a4cff31913016155e38e474a2c06d08be276cf", "transfer", [
		{"type": "Hash160", "value": player_hash}, {"type": "Hash160", "value": order.payTo},
		{"type": "Integer", "value": str(order.price)}, {"type": "ByteArray", "value": order_b64}]])
	if not inv.has("result"): return {"ok": true, "text": "No fee preview (%s); your wallet shows the fee." % inv.get("error", inv.get("down"))}
	var script := Marshalls.base64_to_raw(inv.result.script)
	script.append(0x39)                                                  # ASSERT: what abortOnFail adds (G30)
	var script_b64 := Marshalls.raw_to_base64(script)
	var test := await rpc_call("invokescript", [script_b64, [{"account": player_hash, "scopes": "CalledByEntry"}]])
	if not test.has("result"): return {"ok": true, "text": "No fee preview (%s); your wallet shows the fee." % test.get("error", test.get("down"))}
	if test.result.state != "HALT":
		return {"ok": false, "text": "The test run fails (%s): the payment would FAULT and still cost its fees. Not sending." % str(test.result.get("exception", test.result.state))}
	var nf := await rpc_call("calculatenetworkfee", [fee_probe_tx(script)])
	if not nf.has("result"): return {"ok": true, "text": "No fee preview (%s); your wallet shows the fee." % nf.get("error", nf.get("down"))}
	var sysfee := int(str(test.result.gasconsumed))
	var netfee := int(str(nf.result.networkfee))
	return {"ok": true, "text": "Fee about %s GAS (system %s + network %s); your wallet shows the exact amount." % [gas(sysfee + netfee), gas(sysfee), gas(netfee)]}

# Unsigned tx (version 0, zero fees, one CalledByEntry signer = the stand-in, no attributes) with the stand-in's
# witness, base64: the same size as the player's transaction minus the signature, which the node adds when pricing.
func fee_probe_tx(script: PackedByteArray) -> String:
	var verif := Marshalls.base64_to_raw(FEE_PROBE_VERIFICATION)
	var signer := FEE_PROBE_ACCOUNT.hex_decode()
	signer.reverse()
	var b := PackedByteArray([0, 1, 0, 0, 0])                          # version, nonce
	for i in 20: b.append(0)                                           # system fee, network fee, validUntilBlock
	b.append(1); b.append_array(signer); b.append(0x01); b.append(0)   # 1 signer, CalledByEntry; 0 attributes
	b.append_array(varint(script.size())); b.append_array(script)
	b.append(1); b.append(0); b.append_array(varint(verif.size())); b.append_array(verif)
	return Marshalls.raw_to_base64(b)

func varint(n: int) -> PackedByteArray:
	return PackedByteArray([n]) if n < 0xfd else PackedByteArray([0xfd, n & 0xff, n >> 8])

# What a wallet error means for the payment. Only a cancel (EIP-1193 4001, NEP-21 10006) or a failing test run says that
# nothing was sent; any other error, or a lost answer, may come after the wallet sent it.
func wallet_error(r: Dictionary) -> String:
	var code := int(r.code) if r.get("code") is float else 0
	if code in [4001, 10006] or str(r.err).contains("FAULT"): return "Payment cancelled or refused by the wallet: %s. Nothing was sent." % r.err
	return "Outcome unknown: the wallet gave no transaction id (%s). It may have sent the payment anyway. Look at the recent transactions in your wallet before you press Buy again, or you may pay twice." % r.err

# N3: can this transaction never be mined any more? Every node is asked for its height first, then for the transaction.
# "Unknown transaction" (-103) counts only from a node that already has block `last`; two such nodes are needed (one if
# there is only one), and none that knows it (G195, G216).
func gone_for_good(tx: String, last: int) -> bool:
	var past := 0
	for url in rpcs:
		var c := await http_json(url, {"jsonrpc": "2.0", "id": randi(), "method": "getblockcount", "params": []}, 15.0)
		var t := await http_json(url, {"jsonrpc": "2.0", "id": randi(), "method": "getrawtransaction", "params": [tx, true]}, 15.0)
		if t.get("result") != null: return false
		if t.get("error") is Dictionary and int(t.error.get("code", 0)) == -103 and c.get("result") != null and int(c.result) > last: past += 1
	return past >= mini(2, rpcs.size())

# Waits for the payment's application log (N3) or receipt (Neo X). Returns "ok", "failed" (in a block and failed: the
# fee was spent), "expired" (N3: never mined and can't be any more) or "unknown" (not seen yet, or no node answered: it
# may still land, so never pay again).
func wait_payment(tx: String, seconds: int) -> String:
	for i in seconds:
		if chain == "n3":
			var log = await chain_rpc("getapplicationlog", [tx])
			if log != null:
				var ex: Dictionary = log.executions[0]
				if ex.vmstate == "HALT": return "ok"
				pending = {}
				say("The payment failed on chain (%s: %s). Nothing was bought; the transaction fee was still spent. Transaction %s." % [ex.vmstate, str(ex.get("exception")), tx])
				return "failed"
		else:
			var rc = await chain_rpc("eth_getTransactionReceipt", [tx])
			if rc != null:
				if rc.status == "0x1": return "ok"
				pending = {}
				say("The payment reverted on chain. Nothing was bought; the gas fee was still spent. Transaction %s." % tx)
				return "failed"
		await get_tree().create_timer(1.0).timeout
	var vub := ""
	if chain == "n3":
		var raw = await chain_rpc("getrawtransaction", [tx, true])
		if raw is Dictionary and raw.has("validuntilblock"): pending["vub"] = int(raw.validuntilblock)
		# No node ever showed its last valid block: count the maximum, the wallet may have ignored the one asked for.
		var last: int = pending.get("vub", int(pending.get("height", 0)) + MAX_LIFETIME if int(pending.get("height", 0)) > 0 else 0)
		if last > 0 and await gone_for_good(tx, last):
			pending = {}
			say("The payment %s wasn't included by block %d and can't be any more: nothing was paid. You can buy again." % [tx, last])
			return "expired"
		if last > 0: vub = " It can still be included until block %d; if it isn't in a block by then, it never will be." % last
		say("Outcome unknown: don't pay again. Your transaction is %s; check it in an explorer (wait past its ValidUntilBlock).%s Press the button to check it again." % [tx, vub])
	else:
		say("Outcome unknown: don't pay again. Your transaction is %s; check it in an explorer. Press the button to check it again." % tx)
	return "unknown"

func buy() -> Dictionary:
	if not pending.is_empty(): return await resume_pending()
	var order := await post("/order", {"session": session})
	if order._status != 200: say("The server refused the order: " + str(order.get("error"))); return {}
	var tx := ""
	if chain == "n3":
		var code := await rpc_call("getcontractstate", [order.payTo])
		if code.has("down"): say("Can't reach any N3 node (%s): not paying. Try again later." % code.down); return {}
		if not code.has("result"): say("%s is not a contract on this network: not paying it." % order.payTo); return {}
		var orderB64 := Marshalls.raw_to_base64(order.orderId.hex_decode())
		var fee := await n3_fee(order, orderB64)
		if not fee.ok: say(fee.text); return {}
		say("Approve the payment of %s GAS in your wallet (order %s…). %s" % [gas(order.price), order.orderId.substr(0, 8), fee.text])
		var height := int(await chain_rpc("getblockcount", []))
		var pay_args := {"from": player_hash, "to": order.payTo, "amount": order.price, "orderId": orderB64}
		if height > 0: pay_args["validUntilBlock"] = height + VALID_BLOCKS
		var r := await js("n3Pay", pay_args)
		if r.has("err"): say(wallet_error(r)); return {}
		tx = r.ok.txid if r.ok is Dictionary else str(r.ok)
		pending = {"order": order, "tx": tx, "stage": "pay", "height": height}
		say("Payment sent (%s). Waiting for the next block (about 15 s on N3)…" % tx)
	else:
		var code = await chain_rpc("eth_getCode", [order.payTo, "latest"])
		if code == null or str(code).length() <= 2: say("%s has no code on this chain: not paying it." % order.payTo); return {}
		var block = await chain_rpc("eth_getBlockByNumber", ["latest", false])
		if block == null: say("Can't reach the Neo X RPC: not paying. Try again later."); return {}
		var base: int = str(block.get("baseFeePerGas", "0x4a817c800")).hex_to_int()
		var tip: int = 20_000_000_000                                  # Neo X minimum tip (G7)
		var cap: int = max(40_000_000_000, 2 * base + tip)
		var data: String = "0x8609cad1" + str(order.orderId).rpad(64, "0")         # pay(bytes32)
		say("Approve the payment of %s GAS in your wallet (tip 20 gwei, max %d gwei)." % [gas(order.price, 18), cap / 1_000_000_000])
		var r := await js("evmPay", {"from": player, "to": order.payTo, "value": order.price, "data": data, "tip": str(tip), "cap": str(cap)})
		if r.has("err"): say(wallet_error(r)); return {}
		tx = r.ok
		pending = {"order": order, "tx": tx, "stage": "pay"}
		say("Payment sent (%s). Waiting for the block (a few seconds on Neo X)…" % tx)
	if await wait_payment(tx, pay_wait) != "ok": return {}
	return await fulfil(order, tx)

# A payment whose outcome wasn't known: look at the same transaction again (never a new payment), then hand it to the server.
func resume_pending() -> Dictionary:
	var order: Dictionary = pending.order
	var tx: String = pending.tx
	if pending.stage == "pay":
		say("Checking your earlier payment %s…" % tx)
		if await wait_payment(tx, min(15, pay_wait)) != "ok": return {}
	return await fulfil(order, tx)

func fulfil(order: Dictionary, tx: String) -> Dictionary:
	pending = {"order": order, "tx": tx, "stage": "fulfil"}
	say("Payment confirmed. The game server now checks it and creates your item; that takes one more block.")
	var res := await post("/fulfil", {"session": session, "orderId": order.orderId, "txid": tx})
	if res._status in [0, 502, 503, 504]:
		say("The game server couldn't finish yet (%s). Your payment %s is safe: don't pay again; press the button to ask the server again." % [str(res.get("error")), tx])
		return res
	pending = {}
	if res._status != 200: say("The server didn't grant the item: %s. Your payment is %s; the order id is %s." % [str(res.get("error")), tx, order.orderId]); return res
	say("%s (server transaction %s)" % [res.next, res.grantTx])
	res["_orderId"] = order.orderId; res["_tx"] = tx
	return res

# ---- headless test path (?autorun=1) ------------------------------------------------------------------
func run_all() -> void:
	check("login by signed message", await login(), player)
	var before := await read_items()
	check("read items before buying (no wallet)", before == 0, str(before))
	var res := await buy()
	check("paid action granted by the server", res.get("state") == "granted", "token %s, pay %s, grant %s" % [res.get("tokenId"), res.get("_tx"), res.get("grantTx")])
	var again := await post("/fulfil", {"session": session, "orderId": res.get("_orderId", ""), "txid": res.get("_tx", "")})
	check("same order can't be granted twice", again._status == 409, str(again.get("error")))
	var after := await read_items()
	check("item unlocked after the grant (read from chain)", after == before + 1, "%d → %d" % [before, after])
	print("E2E DONE")

# The wallet hands back a transaction id that never reaches a block (the stand-in wallet doesn't send it): the page must
# say "outcome unknown" (not "failed"), and pressing the button again re-checks that transaction instead of paying again.
func run_unknown() -> void:
	check("login by signed message", await login(), player)
	await buy()
	check("no log/receipt: outcome unknown, not failed", status_label.text.begins_with("Outcome unknown: don't pay again"), status_label.text)
	var tx: String = pending.get("tx", "")
	await buy()
	check("second press re-checks the same transaction, no new payment", pending.get("tx", "") == tx and tx != "" and status_label.text.begins_with("Outcome unknown"), status_label.text)
	check("a wallet error isn't 'nothing was sent', a cancel is", wallet_error({"err": "timeout", "code": 10000.0}).begins_with("Outcome unknown") and wallet_error({"err": "CANCELED", "code": 10006.0}).ends_with("Nothing was sent."))
	if chain == "n3":
		pending["vub"] = 1                     # as if a node had shown it with a last valid block that has passed
		if rpcs.size() > 1:                    # the local test lists a dead node first
			await buy()
			check("last valid block passed, but one of two nodes doesn't answer: still not settled", pending.get("tx", "") == tx, status_label.text)
			rpcs = [rpcs[rpc_index]]; rpc_index = 0
		await buy()
		check("last valid block passed without it: settled, can buy again", pending.is_empty() and status_label.text.contains("can't be any more"), status_label.text)
	print("E2E DONE")
