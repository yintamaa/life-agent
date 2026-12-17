package knowledge

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

func git(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", "core.hooksPath=/dev/null", "-c", "http.followRedirects=false", "-c", "credential.interactive=false"}, args...)...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_ALLOW_PROTOCOL=https:ssh", "GIT_OPTIONAL_LOCKS=0", "GIT_SSH_COMMAND=ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no")
	return cmd
}

type blob struct {
	file, id       string
	size, priority int
}

func repository(ctx context.Context, link string) (Snapshot, error) {
	var result Snapshot
	dir := link
	if !filepath.IsAbs(link) {
		temp, err := os.MkdirTemp("", "life-knowledge-*")
		if err != nil {
			return result, err
		}
		defer os.RemoveAll(temp)
		dir = filepath.Join(temp, "repo")
		c := git(ctx, temp, "clone", "--bare", "--quiet", "--depth=1", "--single-branch", "--no-tags", "--", link, dir)
		if _, err = output(c, 4096); err != nil {
			return result, errors.New("无法只读克隆仓库，请检查 Git 权限、主机信任或使用本机仓库绝对路径")
		}
	} else {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
			return result, errors.New("请选择含 .git 的本机仓库根目录")
		}
	}
	rev, err := output(git(ctx, dir, "rev-parse", "--verify", "HEAD^{commit}"), 128)
	if err != nil {
		return result, errors.New("没有可读取的 HEAD 提交")
	}
	result.Version = strings.TrimSpace(string(rev))
	raw, err := output(git(ctx, dir, "ls-tree", "-rlz", result.Version), 24<<20)
	if err != nil {
		return result, errors.New("无法读取 Git 文件目录")
	}
	var files []blob
	var overview []string
	for _, line := range strings.Split(string(raw), "\x00") {
		header, file, ok := strings.Cut(line, "\t")
		if !ok || !utf8.ValidString(file) || strings.ContainsAny(file, "\n\r") {
			continue
		}
		parts := strings.Fields(header)
		if len(parts) != 4 || !strings.HasPrefix(parts[0], "100") || parts[1] != "blob" {
			continue
		}
		lower := "/" + strings.ToLower(file)
		if strings.Contains(lower, "/node_modules/") || strings.Contains(lower, "/vendor/") || strings.Contains(lower, "/dist/") || strings.Contains(lower, "/.git/") {
			continue
		}
		size, _ := strconv.Atoi(parts[3])
		base := path.Base(lower)
		ext := path.Ext(lower)
		priority := 2
		switch {
		case strings.HasPrefix(base, "readme") || base == "agents.md" || base == "claude.md":
			priority = 0
		case strings.HasPrefix(lower, "/docs/") && (ext == ".md" || ext == ".mdx" || ext == ".rst" || ext == ".txt"):
			priority = 1
		case ext == ".md" || ext == ".mdx" || ext == ".rst" || ext == ".adoc" || ext == ".txt" && strings.HasPrefix(lower, "/doc/"):
		case base == "go.mod" || base == "package.json" || base == "cargo.toml" || base == "pyproject.toml" || base == "pom.xml":
			priority = 3
		default:
			if len(overview) < 250 && strings.Contains("|.go|.rs|.ts|.tsx|.jsx|.js|.java|.py|.swift|.kt|.c|.cpp|.rb|", "|"+ext+"|") && ext != "" {
				overview = append(overview, file)
			}
			continue
		}
		if size <= 0 || size > 768<<10 {
			result.Skipped++
			continue
		}
		files = append(files, blob{file, parts[2], size, priority})
	}
	sort.SliceStable(files, func(i, j int) bool { return files[i].priority < files[j].priority })
	var q strings.Builder
	selected := files[:0]
	size := 0
	for _, f := range files {
		if size+f.size > maxFile || len(selected) >= 500 {
			result.Skipped++
			continue
		}
		q.WriteString(f.id + "\n")
		selected = append(selected, f)
		size += f.size
	}
	if len(selected) > 0 {
		c := git(ctx, dir, "cat-file", "--batch")
		c.Stdin = strings.NewReader(q.String())
		b, err := output(c, maxFile+100000)
		if err != nil {
			return result, errors.New("无法读取提交中的文档")
		}
		for _, f := range selected {
			_, rest, ok := bytes.Cut(b, []byte("\n"))
			if !ok || len(rest) <= f.size {
				return result, errors.New("Git 文档内容不完整")
			}
			content := rest[:f.size]
			b = rest[f.size+1:]
			if !utf8.Valid(content) || bytes.IndexByte(content, 0) >= 0 {
				result.Skipped++
				continue
			}
			result.Documents = append(result.Documents, Document{Path: f.file, Title: f.file, Text: string(content)})
		}
	}
	if len(overview) > 0 {
		name := strings.TrimSuffix(path.Base(link), ".git")
		if u, _ := url.Parse(link); u != nil && u.Host != "" {
			name = path.Base(strings.TrimSuffix(u.Path, ".git"))
		}
		result.Documents = append(result.Documents, Document{Title: name + " · 代码目录", Path: "(tree)", Text: fmt.Sprintf("仓库 %s · 源文件索引（最多 250 项）\n%s", name, strings.Join(overview, "\n"))})
	}
	if len(result.Documents) == 0 {
		return result, errors.New("没有可读取的说明文档、依赖清单或源码目录")
	}
	return result, nil
}
