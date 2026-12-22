package traediag

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDiagnose(t *testing.T) {
	for _, tc := range []struct {
		label, status, kind string
	}{
		{"empty", "missing", ""},
		{"ide", "ide_only", ""},
		{"bundle", "ide_launcher_only", ""},
		{"alias", "ide_launcher_only", "ide_launcher"},
		{"unrelated", "candidate_unverified", "unverified_candidate"},
		{"both", "candidate_unverified", "unverified_candidate"},
		{"no-exec", "not_executable", "not_executable"},
		{"loop", "inconclusive", ""},
	} {
		t.Run(tc.label, func(t *testing.T) {
			root := t.TempDir()
			marker := filepath.Join(root, "ran")
			write := func(p string, mode os.FileMode) {
				t.Helper()
				if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(p, []byte("#!/bin/sh\ntouch '"+marker+"'\n"), mode); err != nil {
					t.Fatal(err)
				}
			}
			contents := filepath.Join(root, "Trae CN.app", "Contents")
			resources := filepath.Join(contents, "Resources", "app")
			launcher := filepath.Join(resources, "bin", "trae-cn")
			cmd := filepath.Join(root, "trae")
			switch tc.label {
			case "bundle", "alias", "both":
				write(launcher, 0700)
				fallthrough
			case "ide":
				write(filepath.Join(contents, "MacOS", "Electron"), 0700)
				write(filepath.Join(resources, "out", "cli.js"), 0600)
			}
			switch tc.label {
			case "alias", "loop":
				target := launcher
				if tc.label == "loop" {
					target = cmd
				}
				if err := os.Symlink(target, cmd); err != nil {
					t.Fatal(err)
				}
			case "unrelated", "both":
				write(cmd, 0700)
			case "no-exec":
				write(cmd, 0600)
			}
			r := Diagnose(root, root)
			if r.Status != tc.status || r.Incomplete != (tc.label == "loop") || r.Capabilities != (Capabilities{}) || r.Gap == "" || len(r.Recovery) == 0 {
				t.Fatalf("%+v", r)
			}
			if tc.kind == "" && len(r.Hits) != 0 || tc.kind != "" && (len(r.Hits) != 1 || r.Hits[0] != (Hit{"trae", tc.kind})) {
				t.Fatal(r.Hits)
			}
			if _, err := os.Stat(marker); !os.IsNotExist(err) {
				t.Fatal("candidate executed")
			}
			b, err := json.Marshal(r)
			if err != nil || strings.Contains(string(b), root) {
				t.Fatal("unsafe report")
			}
		})
	}
}

func TestRealExecutableIsNotIdentity(t *testing.T) {
	// Use the system true utility as a known unrelated, runnable binary.
	if _, err := os.Stat("/usr/bin/true"); err != nil {
		t.Skip("requires /usr/bin/true")
	}
	dir := t.TempDir()
	if err := os.Symlink("/usr/bin/true", filepath.Join(dir, "trae-cli")); err != nil {
		t.Fatal(err)
	}
	r := Diagnose(dir)
	if r.Status != "candidate_unverified" || r.Capabilities != (Capabilities{}) {
		t.Fatalf("%+v", r)
	}
}

func TestPersonaCommandNames(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"traecli", "traex"} {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0700); err != nil {
			t.Fatal(err)
		}
	}
	r := Diagnose(dir)
	if r.Status != "candidate_unverified" || len(r.Hits) != 2 || r.Hits[0] != (Hit{"traecli", "unverified_candidate"}) || r.Hits[1] != (Hit{"traex", "unverified_candidate"}) || r.Capabilities != (Capabilities{}) {
		t.Fatal(r)
	}
}
