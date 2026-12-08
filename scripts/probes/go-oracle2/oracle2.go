// Package oracleprobe2 checks what a real oracle node delivers to a callback, one stored answer per tag.
// Used by scripts/verify_oracle_csharp.sh (C# OracleService plugin on neo-cli privnets).
package oracleprobe2

import (
	"github.com/nspcc-dev/neo-go/pkg/interop/native/oracle"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

// Request asks for url with a JSONPath filter ("" = whole body); the answer is stored under tag.
// gasForResponse is in datoshi (min 0.1 GAS).
func Request(url string, filter string, tag string, gasForResponse int) {
	var f []byte
	if len(filter) > 0 {
		f = []byte(filter)
	}
	oracle.Request(url, f, "cb", tag, gasForResponse)
}

// RequestPair sends two requests for the same URL in one tx, so the oracle node handles them together.
func RequestPair(url string, filter1 string, tag1 string, filter2 string, tag2 string, gasForResponse int) {
	Request(url, filter1, tag1, gasForResponse)
	Request(url, filter2, tag2, gasForResponse)
}

// Cb is the callback; only the Oracle native contract may call it.
func Cb(url string, userData any, code int, result []byte) {
	if string(runtime.GetCallingScriptHash()) != string(oracle.Hash) {
		panic("only oracle")
	}
	ctx := storage.GetContext()
	tag := userData.(string)
	storage.Put(ctx, "c"+tag, code)
	storage.Put(ctx, "r"+tag, result)
}

// Get returns [code, result] for tag, or [nil, nil] if no answer has arrived yet.
func Get(tag string) []any {
	ctx := storage.GetReadOnlyContext()
	return []any{storage.Get(ctx, "c"+tag), storage.Get(ctx, "r"+tag)}
}
