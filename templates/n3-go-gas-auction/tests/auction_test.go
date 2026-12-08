package tests

import (
	"math/big"
	"testing"

	"github.com/nspcc-dev/neo-go/pkg/core/state"
	"github.com/nspcc-dev/neo-go/pkg/neotest"
	"github.com/nspcc-dev/neo-go/pkg/neotest/chain"
	"github.com/nspcc-dev/neo-go/pkg/util"
	"github.com/nspcc-dev/neo-go/pkg/vm/stackitem"
	"github.com/stretchr/testify/require"
)

const gasUnit = 1_0000_0000 // 1 GAS in datoshi

type env struct {
	e        *neotest.Executor
	owner    *neotest.ContractInvoker // signed by the deployer (not the committee, so validator fees don't mix into its balance)
	ownerAcc neotest.Signer
	hash     util.Uint160
	gas      *neotest.ContractInvoker
}

func setup(t *testing.T) env {
	bc, acc := chain.NewSingle(t)
	e := neotest.NewExecutor(t, bc, acc, acc)
	owner := e.NewAccount(t, 50*gasUnit) // deploy costs 10+ GAS
	ctr := neotest.CompileFile(t, owner.ScriptHash(), "../auction.go", "../auction.yml")
	e.DeployContractBy(t, owner, ctr, nil)
	return env{e: e, owner: e.NewInvoker(ctr.Hash, owner), ownerAcc: owner, hash: ctr.Hash,
		gas: e.CommitteeInvoker(e.NativeHash(t, "GasToken"))}
}

// advance adds one empty block whose timestamp is ms later than the top block.
// neotest's own blocks are only +1 ms apart, so this is how time passes.
func advance(t *testing.T, e *neotest.Executor, ms uint64) {
	b := e.NewUnsignedBlock(t)
	b.Timestamp += ms
	e.SignBlock(b)
	require.NoError(t, e.Chain.AddBlock(b))
}

// endOf: runtime.GetTime() in a tx is the timestamp of the block that holds it.
func endOf(t *testing.T, v env, startTx util.Uint256, duration uint64) uint64 {
	_, idx := v.e.GetTransaction(t, startTx)
	return v.e.GetBlockByIndex(t, idx).Timestamp + duration
}

func (v env) bid(t *testing.T, s neotest.Signer, amount int64) util.Uint256 {
	return v.gas.WithSigners(s).Invoke(t, true, "transfer", s.ScriptHash(), v.hash, amount, nil)
}

func (v env) bidFail(t *testing.T, s neotest.Signer, amount int64, msg string) {
	v.gas.WithSigners(s).InvokeFail(t, msg, "transfer", s.ScriptHash(), v.hash, amount, nil)
}

func TestStart(t *testing.T) {
	v := setup(t)
	alice := v.e.NewAccount(t)
	v.bidFail(t, alice, gasUnit, "not started")
	v.owner.WithSigners(alice).InvokeFail(t, "only owner", "start", 60_000, gasUnit, gasUnit/10)
	v.owner.InvokeFail(t, "bad parameters", "start", 0, gasUnit, gasUnit/10)
	h := v.owner.Invoke(t, stackitem.Null{}, "start", 60_000, gasUnit, gasUnit/10)
	end := endOf(t, v, h, 60_000)
	v.e.CheckTxNotificationEvent(t, h, 0, state.NotificationEvent{
		ScriptHash: v.hash, Name: "Started",
		Item: stackitem.NewArray([]stackitem.Item{stackitem.Make(end), stackitem.Make(gasUnit)}),
	})
	v.owner.InvokeFail(t, "already started", "start", 60_000, gasUnit, gasUnit/10)
}

func TestFakePaymentRefused(t *testing.T) {
	v := setup(t)
	v.owner.Invoke(t, stackitem.Null{}, "start", 60_000, gasUnit, gasUnit/10)
	alice := v.e.NewAccount(t)
	// Calling onNEP17Payment directly: caller is the entry script, not GAS.
	v.owner.WithSigners(alice).InvokeFail(t, "only GAS", "onNEP17Payment", alice.ScriptHash(), 1000*gasUnit, nil)
	// NEO is a NEP-17 token too, but not accepted.
	neo := v.e.CommitteeInvoker(v.e.NativeHash(t, "NeoToken"))
	neo.InvokeFail(t, "only GAS", "transfer", v.e.CommitteeHash, v.hash, 1, nil)
}

