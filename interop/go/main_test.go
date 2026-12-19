package main

import (
	"encoding/json"
	"os"
	"testing"
)

func fixture(name string) M {
	var m M
	if err := json.Unmarshal(must(os.ReadFile("../../fixtures/"+name+".json")), &m); err != nil {
		panic(err)
	}
	return m
}
func TestNativeSignatures(t *testing.T) {
	for _, kind := range []string{"evm", "passkey"} {
		item := fixture("native-v1")[kind].(M)
		for field, tag := range map[string]string{"delegation": dlg, "invocation": inv} {
			t.Run(kind+"/"+field, func(t *testing.T) {
				original := item[field].(M)
				raw := unhex(original["envelopeHex"].(string))
				body := unpack(raw).(L)[1]
				got := signFixture(M{"tag": tag, "body": body})
				if got["envelopeHex"] != original["envelopeHex"] || id(raw) != original["cid"] {
					t.Fatal("signature or CID mismatch")
				}
			})
		}
	}
}
func TestCalibrationReceipts(t *testing.T) {
	pins := fixture("flows/pins")
	for _, method := range []string{"evm", "passkey"} {
		t.Run(method, func(t *testing.T) {
			raw := must(os.ReadFile("../../fixtures/flows/" + method + ".cbor"))
			report := fixture("flows/" + method)
			pin := pins[method].(M)
			v := Vector{ID: method, Kind: "flow", Data: hx(raw), Pin: pin["pin"].(string), Invocation: pin["invocation"].(string)}
			got := run(v)
			if got["error"] != nil {
				t.Fatal(got)
			}
			result := got["result"].(M)
			for _, k := range []string{"task", "receiptId"} {
				if result[k] != report[k] {
					t.Fatal(k)
				}
			}
			for _, k := range []string{"locked", "charged", "settlement"} {
				if result[k] != report["observation"].(M)[k] {
					t.Fatal(k)
				}
			}
			b := unpack(raw).(M)
			b["observation"].(M)["settlement"] = "final"
			v.Data = hx(pack(b))
			if run(v)["error"] == nil {
				t.Fatal("accepted changed settlement")
			}
		})
	}
}
