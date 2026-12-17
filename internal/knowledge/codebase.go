package knowledge

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"os/exec"
	"path"
	"strconv"
	"strings"
	"unicode/utf8"
)

func normalizeCodebase(raw, kind string) (string, string, error) {
	bad := errors.New("请填写 Codebase 仓库路径、链接或末尾带 * 的前缀，例如 team/service-*")
	if len(raw) > 1500 || strings.ContainsAny(raw, "\n\r\x00?#") {
		return "", "", bad
	}
	if strings.HasPrefix(raw, "git@") {
		host, rest, ok := strings.Cut(strings.TrimPrefix(raw, "git@"), ":")
		if !ok {
			return "", "", bad
		}
		raw = "https://" + host + "/" + rest
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", "", bad
	}
	name := raw
	if u.Scheme != "" {
		if u.Scheme != "https" || u.User != nil || u.Port() != "" || !(strings.HasPrefix(u.Host, "code.") || strings.HasPrefix(u.Host, "code-tx.")) {
			return "", "", bad
		}
		name = strings.TrimPrefix(u.Path, "/")
	}
	if strings.HasSuffix(name, "/") && kind == "codebase" {
		if strings.Count(name, "/") == 1 {
			name += "*"
		} else {
			name = strings.TrimSuffix(name, "/")
		}
	}
	name = strings.TrimSuffix(name, ".git")
	prefix := strings.TrimSuffix(name, "*")
	if !strings.Contains(name, "/") || !gitPath.MatchString("/"+prefix+"x") || strings.Contains(name, "..") || strings.Contains("/"+name+"/", "/./") || strings.HasPrefix(name, "-") {
		return "", "", bad
	}
	if kind == "codebase_repo" {
		if name != prefix || u.Host == "" || strings.HasSuffix(name, "/") {
			return "", "", bad
		}
		return "https://" + u.Host + "/" + name, kind, nil
	}
	return name, kind, nil
}

func codebase(ctx context.Context, out any, args ...string) error {
	cmd := exec.CommandContext(ctx, "bytedcli", append([]string{"--json", "codebase", "repo"}, args...)...)
	b, err := output(cmd, 16<<20)
	var r struct {
		Status string
		Data   json.RawMessage
	}
	if err != nil || json.Unmarshal(b, &r) != nil || r.Status != "success" || string(r.Data) == "null" || json.Unmarshal(r.Data, out) != nil {
		return errors.New("Codebase 读取失败，请检查本机 bytedcli 登录、仓库路径或阅读权限")
	}
	return nil
}

type repoInfo struct{ Path, URL string }

func codebaseRepos(ctx context.Context, pattern string) (Inventory, error) {
	inv := Inventory{}
	prefix := strings.TrimSuffix(pattern, "*")
	seen := map[string]bool{}
	incomplete := errors.New("Codebase 仓库列表不完整，已保留原列表")
	add := func(r repoInfo) error {
		if r.Path == "" {
			return incomplete
		}
		// The server search can include near matches. Enforce the exact path
		// boundary locally before any file is read.
		if !strings.HasPrefix(r.Path, prefix) || seen[r.Path] {
			return nil
		}
		link, _, err := normalizeCodebase(r.URL, "codebase_repo")
		if err != nil {
			return incomplete
		}
		u, _ := url.Parse(link)
		if u.Path != "/"+r.Path {
			return incomplete
		}
		seen[r.Path] = true
		inv.Members = append(inv.Members, Member{link, r.Path, "codebase_repo"})
		return nil
	}
	if pattern == prefix {
		var d struct{ Repository repoInfo }
		if err := codebase(ctx, &d, "get", pattern); err != nil {
			return inv, err
		}
		if d.Repository.Path != pattern {
			return inv, incomplete
		}
		err := add(d.Repository)
		return inv, err
	}
	previous := ""
	for n := 1; ; n++ {
		var d struct {
			Repositories []repoInfo
			TotalCount   *int
			PageNumber   int
		}
		if err := codebase(ctx, &d, "list", "--query", prefix, "--page", strconv.Itoa(n), "--page-size", "100", "--sort-by", "Path", "--sort-order", "Asc"); err != nil {
			return inv, err
		}
		if d.TotalCount == nil || d.PageNumber != n || len(d.Repositories) == 0 && *d.TotalCount != 0 {
			return inv, incomplete
		}
		for _, r := range d.Repositories {
			if err := add(r); err != nil {
				return inv, err
			}
		}
		if (n-1)*100+len(d.Repositories) >= *d.TotalCount {
			break
		}
		if len(d.Repositories) != 100 || previous == d.Repositories[0].Path {
			return inv, incomplete
		}
		previous = d.Repositories[0].Path
	}
	return inv, nil
}

