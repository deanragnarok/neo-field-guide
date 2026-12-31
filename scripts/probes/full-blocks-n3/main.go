// Full blocks on N3 and what a waiting transaction can do about them (G215). Local private chains only: the program
// refuses any RPC address that isn't on 127.0.0.1 and any network other than NeoGo's private one (magic 56753).
//
//	full-blocks <rpc> <folder with NeoGo's public test wallets> [auction hash, not yet started]
//
// Run by scripts/verify_full_blocks_n3.sh. wallet2 = the user, wallet3 = who gets paid, wallet4 = fills the blocks.
package main

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/nspcc-dev/neo-go/pkg/core/transaction"
	"github.com/nspcc-dev/neo-go/pkg/encoding/address"
	"github.com/nspcc-dev/neo-go/pkg/neorpc/result"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient/actor"
	"github.com/nspcc-dev/neo-go/pkg/rpcclient/gas"
	"github.com/nspcc-dev/neo-go/pkg/util"
	"github.com/nspcc-dev/neo-go/pkg/vm/opcode"
	"github.com/nspcc-dev/neo-go/pkg/vm/stackitem"
	"github.com/nspcc-dev/neo-go/pkg/wallet"
)

const privateMagic = 56753

// lifetime of the transactions below, in blocks. NeoGo's own default is validators + 2 from the current block, i.e. 3 here
// and 9 on MainNet (part g).
const lifetime = 100

var (
	c                 *rpcclient.Client
	perBlock          int
	user, payee, fill *wallet.Account
	ua, fa            *actor.Actor
	failed            bool
)

func must[T any](v T, err error) T {
	if err != nil {
		fmt.Println("  ❌", err)
		os.Exit(1)
	}
	return v
}

func check(ok bool, format string, args ...any) {
	mark := "✅"
	if !ok {
		mark, failed = "❌", true
	}
	fmt.Printf("  %s %s\n", mark, fmt.Sprintf(format, args...))
}

func account(dir, file, pass, addr string) *wallet.Account {
	w := must(wallet.NewWalletFromFile(filepath.Join(dir, file)))
	a := w.GetAccount(must(address.StringToUint160(addr)))
	must(0, a.Decrypt(pass, w.Scrypt))
	return a
}

func height() uint32 { return must(c.GetBlockCount()) - 1 }

func waitBlocks(n uint32) {
	for h := height(); height() < h+n; {
		time.Sleep(200 * time.Millisecond)
	}
}

// minedAt is the block a transaction is in, 0 if it isn't in one.
func minedAt(h util.Uint256) uint32 {
	b, err := c.GetTransactionHeight(h)
	if err != nil {
		return 0
	}
	return b
}

func waitMined(h util.Uint256, blocks uint32) uint32 {
	for end := height() + blocks; height() <= end; time.Sleep(200 * time.Millisecond) {
		if b := minedAt(h); b != 0 {
			return b
		}
	}
	return 0
}

func pooled(h util.Uint256) bool {
	for _, p := range must(c.GetRawMemPool()) {
		if p == h {
			return true
		}
	}
	return false
}

func drain() {
	for len(must(c.GetRawMemPool())) > 0 {
		time.Sleep(300 * time.Millisecond)
	}
	waitBlocks(1)
}

// flood puts enough of the smallest ordinary transactions for `blocks` full blocks into the pool. perByte 0 = the lowest fee.
func flood(blocks int, perByte int64) (size int, fee int64) {
	model := must(fa.MakeUncheckedRun([]byte{byte(opcode.RET)}, 0, nil, nil))
	size, fee = model.Size(), model.NetworkFee
	if perByte > 0 {
		fee = perByte * int64(size)
	}
	jobs := make(chan *transaction.Transaction, blocks*perBlock)
	base, height := rand.Uint32(), height()
	for i := range blocks * perBlock {
		t := transaction.New([]byte{byte(opcode.RET)}, 0)
		t.Nonce, t.ValidUntilBlock, t.Signers, t.NetworkFee = base+uint32(i), height+lifetime, model.Signers, fee
		must(0, fill.SignTx(privateMagic, t))
		jobs <- t
	}
	close(jobs)
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for t := range jobs {
				must(c.SendRawTransaction(t))
			}
		})
	}
	wg.Wait()
	return size, fee
}

type opt struct {
	perByte   int64          // network fee per byte; 0 = what calculatenetworkfee asks for
	fee       int64          // exact network fee, wins over perByte
	conflicts []util.Uint256 // hashes this one replaces
	short     bool           // NeoGo's default lifetime instead of ours
	by        *actor.Actor   // default: the user
	to        util.Uint160   // default: the payee
}

