package main

import (
	"bytes"
	"strconv"
	"strings"

	secp "github.com/decred/dcrd/dcrec/secp256k1/v4"
	recovery "github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

// Offline draft fixture checker. Domain inputs come from the test harness. No capability or spending decision is returned.
func shared(b M) M {
	tag := b["tag"].(string)
	check(tag == dlg || tag == inv, "tag")
	sig, body, p := envelope(b["raw"].([]byte), tag, "3401ec01e7011b92ce03")
	chain := b["chain"].(uint64)
	contract := b["contract"].([]byte)
	check(len(contract) == 20, "contract")
	domain := k(bytes.Join([][]byte{kh("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), kh("UCAN"), kh("1"), word(chain), append(make([]byte, 12), contract...)}, nil))
	text := func(key string) []byte {
		if p[key] == nil {
			check((tag == dlg && key == "sub") || (tag == inv && key == "aud"), "string")
			return kh("")
		}
		return kh(p[key].(string))
	}
	time := func(key string) uint64 {
		if p[key] == nil {
			return 0
		}
		n := p[key].(uint64)
		check(n < 1<<53, "time")
		return n
	}
	_, hasExpiry := p["exp"]
	check(hasExpiry, "missing exp")
	nonce := k(p["nonce"].([]byte))
	var fields [][]byte
	if tag == dlg {
		meta := word(0)
		if v, ok := p["meta"]; ok {
			meta = k(pack(v))
		}
		fields = [][]byte{
			kh("UcanDelegation(bytes32 sigPayloadHash,string iss,string aud,string sub,string cmd,bytes nonce,uint64 nbf,uint64 exp,bytes32 policyHash,bytes32 metaHash)"),
			k(body),
			text("iss"),
			text("aud"),
			text("sub"),
			text("cmd"),
			nonce,
			word(time("nbf")),
			word(time("exp")),
			k(pack(p["pol"])),
			meta,
		}
	} else {
		for _, v := range p["prf"].(L) {
			linkString(v)
		}
		fields = [][]byte{
			kh("UcanInvocation(bytes32 sigPayloadHash,string iss,string sub,string aud,string cmd,bytes nonce,uint64 exp,uint64 iat,bytes32 argsHash,bytes32 prfHash)"),
			k(body),
			text("iss"),
			text("sub"),
			text("aud"),
			text("cmd"),
			nonce,
			word(time("exp")),
			word(time("iat")),
			k(pack(p["args"])),
			k(pack(p["prf"])),
		}
	}
	digest := k(bytes.Join([][]byte{{25, 1}, domain, k(bytes.Join(fields, nil))}, nil))
	check(len(sig) == 65 && (sig[64] == 27 || sig[64] == 28), "recovery")
	var s secp.ModNScalar
	check(!s.SetByteSlice(sig[32:64]) && !s.IsOverHalfOrder(), "signature form")
	pub, _, err := recovery.RecoverCompact(append([]byte{sig[64]}, sig[:64]...), digest)
	if err != nil {
		panic(err)
	}
	addr := address(pub)
	iss := p["iss"].(string)
	prefix := "did:pkh:eip155:" + strconv.FormatUint(chain, 10) + ":"
	check(strings.HasPrefix(iss, prefix) && strings.EqualFold(iss[len(prefix):], addr), "signer_mismatch")
	if tag == dlg {
		now := b["at"].(uint64)
		check(time("nbf") <= now, "not_yet_valid")
		check(p["exp"] == nil || now <= time("exp"), "expired")
	}
	return M{"digest": "0x" + hx(digest), "signer": addr, "sigPayloadHash": "0x" + hx(k(body))}
}

// Loop v0.2.1 fixture-only clock. The runner checks both signatures separately.
// A passing clock does not grant authority to execute the request.
func loopClock(b M) M {
	const header = "3401ec01e7011b92ce03"
	_, _, request := envelope(b["raw"].([]byte), inv, header)
	proof := b["proof"].([]byte)
	_, _, grant := envelope(proof, dlg, header)
	links := request["prf"].(L)
	check(len(links) == 1 && linkString(links[0]) == id(proof), "proof_mismatch")
	now := b["at"].(uint64)
	check(request["exp"] == nil || now <= request["exp"].(uint64), "expired")
	check(grant["nbf"] == nil || now >= grant["nbf"].(uint64), "proof_not_yet_valid")
	check(grant["exp"] == nil || now <= grant["exp"].(uint64), "proof_expired")
	return M{"clock": "valid"}
}
