// Fixture-only bridge. No wallet, resolver network or production signer.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"

	"github.com/fil-forge/ucantone/ipld/datamodel"
	"github.com/fil-forge/ucantone/multikey"
	"github.com/fil-forge/ucantone/multikey/ed25519"
	"github.com/fil-forge/ucantone/ucan"
	"github.com/fil-forge/ucantone/ucan/receipt"
	"github.com/fil-forge/ucantone/validator"
	"github.com/ipfs/go-cid"
	cbg "github.com/whyrusleeping/cbor-gen"
)

type funcResult func(ucan.Issuer, cid.Cid, cbg.CBORMarshaler, ...receipt.Option) (*receipt.Receipt, error)
type sample struct {
	ID, Issuer, Task string
	Wire             []byte
}
type result struct {
	ID, Status  string
	OK, Failure []byte
}

func check(s sample) result {
	r := result{ID: s.ID, Status: "decode"}
	token, err := receipt.Decode(s.Wire)
	if err != nil || !bytes.Equal(token.Bytes(), s.Wire) {
		return r
	}
	// The native validator checks the issuer's signature and expiration.
	// The surrounding application must supply its expected issuer and task.
	if err := validator.ValidateReceipt(context.Background(), token, validator.WithValidationTime(1900000000)); err != nil {
		r.Status = "invalid"
	} else if token.Issuer().String() != s.Issuer {
		r.Status = "issuer"
	} else if token.Ran().String() != s.Task {
		r.Status = "task"
	} else {
		r.Status = "verified"
		r.OK, r.Failure = token.Out().Unpack()
	}
	return r
}

func run() error {
	var input struct {
		Task  string
		Cases []sample
	}
	if err := json.NewDecoder(os.Stdin).Decode(&input); err != nil {
		return err
	}
	var results []result
	for _, s := range input.Cases {
		results = append(results, check(s))
	}
	task, err := cid.Parse(input.Task)
	if err != nil {
		return err
	}
	// Public deterministic fixture seed shared with tests/fixture.ts.
	key, err := ed25519.FromRaw(bytes.Repeat([]byte{3}, 32))
	if err != nil {
		return err
	}
	issuer := multikey.KeyIssuer(key)
	var generated [][]byte
	for i, issue := range []funcResult{receipt.IssueOK, receipt.IssueErr, receipt.IssueOK} {
		size := 16
		if i == 2 {
			size = 12
		} // valid UCANtone variant outside the lab profile
		token, err := issue(issuer, task, &datamodel.Map{}, receipt.WithNonce(bytes.Repeat([]byte{byte(i + 1)}, size)), receipt.WithIssuedAt(1899999900), receipt.WithExpiration(1900000060))
		if err != nil {
			return err
		}
		if err := validator.ValidateReceipt(context.Background(), token, validator.WithValidationTime(1900000000)); err != nil {
			return err
		}
		generated = append(generated, token.Bytes())
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"results": results, "generated": generated})
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
