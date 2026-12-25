package pairing

import (
	"encoding/json"
	"testing"
)

func TestPersonalAccessDefaultsAndRevocation(t *testing.T) {
	var a PersonalAccess
	d := PersonalDevice{Account: 9, Ref: "phone"}
	if !a.Allows("first", d) || a.Allows("", d) || a.Allows("first", PersonalDevice{Ref: "phone"}) ||
		a.Allows("first", PersonalDevice{Account: 9}) {
		t.Fatal("only verified personal pairings should skip approval by default")
	}
	paired := a.Paired("first", d)
	revoked := paired.Revoke("first")
	if !paired.Allows("second", d) || len(a.Devices) != 0 || paired.Devices["first"] != d.Ref {
		t.Fatal("pending revocation modified a saved policy")
	}
	data, err := json.Marshal(revoked)
	var saved PersonalAccess
	if err != nil || json.Unmarshal(data, &saved) != nil || saved.Allows("first", d) || saved.Allows("second", d) {
		t.Fatal("revoked machine reused a new credential after restart")
	}
	other := PersonalDevice{Account: 9, Ref: "computer"}
	if !saved.Allows("second", other) || saved.Allows("first", other) || saved.Revoke("legacy").Allows("legacy", other) {
		t.Fatal("revocation must target only that device and credential")
	}
	if !saved.Paired("second", d).Allows("third", d) || saved.Allows("third", d) {
		t.Fatal("only a committed, explicit approval may restore access")
	}
}
