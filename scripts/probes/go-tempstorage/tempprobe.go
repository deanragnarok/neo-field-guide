// Package tempprobe exercises Huyao's TemporaryStorage native contract and System.Storage.FindWithStart.
// Needs a Neo >= 3.11.2 chain with HF_Huyao active, and NeoGo's interop package from master
// (tempstorage + FindWithStart are not in neo-go v0.123.0). See recipes/n3-temporary-storage.md.
package tempprobe

import (
	"github.com/nspcc-dev/neo-go/pkg/interop"
	"github.com/nspcc-dev/neo-go/pkg/interop/iterator"
	"github.com/nspcc-dev/neo-go/pkg/interop/native/tempstorage"
	"github.com/nspcc-dev/neo-go/pkg/interop/runtime"
	"github.com/nspcc-dev/neo-go/pkg/interop/storage"
)

// Now returns the current (persisting) block timestamp in milliseconds: what validTill is compared to.
func Now() int {
	return runtime.GetTime()
}

// PutTemp stores key/value in temporary storage for ttlMs milliseconds and returns validTill.
func PutTemp(key, value []byte, ttlMs int) int {
	validTill := runtime.GetTime() + ttlMs
	tempstorage.Put(key, value, validTill)
	return validTill
}

// PutTempAt stores key/value with an absolute validTill (ms), to test the limits.
func PutTempAt(key, value []byte, validTill int) {
	tempstorage.Put(key, value, validTill)
}

// PutPerm stores key/value in ordinary (permanent) contract storage, for fee comparison.
func PutPerm(key, value []byte) {
	storage.Put(storage.GetContext(), key, value)
}

// GetTemp reads the calling contract's (this contract's) temporary value; nil when missing or expired.
func GetTemp(key []byte) []byte {
	return tempstorage.Get(key)
}

// GetExp returns validTill of a live record, 0 when missing or expired.
func GetExp(key []byte) int {
	return tempstorage.GetExpiration(key)
}

// GetOther reads another contract's temporary value (any contract can read any contract's records).
func GetOther(hash interop.Hash160, key []byte) []byte {
	return tempstorage.GetByHash(hash, key)
}

// Renew sets a new validTill = now + ttlMs on an existing live record.
func Renew(key []byte, ttlMs int) int {
	validTill := runtime.GetTime() + ttlMs
	tempstorage.Renew(key, validTill)
	return validTill
}

// Del removes a temporary record.
func Del(key []byte) {
	tempstorage.Delete(key)
}

// ListTemp returns the live temporary keys under prefix (prefix removed).
func ListTemp(prefix []byte) []any {
	res := []any{}
	it := tempstorage.Find(prefix, storage.KeysOnly|storage.RemovePrefix)
	for iterator.Next(it) {
		res = append(res, iterator.Value(it))
	}
	return res
}

// Scan returns permanent-storage keys under prefix, starting at prefix+start (inclusive), via FindWithStart.
func Scan(prefix, start []byte, backwards bool) []any {
	opts := storage.KeysOnly | storage.RemovePrefix
	if backwards {
		opts |= storage.Backwards
	}
	res := []any{}
	it := storage.FindWithStart(storage.GetReadOnlyContext(), prefix, start, opts)
	for iterator.Next(it) {
		res = append(res, iterator.Value(it))
	}
	return res
}

// ScanLocal is Scan through System.Storage.Local.FindWithStart (no context).
func ScanLocal(prefix, start []byte) []any {
	res := []any{}
	it := storage.LocalFindWithStart(prefix, start, storage.KeysOnly|storage.RemovePrefix)
	for iterator.Next(it) {
		res = append(res, iterator.Value(it))
	}
	return res
}

// Fill writes n permanent keys prefix+byte(i) (i = 0..n-1) with value byte(i), for the Scan tests.
func Fill(prefix []byte, n int) {
	ctx := storage.GetContext()
	for i := 0; i < n; i++ {
		k := append(prefix, byte(i))
		storage.Put(ctx, k, []byte{byte(i)})
	}
}
