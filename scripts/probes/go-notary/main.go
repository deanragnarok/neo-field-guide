// Notary (P2P signature collection) probe for a single-node NeoGo privnet with P2PSigExtensions and the
// notary service enabled (scripts/verify_notary.sh starts one).
//
// Parties: A = NeoGo's public privnet wallet2.json (password "two"), B = wallet3.json ("three"),
// D = wallet1_solo.json single-sig account ("one"). Nothing is created; keys stay in memory, nothing is printed.
// Checks: FEE (Policy attribute fee of NotaryAssisted), deposit rules, a 2-of-2 multisig "treasury" (A+B)
// spending GAS through two separate notary requests that the service merges, the fallback path when
// only one party signs, and withdraw before/after the lock expires.
// Usage: go run . <rpc> <wallets dir>     Exit code 0 only if every check passed.
package main

import (
	"context"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nspcc-dev/neo-go/pkg/core/state"
	"github.com/nspcc-dev/neo-go/pkg/core/transaction"
	"github.com/nspcc-dev/neo-go/pkg/crypto/keys"
	"github.com/nspcc-dev/neo-go/pkg/encoding/address"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient/actor"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient/gas"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient/invoker"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient/notary"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient/policy"
	"github.com/nspcc-dev/neo-go/pkg/util"
	"github.com/nspcc-dev/neo-go/pkg/vm/vmstate"
	"github.com/nspcc-dev/neo-go/pkg/wallet"
)

var ok = true

func check(label string, cond bool, detail string) {
	ok = ok && cond
	mark := "  ✅ "
	if !cond {
		mark = "  ❌ "
	}
	if detail != "" {
		label += " (" + detail + ")"
	}
	fmt.Println(mark + label)
}

func must[T any](v T, err error) T {
	if err != nil {
		fmt.Println("  ❌ fatal:", err)
		os.Exit(1)
	}
	return v
}

// load returns the first single-signature account of a NEP-6 wallet, decrypted.
func load(path, pass string) *wallet.Account {
	w := must(wallet.NewWalletFromFile(path))
	for _, a := range w.Accounts {
		if len(a.Contract.Parameters) == 1 {
			if err := a.Decrypt(pass, w.Scrypt); err != nil {
				fmt.Println("  ❌ fatal: decrypt", filepath.Base(path), "failed")
				os.Exit(1)
			}
			return a
		}
	}
	fmt.Println("  ❌ fatal: no single-sig account in", path)
	os.Exit(1)
	return nil
}

func gasf(v int64) string { return fmt.Sprintf("%.8f GAS", float64(v)/1e8) }

