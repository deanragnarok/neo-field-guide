package oracleprobe

import (
	"github.com/nspcc-dev/neo-go/pkg/interop"
	"github.com/nspcc-dev/neo-go/pkg/interop/native/oracle"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

// Request asks the oracle for url, filtered by filter (JSONPath), answered via onOracleResponse.
// gasForResponse is in datoshi (minimum oracle.MinimumResponseGas = 0.1 GAS).
// It also records the tx sender, so the callback can test CheckWitness(sender).
func Request(url string, filter string, gasForResponse int) {
	ctx := storage.GetContext()
	storage.Put(ctx, "requester", runtime.GetScriptContainer().Sender)
	storage.Delete(ctx, "witness") // so a reader can tell when this request's callback has run
	oracle.Request(url, []byte(filter), "onOracleResponse", "probe", gasForResponse)
}

// RequestWithCallback lets a test pick the callback name (names starting with '_' are rejected).
func RequestWithCallback(url string, cb string) {
	oracle.Request(url, nil, cb, nil, oracle.MinimumResponseGas)
}

// OnOracleResponse is the callback. Only the Oracle native contract may call it.
func OnOracleResponse(url string, userData any, code int, result []byte) {
	if string(runtime.GetCallingScriptHash()) != string(oracle.Hash) {
		panic("only oracle")
	}
	ctx := storage.GetContext()
	// Does the original request's signer witness this callback? (depends on the request tx's witness scope)
	witness := 0
	req := storage.Get(ctx, "requester")
	if req != nil && runtime.CheckWitness(req.(interop.Hash160)) {
		witness = 1
	}
	storage.Put(ctx, "witness", witness)
	storage.Put(ctx, "code", code)
	storage.Put(ctx, "result", result)
	storage.Put(ctx, "url", url)
	storage.Put(ctx, "userData", userData.(string))
	runtime.Notify("Response", url, code, result)
}

// Last returns [code, result, url, userData, witness] of the last response (nil before any).
// witness is 1 if CheckWitness(request sender) was true inside the callback, else 0.
func Last() []any {
	ctx := storage.GetReadOnlyContext()
	return []any{storage.Get(ctx, "code"), storage.Get(ctx, "result"), storage.Get(ctx, "url"), storage.Get(ctx, "userData"), storage.Get(ctx, "witness")}
}