func TestBiddingRefundsAndFinish(t *testing.T) {
	v := setup(t)
	startTx := v.owner.Invoke(t, stackitem.Null{}, "start", 60_000, gasUnit, gasUnit/10)
	alice, bob := v.e.NewAccount(t), v.e.NewAccount(t)

	v.bidFail(t, alice, gasUnit-1, "bid below minimum")
	h := v.bid(t, alice, 2*gasUnit)
	v.e.CheckTxNotificationEvent(t, h, 1, state.NotificationEvent{ // 0 is GAS Transfer
		ScriptHash: v.hash, Name: "Bid",
		Item: stackitem.NewArray([]stackitem.Item{stackitem.NewByteArray(alice.ScriptHash().BytesBE()), stackitem.Make(2 * gasUnit)}),
	})
	v.bidFail(t, bob, 2*gasUnit+gasUnit/10-1, "bid too low")
	v.bid(t, bob, 2*gasUnit+gasUnit/10)
	v.owner.Invoke(t, 2*gasUnit, "refundOf", alice.ScriptHash())
	v.owner.Invoke(t, 0, "refundOf", bob.ScriptHash())
	v.e.CheckGASBalance(t, v.hash, big.NewInt(4*gasUnit+gasUnit/10))

	// Withdraw: only alice can, once.
	v.owner.WithSigners(bob).InvokeFail(t, "no witness", "withdraw", alice.ScriptHash())
	v.owner.WithSigners(alice).Invoke(t, 2*gasUnit, "withdraw", alice.ScriptHash())
	v.owner.WithSigners(alice).InvokeFail(t, "nothing to withdraw", "withdraw", alice.ScriptHash())
	v.e.CheckGASBalance(t, v.hash, big.NewInt(2*gasUnit+gasUnit/10))

	v.owner.InvokeFail(t, "auction still running", "finish")
	advance(t, v.e, 60_000)
	v.bidFail(t, alice, 5*gasUnit, "auction ended")

	ownerBefore := v.e.Chain.GetUtilityTokenBalance(v.ownerAcc.ScriptHash(), util.Uint160{})
	h = v.owner.WithSigners(alice).Invoke(t, stackitem.Null{}, "finish") // anyone may finish
	v.e.CheckTxNotificationEvent(t, h, 1, state.NotificationEvent{
		ScriptHash: v.hash, Name: "Finished",
		Item: stackitem.NewArray([]stackitem.Item{stackitem.NewByteArray(bob.ScriptHash().BytesBE()), stackitem.Make(2*gasUnit + gasUnit/10)}),
	})
	got := new(big.Int).Sub(v.e.Chain.GetUtilityTokenBalance(v.ownerAcc.ScriptHash(), util.Uint160{}), ownerBefore)
	require.Equal(t, int64(2*gasUnit+gasUnit/10), got.Int64())
	v.e.CheckGASBalance(t, v.hash, big.NewInt(0))
	v.owner.InvokeFail(t, "already finished", "finish")
	v.owner.Invoke(t, stackitem.NewArray([]stackitem.Item{
		stackitem.Make(endOf(t, v, startTx, 60_000)),
		stackitem.NewByteArray(bob.ScriptHash().BytesBE()),
		stackitem.Make(2*gasUnit + gasUnit/10),
		stackitem.Make(true),
	}), "status")
}

func TestFinishWithoutBids(t *testing.T) {
	v := setup(t)
	v.owner.Invoke(t, stackitem.Null{}, "start", 1000, gasUnit, 1)
	advance(t, v.e, 1000)
	h := v.owner.Invoke(t, stackitem.Null{}, "finish")
	v.e.CheckTxNotificationEvent(t, h, 0, state.NotificationEvent{
		ScriptHash: v.hash, Name: "Finished",
		Item: stackitem.NewArray([]stackitem.Item{stackitem.Null{}, stackitem.Make(0)}),
	})
}
