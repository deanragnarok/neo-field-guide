package probe

import (
	"github.com/nspcc-dev/neo-go/pkg/interop/iterator"
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

// Fill writes n items under prefix "i" (key "i"+index byte pair, value = index).
func Fill(n int) {
	ctx := storage.GetContext()
	for i := 0; i < n; i++ {
		storage.Put(ctx, append([]byte("i"), byte(i>>8), byte(i&0xff)), i)
	}
}

// Items returns an iterator over the stored values, in key order.
func Items() iterator.Iterator {
	return storage.Find(storage.GetReadOnlyContext(), []byte("i"), storage.ValuesOnly)
}
