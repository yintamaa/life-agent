// Package delivery runs the trusted, non-model parts of a Meegle workflow.
package delivery

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

type Checkout struct {
	Dir, Workspace, Host, Codex string
	Tests                       []string
	D                           *store.Delivery
}

type limited struct{ data bytes.Buffer }

func (b *limited) Write(p []byte) (int, error) {
	n := len(p)
	if left := (4 << 20) - b.data.Len(); left > 0 {
		b.data.Write(p[:min(left, n)])
	}
	return n, nil
}

// Never put stderr from authenticated git or the delivery adapter into a workflow.
func command(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	cmd.WaitDelay = 3 * time.Second
	var out limited
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("%s 调用失败，请检查命令、登录和权限 (%w)", filepath.Base(args[0]), err)
	}
	if out.data.Len() >= 4<<20 {
		return "", errors.New("命令输出过长，未能完整核验")
	}
	return strings.TrimSpace(out.data.String()), nil
}
func git(ctx context.Context, dir string, args ...string) (string, error) {
	return command(ctx, dir, append([]string{"git", "-c", "core.hooksPath=/dev/null"}, args...)...)
}
func (c Checkout) remote(ctx context.Context) (string, error) {
	remote, err := git(ctx, c.Workspace, "config", "--get", "remote.origin.url")
	if err != nil {
		return "", err
	}
	path, host := "", ""
	if u, e := url.Parse(remote); e == nil && (u.Scheme == "ssh" || u.Scheme == "https") && u.Host != "" && u.RawQuery == "" && u.Fragment == "" && (u.Scheme == "ssh" || u.User == nil) {
		host = u.Host
		path = strings.TrimPrefix(u.Path, "/")
	} else if strings.HasPrefix(remote, "git@") {
		host, path, _ = strings.Cut(strings.TrimPrefix(remote, "git@"), ":")
	}
	if host == "" || host != c.Host || strings.TrimSuffix(path, ".git") != c.D.Repo {
		return "", errors.New("工作区 origin 与配置仓库不匹配")
	}
	return remote, nil
}

var sha = regexp.MustCompile("^[0-9a-f]{40}([0-9a-f]{24})?$")

// Clone from the configured source, never from a URL supplied by Meegle.
// The model gets neither a push remote nor the operator's uncommitted files.
func (c Checkout) Prepare(ctx context.Context) error {
	if _, err := os.Lstat(c.Dir); os.IsNotExist(err) {
		root := filepath.Dir(c.Dir)
		if err = os.MkdirAll(root, 0700); err != nil {
			return err
		}
		tmp, err := os.MkdirTemp(root, "prepare-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		src := c.Workspace
		args := []string{"clone", "--no-local", "--single-branch"}
		if c.D.Repo != "" {
			src, err = c.remote(ctx)
			if err != nil {
				return err
			}
			args = append(args, "--branch", c.D.Target)
		}
		if _, err = git(ctx, root, append(args, "--", src, tmp)...); err != nil {
			return err
		}
		if _, err = git(ctx, tmp, "remote", "remove", "origin"); err != nil {
			return err
		}
		if _, err = git(ctx, tmp, "switch", "-c", c.D.Branch); err != nil {
			return err
		}
		if err = os.Rename(tmp, c.Dir); err != nil {
			return err
		}
	}
	base, err := git(ctx, c.Dir, "rev-parse", "HEAD")
	if err != nil || !sha.MatchString(base) {
		return errors.New("无法确认基线提交")
	}
	c.D.Base = base
	return c.clean(ctx, base)
}

func (c Checkout) clean(ctx context.Context, want string) error {
	head, err := git(ctx, c.Dir, "rev-parse", "HEAD")
	if err != nil || head != want || !sha.MatchString(want) {
		return errors.New("交付版本发生变化，请重新开发和验证")
	}
	out, err := git(ctx, c.Dir, "status", "--porcelain", "--untracked-files=all")
	if err != nil || out != "" {
		return errors.New("交付目录存在未提交的改动，请重新验证")
	}
	return nil
}

// Tree records the actual file set, including newly created tests.
func (c Checkout) Tree(ctx context.Context) (string, error) {
	if _, err := git(ctx, c.Dir, "add", "-A"); err != nil {
		return "", err
	}
	return git(ctx, c.Dir, "write-tree")
}

func (c Checkout) Commit(ctx context.Context) (string, error) {
	d := c.D
	branch, err := git(ctx, c.Dir, "branch", "--show-current")
	if err != nil || branch != d.Branch {
		return "", errors.New("交付分支被改动")
	}
	if _, err = git(ctx, c.Dir, "merge-base", "--is-ancestor", d.Base, "HEAD"); err != nil {
		return "", errors.New("交付基线被改动")
	}
	tree, err := c.Tree(ctx)
	if err != nil {
		return "", err
	}
	if d.BeforeTests == "" || tree == d.BeforeTests {
		return "", errors.New("测试编写步骤未产生改动，请退回补写用例")
	}
	staged, err := git(ctx, c.Dir, "diff", "--cached", "--name-only")
	if err != nil {
		return "", err
	}
	if staged != "" {
		if _, err = git(ctx, c.Dir, "commit", "-m", "feat: Meegle "+d.Project+"/"+d.Item); err != nil {
			return "", err
		}
	}
	head, err := git(ctx, c.Dir, "rev-parse", "HEAD")
	if err != nil {
		return "", err
	}
	if err = c.clean(ctx, head); err != nil {
		return "", err
	}
	stat, err := git(ctx, c.Dir, "diff", "--stat", d.Base, head)
	if err != nil || stat == "" {
		return "", errors.New("未检测到有效改动")
	}
	d.Head = head
	return head + "\n" + stat, nil
}

var ErrTests = errors.New("测试失败")

// Test a fresh checkout. Ignored build products from earlier attempts must
// neither make a test pass nor be included in a later commit.
func (c Checkout) Test(ctx context.Context) (string, error) {
	d := c.D
	if err := c.clean(ctx, d.Head); err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(c.Dir), "tests-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	if _, err = git(ctx, c.Dir, "clone", "--no-local", "--single-branch", "--", c.Dir, tmp); err != nil {
		return "", err
	}
	test := c
	test.Dir = tmp
	if err = test.clean(ctx, d.Head); err != nil {
		return "", err
	}
	// Never run model-generated code with the hub's unrestricted permissions.
	args := append([]string{"sandbox", "-c", `sandbox_mode="workspace-write"`, "-c", "sandbox_workspace_write.network_access=false", "--"}, c.Tests...)
	cmd := toolcmd.CommandContext(ctx, c.Codex, args...)
	for _, key := range []string{"PATH", "HOME", "USER", "TMPDIR", "LANG", "GOPATH", "GOROOT", "GOMODCACHE", "GOCACHE", "GOTOOLCHAIN"} {
		if v, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+v)
		}
	}
	cmd.Dir = tmp
	cmd.WaitDelay = 3 * time.Second
	var log limited
	cmd.Stdout = &log
	cmd.Stderr = &log
	err = cmd.Run()
	tail := []rune(log.data.String())
	result := strings.Join(c.Tests, " ") + " @ " + d.Head + "\n" + string(tail[max(0, len(tail)-4000):])
	if err != nil {
		return result, fmt.Errorf("%w (%v)", ErrTests, err)
	}
	now, err := git(ctx, tmp, "rev-parse", "HEAD")
	if err != nil || now != d.Head {
		return result, errors.New("测试期间版本已变化")
	}
	if err = c.clean(ctx, d.Head); err != nil {
		return result, err
	}
	d.Tested = d.Head
	return "exit 0 · " + result, nil
}
