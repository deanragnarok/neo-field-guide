// Tests live in a separate package so contract init() can't leak in (neo-go#3120).
package tests

import (
	"testing"

	"github.com/nspcc-dev/neo-go/pkg/core/state"
	"github.com/nspcc-dev/neo-go/pkg/neotest"
	"github.com/nspcc-dev/neo-go/pkg/neotest/chain"
	"github.com/nspcc-dev/neo-go/pkg/vm/stackitem"
)

func deploy(t *testing.T) (*neotest.Executor, *neotest.ContractInvoker) {
	bc, acc := chain.NewSingle(t)
	e := neotest.NewExecutor(t, bc, acc, acc)
	ctr := neotest.CompileFile(t, e.CommitteeHash, "../mycontract.go", "../mycontract.yml")
	e.DeployContract(t, ctr, nil)
	return e, e.CommitteeInvoker(ctr.Hash)
}

func TestABINames(t *testing.T) {
	bc, acc := chain.NewSingle(t)
	e := neotest.NewExecutor(t, bc, acc, acc)
	ctr := neotest.CompileFile(t, e.CommitteeHash, "../mycontract.go", "../mycontract.yml")
	want := map[string]bool{"_deploy": true, "owner": true, "balanceOf": true, "mint": true}
	for _, m := range ctr.Manifest.ABI.Methods {
		if !want[m.Name] {
			t.Errorf("unexpected ABI method %q", m.Name)
		}
		delete(want, m.Name)
	}
	if len(want) != 0 {
		t.Errorf("missing ABI methods: %v", want)
	}
}

func TestOwnerIsDeployTxSender(t *testing.T) {
	e, inv := deploy(t)
	// Hash160 read back via .(interop.Hash160) is CONVERTed to a Buffer (G62).
	inv.Invoke(t, stackitem.NewBuffer(e.CommitteeHash.BytesBE()), "owner")
}

func TestBalanceOfUnknownIsZero(t *testing.T) {
	e, inv := deploy(t)
	inv.Invoke(t, 0, "balanceOf", e.NewAccount(t).ScriptHash())
}

func TestMint(t *testing.T) {
	e, inv := deploy(t)
	user := e.NewAccount(t)
	inv.WithSigners(user).InvokeFail(t, "only owner", "mint", user.ScriptHash(), 10)
	inv.InvokeFail(t, "amount must be positive", "mint", user.ScriptHash(), 0)
	h := inv.Invoke(t, stackitem.Null{}, "mint", user.ScriptHash(), 10)
	e.CheckTxNotificationEvent(t, h, 0, state.NotificationEvent{
		ScriptHash: inv.Hash,
		Name:       "Mint",
		Item:       stackitem.NewArray([]stackitem.Item{stackitem.NewByteArray(user.ScriptHash().BytesBE()), stackitem.Make(10)}),
	})
	inv.Invoke(t, stackitem.Null{}, "mint", user.ScriptHash(), 5)
	inv.Invoke(t, 15, "balanceOf", user.ScriptHash())
}
