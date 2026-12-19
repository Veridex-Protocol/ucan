package main

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"encoding/asn1"
	"encoding/base64"
	"fmt"
	"math/big"

	secp "github.com/decred/dcrd/dcrec/secp256k1/v4"
	recovery "github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

// Only public test seeds 7 and 8 from tests/signing.ts. No wallet keys enter
// this runner. The input contains the unsigned body and no expected signature.
func signFixture(in M) M {
	tag := in["tag"].(string)
	check(tag == dlg || tag == inv, "type")
	n := byte(7)
	if tag == inv {
		n = 8
	}
	secret := bytes.Repeat([]byte{n}, 32)
	body := in["body"].(M)
	p := body[tag].(M)
	eq(p["cmd"], "/filecoin/storage/reserve")
	var sig []byte
	switch hx(body["h"].([]byte)) {
	case "3401ec01e7011b8180c001":
		h := digest(tag, p, pack(body))
		compact := recovery.SignCompact(secp.PrivKeyFromBytes(secret), h, false)
		sig = append(bytes.Clone(compact[1:]), compact[0])
	case "3401ec018024128280c001":
		cred := sha(secret)
		challenge := base64.RawURLEncoding.EncodeToString(sha(pack(L{"veridex/webauthn/1", cred, "lab.example", "https://lab.example", pack(body)})))
		client := []byte(fmt.Sprintf(`{"type":"webauthn.get","challenge":"%s","origin":"https://lab.example","crossOrigin":false}`, challenge))
		auth := append(sha([]byte("lab.example")), 5, 0, 0, 0, 1)
		priv := must(ecdsa.ParseRawPrivateKey(elliptic.P256(), secret))
		der := must(priv.Sign(nil, sha(append(bytes.Clone(auth), sha(client)...)), crypto.SHA256))
		var parts struct{ R, S *big.Int }
		eq(len(must(asn1.Unmarshal(der, &parts))), 0)
		order := priv.Params().N
		if parts.S.Cmp(new(big.Int).Rsh(new(big.Int).Set(order), 1)) > 0 {
			parts.S.Sub(order, parts.S)
		}
		rs := append(parts.R.FillBytes(make([]byte, 32)), parts.S.FillBytes(make([]byte, 32))...)
		sig = pack(M{"signature": rs, "credentialId": cred, "authenticatorData": auth, "clientDataJSON": client})
	default:
		panic("header")
	}
	return M{"envelopeHex": hx(pack(L{sig, body}))}
}
