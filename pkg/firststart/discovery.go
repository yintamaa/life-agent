package firststart

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

var ErrWrongCLI = errors.New("当前命令不是公网版 TRAE CLI，请安装独立的 traecli 后重新检测")

func (tool Tool) Find(configured string, publicTrae func(string) bool) (string, error) {
	command := tool.Command
	if configured != "" {
		command = configured
	}
	paths := []string{command}
	if configured == "" {
		if home, err := os.UserHomeDir(); err == nil {
			paths = append(paths, filepath.Join(home, ".local", "bin", command))
		}
		if runtime.GOOS == "windows" {
			if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
				switch tool.Runtime {
				case "agy":
					paths = append(paths, filepath.Join(local, "agy", "bin", command))
				case "traecli":
					paths = append(paths, filepath.Join(local, "Programs", "TraeCLI", "bin", command))
				}
			}
			if app := os.Getenv("APPDATA"); filepath.IsAbs(app) {
				paths = append(paths, filepath.Join(app, "npm", command))
			}
		} else {
			paths = append(paths, filepath.Join("/opt/homebrew/bin", command), filepath.Join("/usr/local/bin", command))
		}
	}
	for _, candidate := range paths {
		path, err := exec.LookPath(candidate)
		if err != nil || !filepath.IsAbs(path) {
			continue
		}
		real, err := filepath.EvalSymlinks(path)
		if err != nil {
			continue
		}
		if tool.Runtime == "traecli" && (publicTrae == nil || !publicTrae(path) || !publicTrae(real)) {
			return "", ErrWrongCLI
		}
		if _, err := toolcmd.Inputs(path); err != nil {
			return "", err
		}
		return path, nil
	}
	return "", exec.ErrNotFound
}

// OutsideExecutable checks the command and its symlink target against a
// canonical checkout. Also account for aliases of the command's parent.
func OutsideExecutable(root, path string) (string, error) {
	paths, err := resolvedInputs(root, path)
	if err != nil {
		return "", err
	}
	return paths[0], nil
}

// Resolve the launcher once, including the interpreter and module used by
// Windows npm launchers. Inspection and subsequent grants use the same checks.
func resolvedInputs(root, path string) ([]string, error) {
	real, err := outside(root, path)
	if err != nil {
		return nil, err
	}
	deps, err := toolcmd.Inputs(path)
	if err != nil {
		return nil, errors.New("工具不可执行，请重新检测")
	}
	paths := []string{real}
	for _, dep := range deps {
		resolved, err := outside(root, dep)
		if err != nil {
			return nil, err
		}
		paths = append(paths, resolved)
	}
	return paths, nil
}

func outside(root, path string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", errors.New("请使用工具的绝对路径")
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return "", errors.New("工具目录已变化，请重新检测")
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil || !filepath.IsAbs(real) {
		return "", errors.New("工具路径已变化，请重新检测")
	}
	for _, candidate := range []string{path, filepath.Join(parent, filepath.Base(path)), real} {
		if rel, err := filepath.Rel(root, candidate); err == nil && filepath.IsLocal(rel) {
			return "", errors.New("不能从项目目录启用工具")
		}
	}
	return real, nil
}

type Grant struct {
	Node, Workspace, Root, Runtime, Executable string
	Worktree                                   bool
	// LocalKey is excluded from the identity it is compared with.
	LocalKey string `json:"-"`
}

func (grant Grant) Key() (string, error) {
	root, err := filepath.EvalSymlinks(grant.Root)
	if err != nil || !filepath.IsAbs(root) || filepath.Dir(root) == root {
		return "", errors.New("无法确认工作区，请检查目录后重试")
	}
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		return "", errors.New("工作区目录不可用")
	}
	paths, err := resolvedInputs(root, grant.Executable)
	if err != nil {
		return "", err
	}
	// Keep existing direct executable keys byte-for-byte compatible.
	fields := []any{grant, root}
	for _, canonical := range paths {
		info, err := os.Stat(canonical)
		if err != nil || !info.Mode().IsRegular() {
			return "", errors.New("工具不可执行，请重新检测")
		}
		fields = append(fields, canonical, info.Size(), info.ModTime().UnixNano())
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(data)), nil
}

func (grant Grant) Allowed(dir string) bool {
	key, err := grant.Key()
	if err != nil {
		return false
	}
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return grant.LocalKey == key && errors.Is(err, os.ErrNotExist)
	}
	if grant.LocalKey == key {
		_, err := os.Lstat(filepath.Join(dir, key+".disabled"))
		return errors.Is(err, os.ErrNotExist)
	}
	info, err := os.Lstat(filepath.Join(dir, key))
	return err == nil && info.Mode().IsRegular() && info.Size() == 0
}

func (grant Grant) Set(dir, expected string, enable bool) error {
	key, err := grant.Key()
	if err != nil {
		return err
	}
	if key != expected {
		return errors.New("工具或工作区已变化")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		return errors.New("工具授权目录不可用")
	}
	// A pinned tool is on by default. Store its opt-out in the same
	// project-specific directory as explicit opt-ins for later installations.
	marker, writeMarker := key, enable
	if grant.LocalKey == key {
		marker += ".disabled"
		writeMarker = !enable
	}
	if !writeMarker {
		err := os.Remove(filepath.Join(dir, marker))
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	file, err := os.OpenFile(filepath.Join(dir, marker), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if errors.Is(err, os.ErrExist) && grant.Allowed(dir) == enable {
		return nil
	}
	if err != nil {
		return err
	}
	return file.Close()
}
