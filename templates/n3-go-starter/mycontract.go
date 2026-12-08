// Package mycontract is a minimal NeoGo contract: owner set at deploy, owner-only mint,
// balances with a nil-safe read. See knowledge/concepts/go-java-contracts.md.
package mycontract

import (
	"github.com/nspcc-dev/neo-go/pkg/interop"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

const (
	ownerKey      = "o"
	balancePrefix = "b"
)

// _deploy runs once on deploy (and on update with isUpdate=true).
// The calling script hash here is ContractManagement, so use the tx sender (G53).
func _deploy(data any, isUpdate bool) {
	if isUpdate {
		return
	}
	storage.Put(storage.GetContext(), ownerKey, runtime.GetScriptContainer().Sender)
}

// Owner returns the deployer. Note: the result is a Buffer stack item (G62).
func Owner() interop.Hash160 {
	return storage.Get(storage.GetReadOnlyContext(), ownerKey).(interop.Hash160)
}

// BalanceOf returns 0 for unknown holders. Without the nil check it would return Null (G51).
func BalanceOf(holder interop.Hash160) int {
	v := storage.Get(storage.GetReadOnlyContext(), append([]byte(balancePrefix), holder...))
	if v == nil {
		return 0
	}
	return v.(int)
}

// Mint adds amount to holder's balance. Owner only.
func Mint(to interop.Hash160, amount int) {
	if !runtime.CheckWitness(Owner()) {
		panic("only owner")
	}
	if amount <= 0 {
		panic("amount must be positive")
	}
	storage.Put(storage.GetContext(), append([]byte(balancePrefix), to...), BalanceOf(to)+amount)
	runtime.Notify("Mint", to, amount)
}
