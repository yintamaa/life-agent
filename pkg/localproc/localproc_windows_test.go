package localproc

import (
	"golang.org/x/sys/windows"
	"testing"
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
