package main

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base32"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"

	"github.com/ucan-wg/go-ucan/pkg/command"
	"github.com/ucan-wg/go-ucan/pkg/policy"
	"github.com/ucan-wg/go-ucan/token"
)

type Vector struct{ ID, Kind, Data, Pin, Invocation string }

func authorize(root M, proof, request []byte, at uint64, cmd, resource, quote string) (M, M) {
	d, first := native(proof, dlg, root["owner"].(M))
	i, second := native(request, inv, root["agent"].(M))
	eq(len(d), 8)
	eq(len(i), 8)
	eq(d["iss"], d["sub"])
	eq(d["aud"], i["iss"])
	eq(i["sub"], d["iss"])
	eq(i["aud"], root["executor"])
	check(i["sub"] != i["aud"], "executor")
	eq(i["prf"], L{link(proof)})
	eq(d["cmd"], cmd)
	eq(i["cmd"], cmd)
	must(command.Parse(cmd))
	check(d["nbf"].(uint64) <= at && at < i["exp"].(uint64) && i["exp"].(uint64) <= d["exp"].(uint64), "time")
	a := i["args"].(M)
	eq(len(a), 4)
	pol := d["pol"].(L)
	eq(len(pol), 3)
	for n, pair := range []L{{"==", ".resource"}, {"==", ".executor"}, {"<=", ".maxMicroUsdfc"}} {
		stmt := pol[n].(L)
		eq(len(stmt), 3)
		eq(stmt[:2], pair)
	}
	rules := must(policy.FromIPLD(node(pol)))
	ok, _ := rules.Match(node(a))
	check(ok, "policy")
	eq(a["resource"], resource)
	eq(a["executor"], root["executor"])
	eq(a["quoteHash"], quote)
	limit := pol[2].(L)[2].(uint64)
	check(a["maxMicroUsdfc"].(uint64) > 0 && limit <= 9007199254740991, "amount")
	if cmd == "/filecoin/storage/purchase" {
		eq(limit, uint64(1000000))
		eq(a["maxMicroUsdfc"], limit)
	}
	return i, M{"delegation": id(proof), "invocation": id(request), "ownerInput": first, "agentInput": second}
}
func amount(o M, field string) uint64 {
	s := o[field].(string)
	n := must(strconv.ParseUint(s, 10, 64))
	check(n <= 1000000000000000000 && strconv.FormatUint(n, 10) == s, "amount")
	return n
}
func bundle(b M, v Vector) M {
	eq(len(b), 3)
	a, o := b["auth"].(M), b["observation"].(M)
	eq(len(a), 5)
	root := a["root"].(M)
	eq(id(pack(root)), v.Pin)
	proof, request, hold := a["proof"].([]byte), a["request"].([]byte), a["hold"].([]byte)
	eq(id(request), v.Invocation)
	order := root["order"].(M)
	eq(order["chain"], uint64(314159))
	eq(order["pieceCid"], o["pieceCid"])
	q := a["quote"].(M)
	at := o["acceptedAt"].(uint64)
	resource := "urn:veridex:calibration:" + hx(sha(pack(order)))
	eq(q, M{"resource": resource, "provider": order["provider"], "expires": q["expires"], "setup": uint64(0), "accrual": uint64(0), "windDown": uint64(1000000)})
	check(at < q["expires"].(uint64), "expired quote")
	quote := hx(sha(pack(q)))
	i, _ := authorize(root, proof, request, at, "/filecoin/storage/purchase", resource, quote)
	key := must(x509.ParsePKIXPublicKey(root["publicKey"].([]byte))).(ed25519.PublicKey)
	h := service(hold, ack, key)
	eq(h, M{"at": h["at"], "iss": root["executor"], "invocation": v.Invocation, "delegation": id(proof), "quoteHash": quote, "reservedMicroUsdfc": uint64(1000000), "outcome": "reserved", "settlement": "unsubmitted"})
	grant, _ := native(proof, dlg, root["owner"].(M))
	check(grant["nbf"].(uint64) <= h["at"].(uint64) && h["at"].(uint64) <= at, "hold time")
	raw := b["receipt"].([]byte)
	r := service(raw, receipt, key)
	eq(len(r["nonce"].([]byte)), 16)
	check(r["iat"].(uint64) >= at, "receipt time")
	task := pack(M{"sub": i["sub"], "cmd": i["cmd"], "args": i["args"], "nonce": i["nonce"]})
	output := M{"invocation": link(request), "delegation": link(proof), "hold": link(hold), "observation": link(pack(o)), "result": "stored-and-retrieved", "settlement": o["settlement"]}
	eq(r, M{"iss": root["executor"], "sub": root["executor"], "cmd": "/ucan/assert/receipt", "nonce": r["nonce"], "prf": L{}, "exp": nil, "iat": r["iat"], "args": M{"ran": link(task), "out": M{"ok": output}}})
	eq(o["operatorRevoked"], true)
	eq(o["chain"], uint64(314159))
	n := func(field string) uint64 { return amount(o, field) }
	eq(n("fixed")+n("recurring"), n("charged"))
	eq(n("networkFee")+n("net")+n("operatorCommission"), n("charged"))
	eq(n("charged")+n("locked")+n("available"), uint64(1e18))
	eq(n("settledUpTo")+n("unsettledEpochs"), n("endEpoch"))
	check(n("paymentRate") > 0 && n("paymentRate") <= 2000000000000, "rate")
	if n("unsettledEpochs") > 0 {
		eq(o["settlement"], "partial")
	} else {
		check(o["settlement"] == "terminated-pending" || (o["settlement"] == "final" && n("locked") == 0), "settlement")
	}
	return M{"task": "b" + strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(cid(task))), "receiptId": id(raw), "settlement": o["settlement"], "charged": o["charged"], "locked": o["locked"]}
}
func run(v Vector) (out M) {
	defer func() {
		if err := recover(); err != nil {
			if _, bug := err.(runtime.Error); bug {
				panic(err)
			}
			out = M{"id": v.ID, "error": fmt.Sprint(err)}
		}
	}()
	b := unpack(unhex(v.Data)).(M)
	var result M
	switch v.Kind {
	case "loop-clock":
		result = loopClock(b)
	case "shared":
		result = shared(b)
	case "probe":
		_, _, err := token.FromSealed(b["raw"].([]byte))
		if err != nil {
			return M{"id": v.ID, "error": err.Error()}
		}
		result = M{"decoded": "yes"}
	case "sign":
		result = signFixture(b)
	case "chain":
		result = chain(b)
	case "pair":
		_, result = authorize(b, b["proof"].([]byte), b["request"].([]byte), b["at"].(uint64), "/filecoin/storage/reserve", b["resource"].(string), b["quoteHash"].(string))
	case "flow":
		result = bundle(b, v)
	default:
		panic("unsupported vector")
	}
	return M{"id": v.ID, "result": result}
}
func main() {
	var vectors []Vector
	if err := json.NewDecoder(os.Stdin).Decode(&vectors); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	out := make([]M, 0, len(vectors))
	for _, v := range vectors {
		out = append(out, run(v))
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		panic(err)
	}
}
