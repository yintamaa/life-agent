package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path"
	"regexp"
	"strings"
)

type Member struct {
	Link  string `json:"link"`
	Title string `json:"title"`
	Kind  string `json:"kind"`
}

type Inventory struct {
	Members []Member `json:"members"`
	Skipped int      `json:"skipped"`
}

func IsScope(kind string) bool { return kind == "lark_dir" || kind == "codebase" }

// Only the requested hierarchy is walked. No links in document bodies or
// repository files are followed.
func Discover(ctx context.Context, link, kind string) (Inventory, error) {
	link, kind, err := Normalize(link, kind)
	if err != nil {
		return Inventory{}, err
	}
	switch kind {
	case "lark_dir":
		u, _ := url.Parse(link)
		return larkDirectory(ctx, u)
	case "codebase":
		return codebaseRepos(ctx, link)
	default:
		return Inventory{}, errors.New("请选择飞书目录或 Codebase 仓库")
	}
}

var tokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

func larkCommand(ctx context.Context, data any, args ...string) error {
	cmd := exec.CommandContext(ctx, "lark-cli", append(args, "--as", "user", "--format", "json")...)
	cmd.Env = append(os.Environ(), "LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1", "LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1")
	raw, err := output(cmd, 16<<20)
	var response struct {
		OK   *bool
		Data json.RawMessage
	}
	if err != nil || json.Unmarshal(raw, &response) != nil || response.OK != nil && !*response.OK || string(response.Data) == "null" || json.Unmarshal(response.Data, data) != nil {
		return errors.New("飞书读取失败，请检查 lark-cli 登录、文档类型和阅读权限")
	}
	return nil
}

type wikiNode struct {
	Space    string `json:"space_id"`
	Token    string `json:"node_token"`
	Type     string `json:"obj_type"`
	NodeType string `json:"node_type"`
	Child    bool   `json:"has_child"`
	Title    string
}
type larkPage struct {
	Nodes  []wikiNode
	Files  []struct{ Type, Token, Name string }
	More   bool   `json:"has_more"`
	Cursor string `json:"page_token"`
	Next   string `json:"next_page_token"`
}

func larkDirectory(ctx context.Context, u *url.URL) (Inventory, error) {
	var inv Inventory
	base := "https://" + u.Host
	drive := strings.HasPrefix(u.Path, "/drive/folder/")
	var queue []string
	var root wikiNode
	seen := map[string]bool{}
	invalid := errors.New("飞书目录结果不完整，未替换已同步的目录")
	add := func(n wikiNode) error {
		if n.Type == "" || !tokenPattern.MatchString(n.Token) || n.Space != "" && n.Space != root.Space {
			return invalid
		}
		if seen[n.Token] {
			return nil
		}
		seen[n.Token] = true
		if n.NodeType == "shortcut" {
			inv.Skipped++
			return nil
		}
		if n.Child {
			queue = append(queue, n.Token)
		}
		if n.Type == "docx" {
			inv.Members = append(inv.Members, Member{base + "/wiki/" + n.Token, n.Title, "doc"})
		} else {
			inv.Skipped++
		}
		return nil
	}
	if drive {
		queue = append(queue, path.Base(u.Path))
		seen[queue[0]] = true
	} else {
		if err := larkCommand(ctx, &root, "wiki", "+node-get", "--node-token", u.String()); err != nil || root.Space == "" {
			return inv, errors.New("无法定位 Wiki 目录，请粘贴有权限的 Wiki 节点或云盘文件夹链接")
		}
		if err := add(root); err != nil {
			return inv, err
		}
	}
	for len(queue) > 0 {
		parent := queue[0]
		queue = queue[1:]
		cursors := map[string]bool{}
		for cursor := ""; ; {
			args := []string{"wiki", "+node-list", "--space-id", root.Space, "--parent-node-token", parent, "--page-size", "50"}
			if drive {
				params := map[string]any{"folder_token": parent, "page_size": 200}
				if cursor != "" {
					params["page_token"] = cursor
				}
				payload, _ := json.Marshal(params)
				args = []string{"drive", "files", "list", "--params", string(payload)}
			} else if cursor != "" {
				args = append(args, "--page-token", cursor)
			}
			var p larkPage
			if err := larkCommand(ctx, &p, args...); err != nil {
				return inv, err
			}
			if drive {
				if p.Files == nil {
					return inv, invalid
				}
				for _, f := range p.Files {
					if f.Type == "" || !tokenPattern.MatchString(f.Token) {
						return inv, invalid
					}
					if seen[f.Token] {
						continue
					}
					seen[f.Token] = true
					switch f.Type {
					case "folder":
						queue = append(queue, f.Token)
					case "docx":
						inv.Members = append(inv.Members, Member{base + "/docx/" + f.Token, f.Name, "doc"})
					default:
						inv.Skipped++
					}
				}
			} else {
				if p.Nodes == nil {
					return inv, invalid
				}
				for _, n := range p.Nodes {
					if err := add(n); err != nil {
						return inv, err
					}
				}
			}
			if !p.More {
				break
			}
			cursor = p.Cursor
			if drive && p.Next != "" {
				cursor = p.Next
			}
			if cursor == "" {
				cursor = p.Next
			}
			if cursor == "" || cursors[cursor] {
				return inv, invalid
			}
			cursors[cursor] = true
		}
	}
	return inv, nil
}
