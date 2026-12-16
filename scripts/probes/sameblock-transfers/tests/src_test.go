package tests

import (
	"bytes"
	"io"
	"os"
	"strings"
	"testing"

	"github.com/nspcc-dev/neo-go/pkg/compiler"
	"github.com/nspcc-dev/neo-go/pkg/smartcontract"
	"github.com/nspcc-dev/neo-go/pkg/smartcontract/manifest"
)

// srcWithName returns the probe source; the name goes into the manifest, so each
// copy deployed by the same sender gets its own hash.
func srcWithName(t *testing.T, _ string) io.Reader {
	b, err := os.ReadFile("../contract/token.go")
	if err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(b)
}

// cfgWithName declares Transfer with 3 parameters (NEP-17 shape), or 4 (NEP-11
// shape) when the name ends in "NFT": Huyao NeoGo checks each emitted
// notification against the manifest.
func cfgWithName(_ *testing.T, name string) *compiler.Options {
	p := func(n string, typ smartcontract.ParamType) compiler.HybridParameter {
		return compiler.HybridParameter{Parameter: manifest.Parameter{Name: n, Type: typ}}
	}
	params := []compiler.HybridParameter{p("from", smartcontract.Hash160Type), p("to", smartcontract.Hash160Type), p("amount", smartcontract.IntegerType)}
	if strings.HasSuffix(name, "NFT") {
		params = append(params, p("tokenId", smartcontract.ByteArrayType))
	}
	return &compiler.Options{Name: name, NoEventsCheck: true, NoPermissionsCheck: true,
		ContractEvents: []compiler.HybridEvent{{Name: "Transfer", Parameters: params}}}
}
