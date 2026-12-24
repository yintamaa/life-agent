package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/traediag"
)

func runTrae(args []string) error {
	if len(args) == 1 && args[0] == "doctor" {
		dirs := []string{"/Applications"}
		if home, err := os.UserHomeDir(); err == nil {
			dirs = append(dirs, filepath.Join(home, "Applications"))
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(traediag.DiagnoseWithFilter(os.Getenv("PATH"), agent.PublicTraeName, dirs...))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	python := "python3"
	if runtime.GOOS == "windows" {
		if path, err := exec.LookPath("python.exe"); err == nil {
			python = path
		}
	}
	return traediag.Read(ctx, python, args, os.Stdout, os.Stderr)
}