func pay(amount int64, o opt) (*transaction.Transaction, error) {
	a, to := o.by, o.to
	if a == nil {
		a = ua
	}
	if to.Equals(util.Uint160{}) {
		to = payee.ScriptHash()
	}
	var attrs []transaction.Attribute
	for _, h := range o.conflicts {
		attrs = append(attrs, transaction.Attribute{Type: transaction.ConflictsT, Value: &transaction.Conflicts{Hash: h}})
	}
	t, err := a.MakeTunedCall(gas.Hash, "transfer", attrs, func(r *result.Invoke, t *transaction.Transaction) error {
		if err := actor.DefaultCheckerModifier(r, t); err != nil {
			return err
		}
		if !o.short {
			t.ValidUntilBlock = height() + lifetime
		}
		if o.fee > 0 {
			t.NetworkFee = o.fee
		} else if o.perByte > 0 {
			// Size() has no witness yet here; one signature adds 108 bytes
			t.NetworkFee = max(t.NetworkFee, o.perByte*int64(t.Size()+108))
		}
		return nil
	}, a.Sender(), to, amount, nil)
	if err != nil {
		return nil, err
	}
	_, err = c.SendRawTransaction(t)
	return t, err
}

func received(before int64) int64 {
	return must(gas.NewReader(ua).BalanceOf(payee.ScriptHash())).Int64() - before
}
func balance() int64 { return received(0) }

func gasStr(d int64) string { return fmt.Sprintf("%.8f", float64(d)/1e8) }

func main() {
	url, dir := os.Args[1], os.Args[2]
	if !strings.HasPrefix(url, "http://127.0.0.1:") {
		fmt.Println("local chains only")
		os.Exit(2)
	}
	c = must(rpcclient.New(context.Background(), url, rpcclient.Options{}))
	must(0, c.Init())
	v := must(c.GetVersion())
	if v.Protocol.Network != privateMagic {
		fmt.Println("not the private network")
		os.Exit(2)
	}
	perBlock = int(v.Protocol.MaxTransactionsPerBlock)
	user = account(dir, "wallet2.json", "two", "NMUedC8TSV2rE17wGguSvPk9XcmHSaT275")
	payee = account(dir, "wallet3.json", "three", "NdypBhqkz2CMMnwxBgvoC9X2XjKF5axgKo")
	fill = account(dir, "wallet4.json", "four", "NPrB7BmTMYxf9UVroJp4RQExM9tqKmsHTz")
	ua, fa = must(actor.NewSimple(c, user)), must(actor.NewSimple(c, fill))
	fmt.Printf("  %s, %d transactions a block, %d ms\n", v.UserAgent, perBlock, v.Protocol.MillisecondsPerBlock)

	fmt.Println("-- a. The usual fee against blocks filled at the lowest fee")
	drain()
	size, fee := flood(5, 0)
	h0 := height()
	usual := must(pay(1, opt{}))
	fmt.Printf("     filler: %d bytes, %s GAS, %d per byte | GAS transfer: %d bytes, %s GAS, %d per byte\n",
		size, gasStr(fee), fee/int64(size), usual.Size(), gasStr(usual.NetworkFee), usual.FeePerByte())
	floor := usual.FeePerByte()
	bid := must(pay(2, opt{perByte: fee/int64(size) + fee/int64(size)/4 + 1}))
	b := waitMined(bid.Hash(), 3)
	left := minedAt(usual.Hash()) == 0
	check(b != 0 && left, "25 %% over the filler's fee per byte (%s GAS): in after %d block(s); the usual fee is still waiting", gasStr(bid.NetworkFee), b-h0)
	u := waitMined(usual.Hash(), 12)
	check(u != 0 && u > b+1, "the usual fee got in after %d blocks, when the filling stopped", u-h0)
	n := len(must(c.GetBlockByIndex(b)).Transactions)
	check(n == perBlock, "that block was full (%d transactions); filling one costs %s GAS", n, gasStr(int64(perBlock)*fee))
	fmt.Printf("     for a rough lower bound: %d datoshi per byte beats the usual transfer\n", floor+1)

	const high = 200 // datoshi per byte for the filler from here on
	const over = 260
	fmt.Println("-- b. Sent a second time, without Conflicts")
	drain()
	start := balance()
	flood(5, high)
	first := must(pay(1000, opt{}))
	second := must(pay(1000, opt{perByte: over}))
	b = waitMined(second.Hash(), 3)
	check(b != 0 && minedAt(first.Hash()) == 0, "the second, dearer one is in; the first still waits")
	check(waitMined(first.Hash(), 12) != 0 && received(start) == 2000, "then the first is mined too: paid twice (%d instead of 1000)", received(start))

	fmt.Println("-- c. Replaced with Conflicts")
	drain()
	start = balance()
	flood(5, high)
	first = must(pay(1000, opt{perByte: 60})) // enough for the 33 bytes the attribute adds
	_, err := pay(1000, opt{fee: first.NetworkFee, conflicts: []util.Uint256{first.Hash()}})
	check(err != nil, "same network fee as the first: refused (%v)", err)
	_, err = pay(1000, opt{by: fa, perByte: over, conflicts: []util.Uint256{first.Hash()}})
	check(err != nil, "from another account: refused (%v)", err)
	repl := must(pay(1000, opt{perByte: over, conflicts: []util.Uint256{first.Hash()}}))
	check(!pooled(first.Hash()), "the first leaves the pool at once")
	check(waitMined(repl.Hash(), 3) != 0, "the replacement is in the next blocks")
	_, err = c.SendRawTransaction(first)
	check(err != nil, "sending the first again: refused (%v)", err)
	drain()
	check(minedAt(first.Hash()) == 0 && received(start) == 1000, "paid once (%d)", received(start))

	fmt.Println("-- d. Replaced twice")
	for _, both := range []bool{false, true} {
		start = balance()
		flood(5, high)
		first = must(pay(1000, opt{}))
		// a careful first raise that isn't enough
		mid := must(pay(1000, opt{perByte: high / 2, conflicts: []util.Uint256{first.Hash()}}))
		names := []util.Uint256{first.Hash()}
		if both {
			names = append(names, mid.Hash())
		}
		last := must(pay(1000, opt{perByte: over, conflicts: names}))
		okLast := waitMined(last.Hash(), 3) != 0
		drain()
		got := received(start)
		if both {
			check(okLast && got == 1000 && minedAt(mid.Hash()) == 0, "third names the first AND the second: paid once (%d)", got)
		} else {
			check(okLast && got == 2000 && minedAt(mid.Hash()) != 0, "third names only the first: second and third are both mined, paid twice (%d)", got)
		}
	}

	fmt.Println("-- e. A replacement that pays more in total but less per byte than the block")
	flood(4, high)
	first = must(pay(1000, opt{}))
	h0 = height()
	small := must(pay(1000, opt{fee: first.NetworkFee * 2, conflicts: []util.Uint256{first.Hash()}}))
	waitBlocks(2)
	check(minedAt(small.Hash()) == 0, "twice the first fee (%d per byte, the block pays %d): accepted, still left out", small.FeePerByte(), high)
	drain()

	fmt.Println("-- g. NeoGo's default lifetime")
	start = balance()
	h0 = height()
	flood(5, high)
	first = must(pay(1000, opt{short: true}))
	fmt.Printf("     valid for %d blocks (1 validator here; 9 blocks on MainNet, which has 7)\n", first.ValidUntilBlock-h0)
	drain()
	check(minedAt(first.Hash()) == 0 && received(start) == 0, "left out until it expired: never mined, nothing paid")
	_, err = c.SendRawTransaction(first)
	check(err != nil, "sending it again: refused (%v)", err)

	fmt.Println("-- h. The replacement expires before the first")
	drain()
	start = balance()
	flood(5, high)
	first = must(pay(1000, opt{}))
	brief := must(pay(1000, opt{perByte: high / 2, short: true, conflicts: []util.Uint256{first.Hash()}}))
	drain()
	check(minedAt(brief.Hash()) == 0 && minedAt(first.Hash()) == 0 && height() > brief.ValidUntilBlock, "the replacement expired, neither is in a block")
	anew := must(pay(1000, opt{}))
	_, err = c.SendRawTransaction(first) // anyone who has seen it can do this
	check(err == nil, "the first is accepted again (error: %v)", err)
	check(waitMined(anew.Hash(), 3) != 0 && waitMined(first.Hash(), 3) != 0 && received(start) == 2000,
		"with a new payment after the expiry: paid twice (%d)", received(start))

	if len(os.Args) > 3 {
		auction(must(util.Uint160DecodeStringLE(strings.TrimPrefix(os.Args[3], "0x"))))
	}
	if failed {
		os.Exit(1)
	}
}

