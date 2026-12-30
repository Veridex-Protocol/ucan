// Package main is an offline fixture checker, not a wallet or a network service.
package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"math"
	"math/big"
	"reflect"
	"strings"

	secp "github.com/decred/dcrd/dcrec/secp256k1/v4"
	recovery "github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
	"github.com/fxamacker/cbor/v2"
	"github.com/ipld/go-ipld-prime"
	"github.com/ipld/go-ipld-prime/codec/dagcbor"
	"github.com/mr-tron/base58"
	"github.com/ucan-wg/go-ucan/token"
	"github.com/ucan-wg/go-varsig"
	"golang.org/x/crypto/sha3"
)

type M = map[string]any
type L = []any

const dlg = "ucan/dlg@1.0.0"
const inv = "ucan/inv@1.0.0"
const ack = "veridex/reservation@0.1.0"
const receipt = "ucan/inv@1.0.0-rc.1"

// Keep parsing assertions local to the per-vector boundary in main.go.
func must[T any](v T, e error) T {
	if e != nil {
		panic(e)
	}
	return v
}
func check(b bool, why string) {
	if !b {
		panic(why)
	}
}
func eq(a, b any) { check(reflect.DeepEqual(a, b), "field mismatch") }

// DAG-CBOR hashes the encoded bytes. Generic canonical CBOR would
// shorten a decoded float64 such as 2.5 to a half-precision float.
var enc = func() cbor.EncMode {
	opts := cbor.CanonicalEncOptions()
	opts.ShortestFloat = cbor.ShortestFloatNone
	opts.NaNConvert = cbor.NaNConvertReject
	opts.InfConvert = cbor.InfConvertReject
	return must(opts.EncMode())
}()

var dec = must(cbor.DecOptions{DefaultMapType: reflect.TypeOf(M{}), DupMapKey: cbor.DupMapKeyEnforcedAPF, IndefLength: cbor.IndefLengthForbidden, MaxNestedLevels: 32, MaxMapPairs: 128, MaxArrayElements: 128}.DecMode())

// Preserving float width also preserves negative zero. Reject it even
// inside nested arguments, without comparing raw bytes in opaque blobs.
func checkFloatForm(v any) {
	switch x := v.(type) {
	case float64:
		check(x != 0 || !math.Signbit(x), "negative zero")
	case float32:
		panic("DAG-CBOR requires float64")
	case M:
		for _, item := range x {
			checkFloatForm(item)
		}
	case L:
		for _, item := range x {
			checkFloatForm(item)
		}
	case cbor.Tag:
		checkFloatForm(x.Content)
	}
}

