package approval

import "testing"

func TestWindowsProjectPaths(t *testing.T) {
	for _, file := range []string{`\outside.txt`, "/outside.txt", `D:other.txt`, `C:\outside.txt`, `..\outside.txt`} {
		if inside(`D:\工作区`, file) {
			t.Fatalf("unexpected workspace access for %q", file)
		}
	}
	for _, file := range []string{`docs\a.txt`, `d:/工作区/docs/a.txt`} {
		if !inside(`D:\工作区`, file) {
			t.Fatalf("expected workspace access for %q", file)
		}
	}
}
