package main

import (
	"crypto/ed25519"
	"strings"

	"github.com/mr-tron/base58"
	"github.com/ucan-wg/go-ucan/pkg/command"
	"github.com/ucan-wg/go-ucan/pkg/policy"
)

// WG fixtures use self-describing Ed25519 did:key issuers. This identifies
// a signer only. Authority is checked against the root and each linked proof.
func signed(raw []byte, tag string) M {
	_, _, p := envelope(raw, tag, "3401ed01ed011371")
	key := must(base58.Decode(strings.TrimPrefix(p["iss"].(string), "did:key:z")))
	check(len(key) == 34 && key[0] == 237 && key[1] == 1, "Ed25519 DID")
	return service(raw, tag, ed25519.PublicKey(key[2:]))
}
func active(p M, at uint64) {
	if p["nbf"] != nil {
		check(p["nbf"].(uint64) <= at, "inactive")
	}
	if p["exp"] != nil {
		check(at < p["exp"].(uint64), "expired")
	}
}
func chain(b M) M {
	raw := b["raw"].([]byte)
	tag := b["tag"].(string)
	check(tag == inv || tag == dlg || tag == ack, "envelope type")
	p := signed(raw, tag)
	if tag == inv {
		at := b["at"].(uint64)
		active(p, at)
		links, proofs := p["prf"].(L), b["proofs"].(L)
		eq(len(links), len(proofs))
		next := p["sub"].(string)
		cmd := must(command.Parse(p["cmd"].(string)))
		for n, v := range proofs {
			proof := v.([]byte)
			eq(links[n], link(proof))
			d := signed(proof, dlg)
			active(d, at)
			eq(d["iss"], next)
			check(d["sub"] == p["sub"] || (n > 0 && d["sub"] == nil), "subject")
			next = d["aud"].(string)
			check(must(command.Parse(d["cmd"].(string))).Covers(cmd), "scope")
			rules := must(policy.FromIPLD(node(d["pol"])))
			ok, _ := rules.Match(node(p["args"]))
			check(ok, "policy")
		}
		eq(p["iss"], next)
	}
	return M{"cid": id(raw)}
}
