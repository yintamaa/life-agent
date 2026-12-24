// Package workspace validates a user-selected local folder. Only the host can
// authorize a project, persist it and decide which tools may use it.
package workspace

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Location is also an optional precondition on a first turn. Never use a
// request's Path to choose the working directory of a task.
type Location struct {
	Path     string `json:"path"`
	Worktree bool   `json:"worktree"`
}

func (l *Location) Matches(path string, worktree bool) bool {
	return l == nil || (l.Path == path && l.Worktree == worktree)
}

type Project struct {
	Name string `json:"name"`
	Location
}

func ValidName(name string) bool {
	return name != "" && name != "." && name != ".." && len(name) <= 255 &&
		strings.TrimSpace(name) == name && !strings.ContainsAny(name, "/\\") && plain(name)
}

func plain(s string) bool {
	return utf8.ValidString(s) && strings.IndexFunc(s, func(r rune) bool {
		return unicode.IsControl(r) || unicode.Is(unicode.Cf, r)
	}) == -1
}

// Inspect returns the actual, absolute location to show before confirmation.
// A git worktree requires a committed repository root, never a parent repo.
func Inspect(ctx context.Context, path string, worktree bool) (Project, error) {
	if !filepath.IsAbs(path) || !plain(path) {
		return Project{}, errors.New("请填写文件夹的绝对路径")
	}
	clean, err := filepath.EvalSymlinks(path)
	if err != nil || !plain(clean) {
		return Project{}, errors.New("找不到文件夹，请检查路径和访问权限")
	}
	info, err := os.Stat(clean)
	if err != nil || !info.IsDir() {
		return Project{}, errors.New("请选择已有的文件夹")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return Project{}, errors.New("无法确认主目录，请在电脑上检查用户设置")
	}
	homeInfo, err := os.Stat(home)
	if err != nil || filepath.Dir(clean) == clean || os.SameFile(info, homeInfo) {
		return Project{}, errors.New("请选择具体的项目文件夹，不能选择主目录或根目录")
	}
	if worktree {
		root, err := exec.CommandContext(ctx, "git", "-C", clean, "rev-parse", "--show-toplevel").Output()
		// Git for Windows returns forward slashes and may normalize drive
		// letter case. Compare the actual directory, never a path prefix.
		gitRoot := filepath.FromSlash(strings.TrimSuffix(strings.TrimSuffix(string(root), "\n"), "\r"))
		top, statErr := os.Stat(gitRoot)
		if err != nil || !filepath.IsAbs(gitRoot) || statErr != nil || !os.SameFile(info, top) ||
			exec.CommandContext(ctx, "git", "-C", clean, "rev-parse", "--verify", "HEAD^{commit}").Run() != nil {
			return Project{}, errors.New("独立副本需要有提交的 Git 根目录。可改选原目录或检查项目路径。")
		}
	}
	return Project{filepath.Base(clean), Location{clean, worktree}}, ctx.Err()
}

// Check repeats the checks at the point of use. An alias resolved in the
// preview must already have been replaced with the confirmed canonical path.
func (p Project) Check(ctx context.Context) error {
	if !ValidName(p.Name) {
		return errors.New("请填写工作区名称，不能含斜杠、控制字符或首尾空格")
	}
	current, err := Inspect(ctx, p.Path, p.Worktree)
	if err != nil {
		return err
	}
	if current.Location != p.Location {
		return errors.New("文件夹位置已变化，请重新选择工作区")
	}
	return nil
}
