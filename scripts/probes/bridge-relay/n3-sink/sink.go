// Package bridgesink is a devnet-only N3 test contract for the bridge probes: it accepts any NEP-17 payment
// (so token/native claimables addressed to it can be claimed) and records calls made through the message bridge.
package bridgesink

import (
	"github.com/nspcc-dev/neo-go/pkg/interop"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

// OnNEP17Payment accepts every token.
func OnNEP17Payment(from interop.Hash160, amount int, data any) {
	runtime.Notify("Paid", runtime.GetCallingScriptHash(), from, amount)
}

// Record stores msg and emits Recorded(caller, msg); returns the length of msg.
func Record(msg []byte) int {
	caller := runtime.GetCallingScriptHash()
	storage.Put(storage.GetContext(), "last", msg)
	runtime.Notify("Recorded", caller, msg)
	return len(msg)
}

// Last returns the last recorded message.
func Last() []byte {
	return storage.Get(storage.GetReadOnlyContext(), "last").([]byte)
}

// Fail always aborts (to see what a failed cross-chain call does).
func Fail() {
	panic("sink: fail on purpose")
}