func pack(v any) []byte {
	checkFloatForm(v)
	return must(enc.Marshal(v))
}
func unpack(raw []byte) any {
	check(len(raw) <= 65536, "size")
	var x any
	if e := dec.Unmarshal(raw, &x); e != nil {
		panic(e)
	}
	eq(pack(x), raw)
	return x
}
func sha(b []byte) []byte    { s := sha256.Sum256(b); return s[:] }
func k(b []byte) []byte      { h := sha3.NewLegacyKeccak256(); h.Write(b); return h.Sum(nil) }
func kh(s string) []byte     { return k([]byte(s)) }
func unhex(s string) []byte  { return must(hex.DecodeString(s)) }
func hx(b []byte) string     { return hex.EncodeToString(b) }
func cid(b []byte) []byte    { return append([]byte{1, 0x71, 0x12, 0x20}, sha(b)...) }
func id(b []byte) string     { return "z" + base58.Encode(cid(b)) }
func link(b []byte) cbor.Tag { return cbor.Tag{Number: 42, Content: append([]byte{0}, cid(b)...)} }
func linkString(x any) string {
	t := x.(cbor.Tag)
	b := t.Content.([]byte)
	check(t.Number == 42 && len(b) == 37 && b[0] == 0, "link")
	return "z" + base58.Encode(b[1:])
}
func node(v any) ipld.Node { return must(ipld.Decode(pack(v), dagcbor.Decode)) }
func envelope(raw []byte, tag, header string) ([]byte, []byte, M) {
	check(len(raw) <= 8192, "token size")
	a := unpack(raw).(L)
	eq(len(a), 2)
	body := a[1].(M)
	eq(len(body), 2)
	eq(body["h"], unhex(header))
	if tag != ack {
		eq(must(token.FindTag(node(a))), tag)
	}
	return a[0].([]byte), pack(body), body[tag].(M)
}
func did(prefix []byte, key []byte) string {
	return "did:key:z" + base58.Encode(append(prefix, key...))
}
func service(raw []byte, tag string, key ed25519.PublicKey) M {
	const hdr = "3401ed01ed011371"
	sig, body, p := envelope(raw, tag, hdr)
	eq(must(varsig.Decode(unhex(hdr))).Encode(), unhex(hdr))
	eq(p["iss"], did([]byte{0xed, 1}, key))
	check(ed25519.Verify(key, body, sig), "ed25519")
	return p
}
func word(n uint64) []byte { b := make([]byte, 32); binary.BigEndian.PutUint64(b[24:], n); return b }
func digest(tag string, p M, body []byte) []byte {
	domain := k(bytes.Join([][]byte{kh("EIP712Domain(string name,string version,uint256 chainId)"), kh("Veridex UCAN Calibration"), kh("1-draft"), word(314159)}, nil))
	const common = "(string issuer,string audience,string subject,string command,string resource,string executor,"
	const tail = "uint256 expiresAt,bytes16 nonce,bytes32 bodySha256)"
	var name string
	var resource, executor any
	var extra [][]byte
	if tag == dlg {
		name = "Delegation" + common + "uint256 budgetMicroUSDFC,uint256 validFrom," + tail
		pol := p["pol"].(L)
		resource = pol[0].(L)[2]
		executor = pol[1].(L)[2]
		extra = [][]byte{word(pol[2].(L)[2].(uint64)), word(p["nbf"].(uint64))}
	} else {
		name = "Invocation" + common + "uint256 maxMicroUSDFC,string proofCid,bytes32 quoteHash," + tail
		a := p["args"].(M)
		resource = a["resource"]
		executor = a["executor"]
		extra = [][]byte{word(a["maxMicroUsdfc"].(uint64)), kh(linkString(p["prf"].(L)[0])), unhex(a["quoteHash"].(string))}
	}
	fields := [][]byte{kh(name)}
	for _, v := range []any{p["iss"], p["aud"], p["sub"], p["cmd"], resource, executor} {
		fields = append(fields, kh(v.(string)))
	}
	fields = append(fields, extra...)
	fields = append(fields, word(p["exp"].(uint64)), append(bytes.Clone(p["nonce"].([]byte)), make([]byte, 16)...), sha(body))
	return k(bytes.Join([][]byte{{25, 1}, domain, k(bytes.Join(fields, nil))}, nil))
}
func address(pub *secp.PublicKey) string {
	lower := hx(k(pub.SerializeUncompressed()[1:])[12:])
	h := hx(kh(lower))
	var b strings.Builder
	for i, c := range lower {
		if h[i] >= '8' {
			b.WriteString(strings.ToUpper(string(c)))
		} else {
			b.WriteRune(c)
		}
	}
	return "0x" + b.String()
}
func native(raw []byte, tag string, key M) (M, string) {
	kind := key["kind"].(string)
	header := "3401ec01e7011b8180c001"
	if kind == "passkey" {
		header = "3401ec018024128280c001"
	}
	sig, body, p := envelope(raw, tag, header)
	eq(len(p["nonce"].([]byte)), 16)
	if kind == "evm" {
		hash := digest(tag, p, body)
		check(len(sig) == 65 && (sig[64] == 27 || sig[64] == 28), "recovery")
		var s secp.ModNScalar
		check(!s.SetByteSlice(sig[32:64]) && !s.IsOverHalfOrder(), "signature form")
		pub, _, err := recovery.RecoverCompact(append([]byte{sig[64]}, sig[:64]...), hash)
		if err != nil {
			panic(err)
		}
		addr := address(pub)
		eq(key["address"], addr)
		eq(p["iss"], "did:pkh:eip155:314159:"+addr)
		return p, "0x" + hx(hash)
	}
	eq(kind, "passkey")
	pub := must(x509.ParsePKIXPublicKey(key["spki"].([]byte))).(*ecdsa.PublicKey)
	eq(pub.Curve, elliptic.P256())
	eq(p["iss"], did([]byte{128, 36}, elliptic.MarshalCompressed(pub.Curve, pub.X, pub.Y)))
	rp, origin := key["rpId"].(string), key["origin"].(string)
	check((rp == "lab.example" && origin == "https://lab.example") || (rp == "localhost" && origin == "http://localhost:8753"), "fixture origin")
	a := unpack(sig).(M)
	eq(len(a), 4)
	eq(a["credentialId"], key["credentialId"])
	cred := key["credentialId"].([]byte)
	check(len(cred) > 0 && len(cred) <= 1023, "credential")
	auth := a["authenticatorData"].([]byte)
	eq(len(auth), 37)
	eq(auth[:32], sha([]byte(rp)))
	f := auth[32]
	check(f&5 == 5 && f&0xe2 == 0 && (f&16 == 0 || f&8 != 0), "flags")
	client := a["clientDataJSON"].([]byte)
	var c M
	if err := json.Unmarshal(client, &c); err != nil {
		panic(err)
	}
	eq(c["origin"], origin)
	eq(c["type"], "webauthn.get")
	if v, ok := c["crossOrigin"]; ok {
		eq(v, false)
	}
	_, top := c["topOrigin"]
	check(!top, "topOrigin")
	challenge := base64.RawURLEncoding.EncodeToString(sha(pack(L{"veridex/webauthn/1", cred, rp, origin, body})))
	eq(c["challenge"], challenge)
	rs := a["signature"].([]byte)
	eq(len(rs), 64)
	r, s := new(big.Int).SetBytes(rs[:32]), new(big.Int).SetBytes(rs[32:])
	check(s.Cmp(new(big.Int).Rsh(new(big.Int).Set(pub.Params().N), 1)) <= 0 && ecdsa.Verify(pub, sha(append(bytes.Clone(auth), sha(client)...)), r, s), "passkey signature")
	return p, challenge
}
