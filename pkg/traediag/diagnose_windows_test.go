package traediag

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsTraeHints(t *testing.T) {
	for _, name := range []string{"traecli.exe", "traecli.CMD"} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, name)
			if err := os.WriteFile(path, []byte("exit /b 1"), 0600); err != nil {
				t.Fatal(err)
			}
			report := Diagnose(dir)
			if report.Status != "candidate_unverified" || len(report.Hits) != 1 || report.Hits[0].Name != "traecli" {
				t.Fatal(report)
			}
			if filtered := DiagnoseWithFilter(dir, func(string) bool { return false }); filtered.Status != "missing" {
				t.Fatal(filtered)
			}
		})
	}
}