func main() {
	rpc, dir := os.Args[1], os.Args[2]
	ctx := context.Background()
	c := must(rpcclient.New(ctx, rpc, rpcclient.Options{}))
	must(0, c.Init())
	inv := invoker.New(c, nil)
	nr := notary.NewReader(inv)
	gr := gas.NewReader(inv)
	height := func() uint32 { return must(c.GetBlockCount()) - 1 }
	waitHeight := func(h uint32) {
		for i := 0; i < 600 && height() < h; i++ {
			time.Sleep(500 * time.Millisecond)
		}
	}

	A := load(filepath.Join(dir, "wallet2.json"), "two")
	B := load(filepath.Join(dir, "wallet3.json"), "three")
	D := load(filepath.Join(dir, "wallet1_solo.json"), "one")
	actA, actB, actD := must(actor.NewSimple(c, A)), must(actor.NewSimple(c, B)), must(actor.NewSimple(c, D))

	// 0. Parameters
	fee := must(policy.NewReader(inv).GetAttributeFee(transaction.NotaryAssistedT))
	delta := must(nr.GetMaxNotValidBeforeDelta())
	fmt.Printf("    FEE = Policy.getAttributeFee(NotaryAssisted) = %s, MaxNotValidBeforeDelta = %d, height %d\n", gasf(fee), delta, height())

	// 1. Deposits
	h := height()
	_, err := gas.New(actB).TransferTransaction(B.ScriptHash(), notary.Hash, big.NewInt(fee), &notary.OnNEP17PaymentData{Till: h + 1000})
	check("first deposit of 1 × FEE is refused (test run FAULTs, nothing sent)", err != nil && strings.Contains(err.Error(), "FAULT"), firstLine(err))
	for _, p := range []struct {
		n string
		a *actor.Actor
		acc *wallet.Account
	}{{"A", actA, A}, {"B", actB, B}} {
		res, err := waitOn(ctx, p.a)(gas.New(p.a).Transfer(p.acc.ScriptHash(), notary.Hash, big.NewInt(2_0000_0000), &notary.OnNEP17PaymentData{Till: h + 1000}))
		bal := must(nr.BalanceOf(p.acc.ScriptHash()))
		exp := must(nr.ExpirationOf(p.acc.ScriptHash()))
		check("deposit 2 GAS for "+p.n+" (GAS transfer to Notary, data [null, till])", err == nil && res.VMState == vmstate.Halt && bal.Int64() == 2_0000_0000 && exp == h+1000,
			fmt.Sprintf("balanceOf %s, expirationOf %d", gasf(bal.Int64()), exp))
	}
	_, err = gas.New(actA).TransferTransaction(A.ScriptHash(), notary.Hash, big.NewInt(1_0000_0000), &notary.OnNEP17PaymentData{Till: h + 10})
	check("top-up with a lower till than the current lock is refused", err != nil && strings.Contains(err.Error(), "FAULT"), firstLine(err))

	// 2. Treasury: 2-of-2 multisig of A and B, funded with 50 GAS by A
	pubs := keys.PublicKeys{A.PublicKey(), B.PublicKey()}
	// Each party's view of the treasury: its own account (loaded again) turned into the 2-of-2 multisig.
	mA, mB := load(filepath.Join(dir, "wallet2.json"), "two"), load(filepath.Join(dir, "wallet3.json"), "three")
	must(0, mA.ConvertMultisig(2, pubs))
	must(0, mB.ConvertMultisig(2, pubs))
	M := mA.ScriptHash()
	res, err := waitOn(ctx, actA)(gas.New(actA).Transfer(A.ScriptHash(), M, big.NewInt(50_0000_0000), nil))
	check("fund 2-of-2 treasury "+address.Uint160ToString(M)+" with 50 GAS", err == nil && res.VMState == vmstate.Halt, "")
	// Recipient: a fixed key-less hash (not D: on this privnet D is the committee key and earns GAS every block).
	C := util.Uint160{0xc0, 0xff, 0xee}

	// 3. Both parties sign their own copy of one main tx and send separate notary requests
	sA := []actor.SignerAccount{{Signer: transaction.Signer{Account: M, Scopes: transaction.CalledByEntry}, Account: mA}}
	sB := []actor.SignerAccount{{Signer: transaction.Signer{Account: M, Scopes: transaction.CalledByEntry}, Account: mB}}
	nA, nB := must(notary.NewActor(c, sA, A)), must(notary.NewActor(c, sB, B))
	c0 := must(gr.BalanceOf(C))
	bc := must(c.GetBlockCount())
	unsigned := must(nA.MakeUnsignedCall(gas.Hash, "transfer", nil, M, C, big.NewInt(10_0000_0000), nil))
	// G84: MakeUnsigned* doesn't apply the notary actor's VUB extension (only MakeCall/MakeRun do), so the
	// main tx would live only validators+1 blocks. Extend it before sharing the tx with the other party.
	check("G84: notary Actor.MakeUnsignedCall leaves VUB = blockCount + validators + 1 (no MaxNotValidBeforeDelta)",
		unsigned.ValidUntilBlock <= bc+2 && unsigned.ValidUntilBlock >= bc+1, fmt.Sprintf("blockCount %d, VUB %d", bc, unsigned.ValidUntilBlock))
	unsigned.ValidUntilBlock += delta
	txA := must(transaction.NewTransactionFromBytes(unsigned.Bytes()))
	txB := must(transaction.NewTransactionFromBytes(unsigned.Bytes()))
	must(0, nA.Sign(txA))
	must(0, nB.Sign(txB))
	attr := txA.GetAttributes(transaction.NotaryAssistedT)
	nk := attr[0].Value.(*transaction.NotaryAssisted).NKeys
	fmt.Printf("    main tx %s: signers [treasury, Notary], NotaryAssisted NKeys=%d, VUB %d (height %d), netfee %s, sysfee %s\n",
		txA.Hash().StringLE(), nk, txA.ValidUntilBlock, height(), gasf(txA.NetworkFee), gasf(txA.SystemFee))
	_, _, err = actA.Send(must(transaction.NewTransactionFromBytes(txA.Bytes())))
	check("the half-signed main tx can't be sent as a normal tx", err != nil, firstLine(err))
	mh, fA, vub, errA := nA.Notarize(txA, nil)
	check("party A: submitnotaryrequest accepted", errA == nil, firstLine(errA))
	_, fB, _, errB := nB.Notarize(txB, nil)
	check("party B: submitnotaryrequest accepted (different fallback)", errB == nil && !fA.Equals(fB), firstLine(errB))
	res, err = nA.WaitSuccess(mh, fA, vub, nil)
	c1 := must(gr.BalanceOf(C))
	check("notary service completed the main tx: HALT, treasury paid 10 GAS", err == nil && res.Container.Equals(mh) && new(big.Int).Sub(c1, c0).Int64() == 10_0000_0000,
		fmt.Sprintf("%v", err))
	if err == nil {
		tx := must(c.GetRawTransaction(mh))
		extra := int64(nk+1) * fee
		fmt.Printf("    final main tx: %d witnesses, multisig invocation %d bytes (2 sigs), netfee %s of which (NKeys+1)×FEE = %s\n",
			len(tx.Scripts), len(tx.Scripts[0].InvocationScript), gasf(tx.NetworkFee), gasf(extra))
		check("netfee includes (NKeys+1) × FEE", tx.NetworkFee > extra, gasf(tx.NetworkFee-extra)+" besides")
		check("deposits untouched when the main tx wins", must(nr.BalanceOf(A.ScriptHash())).Int64() == 2_0000_0000 && must(nr.BalanceOf(B.ScriptHash())).Int64() == 2_0000_0000, "")
	}

	// 4. Fallback: only A signs; short lifetime so NotValidBefore comes quickly
	u2 := must(nA.MakeUnsignedCall(gas.Hash, "transfer", nil, M, C, big.NewInt(5_0000_0000), nil))
	u2.ValidUntilBlock = height() + 20
	must(0, nA.Sign(u2))
	depA0 := must(nr.BalanceOf(A.ScriptHash())).Int64()
	mh2, fh2, vub2, err := nA.Notarize(u2, nil)
	check("fallback case: only A submits", err == nil, firstLine(err))
	fbtx := waitTx(c, fh2, vub2)
	res, err = nA.WaitSuccess(mh2, fh2, vub2, nil)
	depA1 := must(nr.BalanceOf(A.ScriptHash())).Int64()
	if fbtx != nil {
		nvb := fbtx.GetAttributes(transaction.NotValidBeforeT)[0].Value.(*transaction.NotValidBefore).Height
		h2 := must(c.GetTransactionHeight(fh2))
		fmt.Printf("    fallback tx in block %d (NotValidBefore %d, VUB %d): sender %s, netfee %s, sysfee %s\n",
			h2, nvb, vub2, fbtx.Sender().StringLE(), gasf(fbtx.NetworkFee), gasf(fbtx.SystemFee))
		check("fallback tx on chain, sender = Notary contract; WaitSuccess → ErrFallbackAccepted", fbtx.Sender().Equals(notary.Hash) && err == notary.ErrFallbackAccepted, fmt.Sprintf("%v", err))
		check("A's deposit paid the fallback fees", depA0-depA1 == fbtx.NetworkFee+fbtx.SystemFee, "deposit "+gasf(depA0)+" → "+gasf(depA1))
		_, e := c.GetTransactionHeight(mh2)
		check("main tx never made it on chain (Conflicts)", e != nil, "")
	} else {
		check("fallback tx on chain", false, fmt.Sprintf("WaitSuccess: %v", err))
	}

	// No deposit: D has none yet, so its request is refused
	sD := []actor.SignerAccount{{Signer: transaction.Signer{Account: D.ScriptHash(), Scopes: transaction.CalledByEntry}, Account: D}}
	nDn := must(notary.NewActor(c, sD, D))
	_, _, _, err = nDn.Notarize(nDn.MakeCall(gas.Hash, "balanceOf", D.ScriptHash()))
	check("request from an account without a deposit is refused", err != nil, firstLine(err))

	// 5. Withdraw: D deposits with a short lock
	h = height()
	_, err = waitOn(ctx, actD)(gas.New(actD).Transfer(D.ScriptHash(), notary.Hash, big.NewInt(1_0000_0000), &notary.OnNEP17PaymentData{Till: h + 3}))
	check("D deposits 1 GAS locked till height+3", err == nil, firstLine(err))
	nD := notary.New(actD)
	r := must(actD.Call(notary.Hash, "withdraw", D.ScriptHash(), nil))
	check("withdraw before the lock expires returns false (HALT)", r.State == "HALT" && len(r.Stack) == 1 && !must(r.Stack[0].TryBool()), r.State)
	_, err = nD.WithdrawTransaction(D.ScriptHash(), D.ScriptHash())
	check("…so NeoGo's Withdraw helper (call + ASSERT) refuses it in the test run", err != nil && strings.Contains(err.Error(), "ASSERT"), firstLine(err))
	waitHeight(h + 4)
	d0 := must(gr.BalanceOf(D.ScriptHash()))
	res, err = waitOn(ctx, actD)(nD.Withdraw(D.ScriptHash(), D.ScriptHash()))
	check("withdraw after expiry: HALT, deposit gone", err == nil && res.VMState == vmstate.Halt && must(nr.BalanceOf(D.ScriptHash())).Sign() == 0,
		fmt.Sprintf("D GAS %s → %s", gasf(d0.Int64()), gasf(must(gr.BalanceOf(D.ScriptHash())).Int64())))

	if ok {
		os.Exit(0)
	}
	os.Exit(1)
}

// waitOn lets a call returning (hash, vub, err) be passed straight to Actor.Wait.
func waitOn(ctx context.Context, a *actor.Actor) func(util.Uint256, uint32, error) (*state.AppExecResult, error) {
	return func(h util.Uint256, v uint32, err error) (*state.AppExecResult, error) { return a.Wait(ctx, h, v, err) }
}

func waitTx(c *rpcclient.Client, h util.Uint256, vub uint32) *transaction.Transaction {
	for i := 0; i < 240; i++ {
		if _, err := c.GetTransactionHeight(h); err == nil {
			return must(c.GetRawTransaction(h))
		}
		if n, _ := c.GetBlockCount(); n > vub+1 {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return nil
}

func firstLine(err error) string {
	if err == nil {
		return ""
	}
	s := err.Error()
	if len(s) > 160 {
		s = s[:160] + "…"
	}
	return strings.SplitN(s, "\n", 2)[0]
}
