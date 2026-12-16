// Checks which Transfer events NeoGo's transfer log (the data behind
// getnep17transfers / getnep11transfers) records when they come from a contract
// deployed in the same block. See knowledge/gotchas/n3-nodes-rpc.md (G199).
// Run: go test ./tests/ -v -run TestSameBlockTransfers
package tests

import (
	"testing"

	"github.com/nspcc-dev/neo-go/pkg/core/state"
	"github.com/nspcc-dev/neo-go/pkg/core/transaction"
	"github.com/nspcc-dev/neo-go/pkg/neotest"
	"github.com/nspcc-dev/neo-go/pkg/neotest/chain"
	"github.com/nspcc-dev/neo-go/pkg/util"
)

func logged(t *testing.T, e *neotest.Executor, acc, hash util.Uint160) (n17, n11 int) {
	cs := e.Chain.GetContractState(hash)
	if cs == nil {
		t.Fatalf("contract %s not deployed", hash.StringLE())
	}
	if err := e.Chain.ForEachNEP17Transfer(acc, ^uint64(0)>>1, func(tr *state.NEP17Transfer) (bool, error) {
		if tr.Asset == cs.ID {
			n17++
		}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := e.Chain.ForEachNEP11Transfer(acc, ^uint64(0)>>1, func(tr *state.NEP11Transfer) (bool, error) {
		if tr.Asset == cs.ID {
			n11++
		}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	return
}

func block(t *testing.T, e *neotest.Executor, txs ...*transaction.Transaction) {
	e.AddNewBlock(t, txs...)
	for _, tx := range txs {
		e.CheckHalt(t, tx.Hash())
	}
}

func TestSameBlockTransfers(t *testing.T) {
	bc, acc := chain.NewSingle(t)
	e := neotest.NewExecutor(t, bc, acc, acc)
	sender := e.Validator.ScriptHash()
	holder := util.Uint160{1, 2, 3}
	compile := func(name string) *neotest.Contract {
		return neotest.CompileSource(t, e.CommitteeHash, srcWithName(t, name), cfgWithName(t, name))
	}
	// A fixed system fee: neotest's estimate is a test run, which fails before the deploy.
	call := func(hash util.Uint160, method string, args ...any) *transaction.Transaction {
		return e.SignTx(t, e.NewUnsignedTx(t, hash, method, args...), 1_0000_0000, e.Validator)
	}
	got := map[string][2]int{}

	// A: mint inside _deploy (NEP-17 and NEP-11 shapes), deploy alone in its block.
	a17, a11 := compile("DeployMint"), compile("DeployMintNFT")
	block(t, e, e.NewDeployTx(t, a17, nil))
	block(t, e, e.NewDeployTx(t, a11, "nft"))
	n17, _ := logged(t, e, sender, a17.Hash)
	_, n11 := logged(t, e, sender, a11.Hash)
	got["A _deploy mint"] = [2]int{n17, n11}

	// B: deploy, then a mint in a second transaction of the same block.
	b17, b11 := compile("SameBlock"), compile("SameBlockNFT")
	block(t, e, e.NewDeployTx(t, b17, nil), call(b17.Hash, "mint", holder, 5),
		e.NewDeployTx(t, b11, "nft"), call(b11.Hash, "mintNFT", holder, []byte("t1")))
	n17, _ = logged(t, e, holder, b17.Hash)
	_, n11 = logged(t, e, holder, b11.Hash)
	got["B mint tx in the deploy block"] = [2]int{n17, n11}

	// C (control): the same mints one block later.
	block(t, e, call(b17.Hash, "mint", holder, 7), call(b11.Hash, "mintNFT", holder, []byte("t2")))
	n17, _ = logged(t, e, holder, b17.Hash)
	_, n11 = logged(t, e, holder, b11.Hash)
	got["C B's contracts, one block later (total of B + C)"] = [2]int{n17, n11}

	for k, v := range got {
		t.Logf("%-50s NEP-17 logged %d, NEP-11 logged %d", k, v[0], v[1])
	}
	lu, err := bc.GetTokenLastUpdated(sender)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("lastUpdated for A's NEP-17 asset recorded: %v", lu[bc.GetContractState(a17.Hash).ID] != 0)
	// The control must log C's two mints; A and B are what the probe reports.
	if c := got["C B's contracts, one block later (total of B + C)"]; c[0] < 1 || c[1] < 1 {
		t.Errorf("control case logged nothing: %v", got)
	}
	if a, b := got["A _deploy mint"], got["B mint tx in the deploy block"]; a == [2]int{1, 1} && b == [2]int{1, 1} {
		t.Log("same-block transfers are logged: G199 is fixed in this NeoGo version")
	} else {
		t.Log("same-block transfers are missing from the transfer log (G199 present)")
	}
}
