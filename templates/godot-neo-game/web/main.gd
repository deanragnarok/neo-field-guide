extends Control
# Web build: the same three patterns as the C# game (game/scripts/GameFlow.cs), in GDScript, because Godot 4.7
# can't export C# to the web. The wallet is NeoLine/MetaMask through neo_bridge.js (JavaScriptBridge); reads go
# straight to the chain's RPC (no wallet); the game server is the same one the desktop build uses.
# URL parameters: ?chain=n3|neox&server=http://…/  (&autorun=1 runs every step, used by the headless test)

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
	say("Connected to the game server (%s). Connect your wallet to log in; reading items needs no wallet." % ("N3" if chain == "n3" else "Neo X"))
	buttons.connect.disabled = false
	if params.get("autorun", "") == "1":
		await run_all()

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

# ---- plumbing ----------------------------------------------------------------------------------------
func js(method: String, args: Dictionary) -> Dictionary:
	_cb = JavaScriptBridge.create_callback(func(a): js_done.emit(JSON.parse_string(a[0])))
	bridge.callAsync(method, JSON.stringify(args), _cb)
	var r: Dictionary = await js_done
	return r

func http_json(url: String, body: Dictionary) -> Dictionary:
	var req := HTTPRequest.new()
	add_child(req)
	var err := req.request(url, ["Content-Type: application/json"], HTTPClient.METHOD_POST, JSON.stringify(body))
	if err != OK:
		req.queue_free()
		return {"error": "request failed (%d)" % err, "_status": 0}
	var res = await req.request_completed
	req.queue_free()
	var parsed = JSON.parse_string(res[3].get_string_from_utf8())
	var d: Dictionary = parsed if parsed is Dictionary else {"error": "bad response"}
	d["_status"] = res[1]
	return d

func post(path: String, body: Dictionary) -> Dictionary:
	return await http_json(server.trim_suffix("/") + path, body)

func chain_rpc(method: String, params: Array) -> Variant:
	var r := await http_json(cfg.rpc, {"jsonrpc": "2.0", "id": randi(), "method": method, "params": params})
	if r.has("error"): return null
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
		var c := await js("evmConnect", {"chainId": int(cfg.chainId), "rpc": cfg.rpc})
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
func buy() -> Dictionary:
	var order := await post("/order", {"session": session})
	if order._status != 200: say("The server refused the order: " + str(order.get("error"))); return {}
	var tx := ""
	if chain == "n3":
		var code = await chain_rpc("getcontractstate", [order.payTo])
		if code == null: say("%s is not a contract on this network: not paying it." % order.payTo); return {}
		say("Approve the payment of %s GAS in your wallet (order %s…)." % [str(float(order.price) / 1e8), order.orderId.substr(0, 8)])
		var orderB64 := Marshalls.raw_to_base64(order.orderId.hex_decode())
		var r := await js("n3Pay", {"from": player_hash, "to": order.payTo, "amount": order.price, "orderId": orderB64})
		if r.has("err"): say("Payment cancelled or refused by the wallet: " + r.err + ". Nothing was sent."); return {}
		tx = r.ok.txid if r.ok is Dictionary else str(r.ok)
		say("Payment sent (%s). Waiting for the next block (about 15 s on N3)…" % tx)
		var log = null
		for i in 60:
			log = await chain_rpc("getapplicationlog", [tx])
			if log != null: break
			await get_tree().create_timer(1.0).timeout
		if log == null or log.executions[0].vmstate != "HALT": say("The payment failed on chain; nothing was bought."); return {}
	else:
		var code = await chain_rpc("eth_getCode", [order.payTo, "latest"])
		if code == null or str(code).length() <= 2: say("%s has no code on this chain: not paying it." % order.payTo); return {}
		var block = await chain_rpc("eth_getBlockByNumber", ["latest", false])
		var base: int = str(block.get("baseFeePerGas", "0x4a817c800")).hex_to_int()
		var tip: int = 20_000_000_000                                  # Neo X minimum tip (G7)
		var cap: int = max(40_000_000_000, 2 * base + tip)
		var data: String = "0x8609cad1" + str(order.orderId).rpad(64, "0")         # pay(bytes32)
		say("Approve the payment of %s GAS in your wallet (tip 20 gwei, max %d gwei)." % [str(float(order.price) / 1e18), cap / 1_000_000_000])
		var r := await js("evmPay", {"from": player, "to": order.payTo, "value": order.price, "data": data, "tip": str(tip), "cap": str(cap)})
		if r.has("err"): say("Payment cancelled or refused by the wallet: " + r.err + ". Nothing was sent."); return {}
		tx = r.ok
		say("Payment sent (%s). Waiting for the block (a few seconds on Neo X)…" % tx)
		var rc = null
		for i in 60:
			rc = await chain_rpc("eth_getTransactionReceipt", [tx])
			if rc != null: break
			await get_tree().create_timer(1.0).timeout
		if rc == null or rc.status != "0x1": say("The payment failed on chain; nothing was bought."); return {}
	say("Payment confirmed. The game server now checks it and creates your item; that takes one more block.")
	var res := await post("/fulfil", {"session": session, "orderId": order.orderId, "txid": tx})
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
