package localproc

import (
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsPermissions(t *testing.T) {
	me, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	id := me.User.Sid.String()
	for _, tc := range []struct {
		acl          string
		dir, program bool
	}{
		{"(A;OICI;FA;;;" + id + ")(A;OICI;FA;;;SY)", true, true},
		{"(A;;FA;;;" + id + ")(A;;FR;;;BU)", false, true},
		{"(A;;FA;;;" + id + ")(A;;FW;;;BU)", false, false},
		{"(A;;FA;;;WD)", false, false},
		{"(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;OW)", true, true},
	} {
		sd, err := windows.SecurityDescriptorFromString("O:" + id + "D:P" + tc.acl)
		if err != nil {
			t.Fatal(err)
		}
		if trusted(sd, true) != tc.dir || trusted(sd, false) != tc.program {
			t.Errorf("incorrect permissions for %s", tc.acl)
		}
	}
}

func TestWindowsSocketOwner(t *testing.T) {
	sd, err := windows.SecurityDescriptorFromString("O:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)")
	if err != nil {
		t.Fatal(err)
	}
	if allowed(sd, true, false) || !allowed(sd, true, true) {
		t.Fatal("only allow a system owner with a private parent")
	}
}
