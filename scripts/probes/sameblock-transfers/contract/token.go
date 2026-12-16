// Package token is a probe, not a token: it only emits NEP-17-shaped and
// NEP-11-shaped Transfer events so the node's transfer log can be checked.
package token

import (
	"github.com/nspcc-dev/neo-go/pkg/interop"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
)

// _deploy mints at deploy time, like a token that issues its supply to the deployer.
// Deploy data "nft" makes it emit the NEP-11 shape (the manifest must declare that one).
func _deploy(data any, isUpdate bool) {
	if isUpdate {
		return
	}
	sender := runtime.GetScriptContainer().Sender
	if data == "nft" {
		runtime.Notify("Transfer", nil, sender, 1, []byte("deploy"))
		return
	}
	runtime.Notify("Transfer", nil, sender, 100)
}

// Mint emits a NEP-17-shaped Transfer.
func Mint(to interop.Hash160, amount int) {
	runtime.Notify("Transfer", nil, to, amount)
}

// MintNFT emits a NEP-11-shaped Transfer (4 items: from, to, amount, tokenId).
func MintNFT(to interop.Hash160, id []byte) {
	runtime.Notify("Transfer", nil, to, 1, id)
}