// auction: templates/n3-go-gas-auction, 30 seconds, the leader fills every block until the end.
func auction(h util.Uint160) {
	fmt.Println("-- f. The Go auction template: the leader fills every block until the end")
	oc := func(method string, args ...any) {
		t, vub, err := fa.SendCall(h, method, args...)
		must(fa.Wait(context.Background(), t, vub, err))
	}
	oc("start", 30000, 1_0000_0000, 1000_0000)
	lead := must(pay(1_0000_0000, opt{by: fa, to: h}))
	check(waitMined(lead.Hash(), 3) != 0, "leader bids 1 GAS")
	flood(14, 0)
	late := must(pay(5_0000_0000, opt{to: h}))
	b := waitMined(late.Hash(), 25)
	log := must(c.GetApplicationLog(late.Hash(), nil))
	e := log.Executions[0]
	check(b != 0 && e.VMState.String() == "FAULT" && strings.Contains(e.FaultException, "auction ended"),
		"a 5 GAS bid with the usual fee: mined after the end, %s, %q; it cost %s GAS", e.VMState, e.FaultException, gasStr(late.SystemFee+late.NetworkFee))
	st := must(ua.Call(h, "status")).Stack[0].Value().([]stackitem.Item)
	top := must(st[2].TryInteger()).Int64()
	check(top == 1_0000_0000, "the leader wins with the 1 GAS bid (top bid %s)", gasStr(top))
}
