// Command trae-doctor prints a local, path-free discovery report.
package main

import (
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/yintamaa/life-agent/pkg/traediag"
)

func main() {
	dirs := []string{"/Applications"}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, "Applications"))
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(traediag.Diagnose(os.Getenv("PATH"), dirs...)); err != nil {
		os.Exit(1)
	}
}
