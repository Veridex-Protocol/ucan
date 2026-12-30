package main

import (
	"runtime"
	"testing"
)

func TestInvocationFloatBytes(t *testing.T) {
	// Loop v0.2.0 VN-022 has args.fee = 2.5. Preserve the float width
	// even though the same number fits in half precision.
	const want = "a163666565fb4004000000000000" // {"fee": 2.5}
	if got := hx(pack(M{"fee": 2.5})); got != want {
		t.Fatalf("fee encoding = %s, want %s", got, want)
	}
	if got := unpack(unhex(want)).(M)["fee"]; got != 2.5 {
		t.Fatalf("fee = %v", got)
	}
	if got := hx(pack(M{"fee": uint64(2)})); got != "a16366656502" {
		t.Fatalf("integer fee changed to %s", got)
	}
}

func TestFloatFormDoesNotInspectOpaqueBytes(t *testing.T) {
	const want = "8149fb8000000000000000"
	if got := hx(pack(unpack(unhex(want)))); got != want {
		t.Fatalf("opaque bytes changed to %s", got)
	}
}

func TestRejectInvalidFloatBytes(t *testing.T) {
	for name, value := range map[string]string{
		"half": "f94100", "single": "fa40200000",
		"nan": "fb7ff8000000000000", "infinity": "fb7ff0000000000000",
		"negative infinity": "fbfff0000000000000", "negative zero": "fb8000000000000000",
	} {
		t.Run(name, func(t *testing.T) {
			defer func() {
				err := recover()
				if _, bug := err.(runtime.Error); bug {
					panic(err)
				}
				if err == nil {
					t.Fatal("accepted noncanonical or invalid fee")
				}
			}()
			unpack(unhex("81a163666565" + value))
		})
	}
}
