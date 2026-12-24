package toolcmd

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

func Native(info os.FileInfo) bool {
	return info != nil && info.Mode().IsRegular() && strings.EqualFold(filepath.Ext(info.Name()), ".exe")
}

var errLauncher = errors.New("请使用原生 .exe 或标准 npm 启动器，并确认 Node.js 已安装")

// Only interpret the static target in npm cmd-shim's two supported forms.
// Never run cmd.exe, expand variables, or interpolate user arguments.
var npmTarget = regexp.MustCompile(`(?im)(?:"%_prog%"[ \t]+|^@?)"%dp0%\\([^"%\r\n:]+)"[ \t]+%\*[ \t]*\r?$`)

// Some official installers use a two-line launcher for an adjacent native
// binary. Accept a single literal filename only, never a path or a command.
var adjacentTarget = regexp.MustCompile(`(?i)^@echo off\r?\n"%~dp0([a-z0-9_-]+\.exe)" %\*(?:\r?\n)?$`)

func Inputs(path string) ([]string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if Native(info) {
		return nil, nil
	}
	if !info.Mode().IsRegular() || !strings.EqualFold(filepath.Ext(path), ".cmd") || info.Size() > 8192 {
		return nil, errLauncher
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 8193))
	if err != nil || len(raw) > 8192 {
		return nil, errLauncher
	}
	if match := adjacentTarget.FindSubmatch(raw); match != nil {
		exe := filepath.Join(filepath.Dir(path), string(match[1]))
		if stat, err := os.Lstat(exe); err != nil || !Native(stat) {
			return nil, errLauncher
		}
		return []string{exe}, nil
	}
	matches := npmTarget.FindAllSubmatch(raw, -1)
	if len(matches) != 1 {
		return nil, errLauncher
	}
	dir := filepath.Dir(path)
	moduleDir := filepath.Join(dir, "node_modules")
	if strings.EqualFold(filepath.Base(dir), ".bin") && strings.EqualFold(filepath.Base(filepath.Dir(dir)), "node_modules") {
		moduleDir = filepath.Dir(dir)
	}
	entry := filepath.Join(dir, string(matches[0][1]))
	rel, err := filepath.Rel(moduleDir, entry)
	if err != nil || !filepath.IsLocal(rel) {
		return nil, errLauncher
	}
	stat, err := os.Stat(entry)
	if err != nil || !stat.Mode().IsRegular() {
		return nil, errLauncher
	}
	if Native(stat) && !strings.HasPrefix(string(matches[0][0]), `"%_prog%"`) {
		return []string{entry}, nil
	}
	if !strings.HasPrefix(string(matches[0][0]), `"%_prog%"`) || !strings.Contains(string(raw), `SET "_prog=node"`) {
		return nil, errLauncher
	}
	switch strings.ToLower(filepath.Ext(entry)) {
	case ".js", ".mjs", ".cjs":
	default:
		return nil, errLauncher
	}
	node := filepath.Join(dir, "node.exe")
	if _, err := os.Stat(node); os.IsNotExist(err) {
		node, err = exec.LookPath("node.exe")
		if err != nil || !filepath.IsAbs(node) {
			return nil, errLauncher
		}
	}
	if info, err := os.Stat(node); err != nil || !Native(info) {
		return nil, errLauncher
	}
	return []string{node, entry}, nil
}

func resolve(ctx context.Context, cmd *exec.Cmd, args []string) *exec.Cmd {
	inputs, err := Inputs(cmd.Path)
	if err != nil {
		cmd.Err = err
		return cmd
	}
	if len(inputs) == 0 {
		return cmd
	}
	return exec.CommandContext(ctx, inputs[0], append(inputs[1:], args...)...)
}