type codeEntry struct {
	Path, Type string
	Size       int
}

func codebaseText(ctx context.Context, repo, revision, file string) (string, error) {
	var d struct {
		File struct {
			Encoding, Content, Path string
			Truncated, IsBinary     bool
		}
	}
	if err := codebase(ctx, &d, "file", file, "-R", repo, "--revision", revision); err != nil {
		return "", err
	}
	f := d.File
	if f.Path != file || f.Truncated || f.IsBinary {
		return "", errors.New("Codebase 文档读取不完整")
	}
	text := f.Content
	if f.Encoding == "base64" {
		b, err := base64.StdEncoding.DecodeString(text)
		if err != nil {
			return "", errors.New("Codebase 文档编码无效")
		}
		text = string(b)
	}
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return "", errors.New("Codebase 文档不是 UTF-8 文本")
	}
	return text, nil
}

// Avoid a second Git login and a full checkout. Inventory the repository
// root and documentation directories through the user's Codebase CLI.
func fetchCodebase(ctx context.Context, link string) (Snapshot, error) {
	var s Snapshot
	u, _ := url.Parse(link)
	repo := strings.TrimPrefix(u.Path, "/")
	queue := []string{"."}
	var overview, files []string
	seen := map[string]bool{}
	size := 0
	revision := ""
	incomplete := errors.New("Codebase 目录读取不完整，保留上次快照")
	for len(queue) > 0 {
		dir := queue[0]
		queue = queue[1:]
		cursors := map[string]bool{}
		for cursor := ""; ; {
			args := []string{"directory", "list", "-R", repo, "--path", dir, "--page-size", "1000"}
			if cursor != "" {
				args = append(args, "--page-token", cursor)
			}
			if revision != "" {
				args = append(args, "--revision", revision)
			}
			var d struct {
				Revision string
				Entries  []codeEntry
				More     bool   `json:"has_more"`
				Next     string `json:"next_page_token"`
			}
			if err := codebase(ctx, &d, args...); err != nil {
				return s, err
			}
			if d.Revision == "" || d.Entries == nil || revision != "" && revision != d.Revision {
				return s, incomplete
			}
			if revision == "" {
				revision = d.Revision
			}
			for _, e := range d.Entries {
				file := e.Path
				if dir != "." && !strings.Contains(file, "/") {
					file = dir + "/" + file
				}
				if file == "" || strings.HasPrefix(file, "-") || strings.HasPrefix(file, "/") || path.Clean(file) != file || path.Dir(file) != dir || file == ".." || strings.ContainsAny(file, "\n\r\x00") || seen[file] {
					continue
				}
				seen[file] = true
				base := strings.ToLower(path.Base(file))
				if dir == "." && len(overview) < 250 {
					overview = append(overview, file)
				}
				if e.Type == "directory" {
					if base != "node_modules" && base != "vendor" && base != "dist" && base != ".git" && (dir != "." || base == "docs" || base == "doc") {
						queue = append(queue, file)
					}
					continue
				}
				if e.Type != "normal_file" {
					continue
				}
				switch {
				case strings.HasPrefix(base, "readme"), base == "agents.md", base == "claude.md", base == "go.mod", base == "package.json", base == "pyproject.toml", base == "cargo.toml", base == "pom.xml":
				case strings.HasSuffix(base, ".md"), strings.HasSuffix(base, ".mdx"), strings.HasSuffix(base, ".rst"), strings.HasSuffix(base, ".adoc"), dir != "." && strings.HasSuffix(base, ".txt"):
				default:
					continue
				}
				if e.Size <= 0 || e.Size > 768<<10 || size+e.Size > maxFile || len(files) >= 500 {
					s.Skipped++
					continue
				}
				files = append(files, file)
				size += e.Size
			}
			if !d.More {
				break
			}
			if d.Next == "" || cursors[d.Next] {
				return s, incomplete
			}
			cursor = d.Next
			cursors[cursor] = true
		}
	}
	s.Documents = append(s.Documents, Document{Title: repo + " · 代码目录", Path: "(tree)", Text: "仓库 " + repo + " · " + revision + "\n" + strings.Join(overview, "\n")})
	for _, file := range files {
		text, err := codebaseText(ctx, repo, revision, file)
		if err != nil {
			return s, err
		}
		s.Documents = append(s.Documents, Document{Title: repo + " · " + file, Path: file, Text: text})
	}
	return s, nil
}
