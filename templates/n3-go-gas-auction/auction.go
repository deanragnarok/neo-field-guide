// Package auction is a single English auction paid in GAS.
//
// The owner starts it with a duration and a minimum bid. Anyone bids by
// sending GAS to the contract (NEP-17 transfer, data = nil). Each new bid must
// beat the current one by at least minIncrement. An outbid bidder is NOT paid
// back inside the bid (a contract bidder could ABORT its onNEP17Payment and
// block every later bid); the refund is credited and claimed with withdraw().
// After the end time anyone may call finish(), which pays the top bid to the
// owner.
package auction

import (
	"github.com/nspcc-dev/neo-go/pkg/interop"
	"github.com/nspcc-dev/neo-go/pkg/interop/native/gas"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

const (
	keyOwner     = "o"
	keyEnd       = "e" // end time, ms since epoch (block timestamp units)
	keyMinBid    = "m"
	keyIncrement = "i"
	keyBidder    = "b"
	keyBid       = "a"
	keyFinished  = "f"
	prefixRefund = "r"
)

func _deploy(data any, isUpdate bool) {
	if isUpdate {
		return
	}
	ctx := storage.GetContext()
	// The calling script hash here is ContractManagement, so use the tx sender (G53).
	storage.Put(ctx, keyOwner, runtime.GetScriptContainer().Sender)
}

func getInt(ctx storage.Context, key []byte) int {
	v := storage.Get(ctx, key)
	if v == nil { // missing key → nil; nil.(int) would give Null, not 0 (G51)
		return 0
	}
	return v.(int)
}

// Start opens the auction for durationMs milliseconds. Owner only, once.
func Start(durationMs, minBid, minIncrement int) {
	ctx := storage.GetContext()
	owner := storage.Get(ctx, keyOwner).(interop.Hash160)
	if !runtime.CheckWitness(owner) {
		panic("only owner")
	}
	if storage.Get(ctx, keyEnd) != nil {
		panic("already started")
	}
	if durationMs <= 0 || minBid <= 0 || minIncrement <= 0 {
		panic("bad parameters")
	}
	end := runtime.GetTime() + durationMs
	storage.Put(ctx, keyEnd, end)
	storage.Put(ctx, keyMinBid, minBid)
	storage.Put(ctx, keyIncrement, minIncrement)
	runtime.Notify("Started", end, minBid)
}

// OnNEP17Payment receives bids. Only GAS is accepted.
func OnNEP17Payment(from interop.Hash160, amount int, data any) {
	// Anyone can call this method directly with made-up arguments, so check
	// that the caller really is the GAS contract (NEP-27).
	if !runtime.GetCallingScriptHash().Equals(gas.Hash) {
		panic("only GAS")
	}
	if from == nil {
		panic("no minting into the auction") // GAS mint (claim) has from = null
	}
	ctx := storage.GetContext()
	end := getInt(ctx, []byte(keyEnd))
	if end == 0 {
		panic("not started")
	}
	if runtime.GetTime() >= end {
		panic("auction ended")
	}
	top := getInt(ctx, []byte(keyBid))
	if top == 0 {
		if amount < getInt(ctx, []byte(keyMinBid)) {
			panic("bid below minimum")
		}
	} else if amount < top+getInt(ctx, []byte(keyIncrement)) {
		panic("bid too low")
	}
	if top != 0 {
		prev := storage.Get(ctx, keyBidder).(interop.Hash160)
		k := append([]byte(prefixRefund), prev...)
		storage.Put(ctx, k, getInt(ctx, k)+top)
	}
	storage.Put(ctx, keyBidder, from)
	storage.Put(ctx, keyBid, amount)
	runtime.Notify("Bid", from, amount)
}

// Withdraw pays out everything credited to account after being outbid.
func Withdraw(account interop.Hash160) int {
	if !runtime.CheckWitness(account) {
		panic("no witness")
	}
	ctx := storage.GetContext()
	k := append([]byte(prefixRefund), account...)
	amount := getInt(ctx, k)
	if amount == 0 {
		panic("nothing to withdraw")
	}
	storage.Delete(ctx, k) // clear before the external call
	if !gas.Transfer(runtime.GetExecutingScriptHash(), account, amount, nil) {
		panic("GAS transfer failed") // transfer returns false instead of throwing (G12)
	}
	runtime.Notify("Withdrawn", account, amount)
	return amount
}

// Finish closes the auction after its end time and pays the top bid to the owner.
func Finish() {
	ctx := storage.GetContext()
	end := getInt(ctx, []byte(keyEnd))
	if end == 0 {
		panic("not started")
	}
	if runtime.GetTime() < end {
		panic("auction still running")
	}
	if storage.Get(ctx, keyFinished) != nil {
		panic("already finished")
	}
	storage.Put(ctx, keyFinished, true)
	top := getInt(ctx, []byte(keyBid))
	var winner interop.Hash160
	if top > 0 {
		winner = storage.Get(ctx, keyBidder).(interop.Hash160)
		owner := storage.Get(ctx, keyOwner).(interop.Hash160)
		if !gas.Transfer(runtime.GetExecutingScriptHash(), owner, top, nil) {
			panic("GAS transfer failed")
		}
	}
	runtime.Notify("Finished", winner, top)
}

// Status returns [endTime, topBidder (or null), topBid, finished].
func Status() []any {
	ctx := storage.GetReadOnlyContext()
	return []any{
		getInt(ctx, []byte(keyEnd)),
		storage.Get(ctx, keyBidder),
		getInt(ctx, []byte(keyBid)),
		storage.Get(ctx, keyFinished) != nil,
	}
}

// RefundOf is what account can withdraw.
func RefundOf(account interop.Hash160) int {
	return getInt(storage.GetReadOnlyContext(), append([]byte(prefixRefund), account...))
}

// Owner returns the account that deployed the contract.
func Owner() interop.Hash160 {
	return storage.Get(storage.GetReadOnlyContext(), keyOwner).(interop.Hash160)
}
