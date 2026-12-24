package localproc

import (
	"net"
	"os"
	"path/filepath"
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

func TestSocketAccess(t *testing.T) {
	dir, err := SocketDir("moki-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "socket")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	st, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	sd, err := socketSecurity(path)
	if err != nil {
		t.Fatal(st.Mode(), err)
	}
	if !trusted(sd, true) {
		owner, _, e := sd.Owner()
		if e != nil {
			t.Fatal(e)
		}
		me, err := windows.GetCurrentProcessToken().GetTokenUser()
		if err != nil {
			t.Fatal(err)
		}
		t.Fatalf("socket mode %v, owner matches %t, administrators %t", st.Mode(), owner.Equals(me.User.Sid), owner.IsWellKnown(windows.WinBuiltinAdministratorsSid))
	}
}
