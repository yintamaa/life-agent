// Package meegle reads one Feishu Project work item with the official Meegle
// CLI. It does not log in, install tools, read credentials or mutate the item.
package meegle

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

const Provider = "meegle.cli@1"

var (
	projectKey = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$`)
	itemID     = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
	errInvalid = errors.New("飞书项目返回的工作项不完整或与请求不符，请核对空间和编号")
)

type Item struct {
	ID    string
	Title string
	// Data excludes the CLI envelope, including diagnostics and request metadata.
	Data json.RawMessage
}

// Fields is the public issue.read@1 result. Never return the work item body
// to a title-only workflow.
func (i Item) Fields() map[string]string {
	return map[string]string{"id": i.ID, "title": i.Title, "revision": fmt.Sprintf("%x", sha256.Sum256(i.Data))}
}

type output struct{ data bytes.Buffer }

func (o *output) Write(p []byte) (int, error) {
	if len(p) > (1<<20)-o.data.Len() {
		return 0, errors.New("飞书项目响应过大")
	}
	return o.data.Write(p)
}

func ValidProject(value string) bool { return projectKey.MatchString(value) }

var errMissing = errors.New("找不到 meegle，请在工作台电脑安装 @lark-project/meegle 并检查 PATH")

func run(ctx context.Context, path string, args ...string) ([]byte, error) {
	cmd := toolcmd.CommandContext(ctx, path, args...)
	cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "PATH=" + os.Getenv("PATH"), "MEEGLE_NO_UPDATE_CHECK=1", "MEEGLE_TELEMETRY=disabled", "MEEGLE_AI_HANDOFF=disabled"}
	cmd.WaitDelay = 2 * time.Second
	var out output
	cmd.Stdout = &out
	err := cmd.Run()
	return out.data.Bytes(), err
}

// Resolve accepts a configured project key or its explicit URL alias. Never
// forward query parameters, credentials, or redirects to the CLI.
func Resolve(ctx context.Context, executable, project, slug, input string) (string, error) {
	input = strings.TrimSpace(input)
	if !ValidProject(project) || slug != "" && !ValidProject(slug) {
		return "", errors.New("请检查 project 和 project_slug")
	}
	name, id, _ := strings.Cut(input, "/")
	if strings.Contains(input, "://") {
		u, err := url.Parse(input)
		if err != nil || u.Scheme != "https" || u.User != nil || (u.Host != "project.feishu.cn" && u.Host != "meegle.com" && u.Host != "www.meegle.com") || len(input) > 4096 {
			return "", errors.New("请使用飞书项目或 Meegle 官方工作项链接，也可填写空间标识/编号")
		}
		u.RawQuery, u.Fragment, u.ForceQuery = "", "", false
		path, err := exec.LookPath(executable)
		if err != nil {
			return "", errMissing
		}
		child, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		data, err := run(child, path, "url", "decode", "--url", u.String(), "--format", "json")
		var result struct {
			Kind string `json:"url_kind"`
			Name string `json:"simple_name"`
			ID   string `json:"work_item_id"`
		}
		if err != nil || json.Unmarshal(data, &result) != nil || result.Kind != "workitem_detail" {
			return "", errors.New("meegle 未识别工作项详情链接，请使用空间标识/编号")
		}
		name, id = result.Name, result.ID
		if slug != "" && name != slug {
			return "", errors.New("链接与配置的飞书项目空间短名不匹配")
		}
	}
	if !itemID.MatchString(id) {
		return "", errors.New("请输入工作项链接或空间标识/数字编号")
	}
	if name != project && (slug == "" || slug != name) {
		return "", errors.New("工作项不在已授权空间，请核对 project 和 project_slug")
	}
	return id, nil
}

// Read uses the selected executable with the current OS user's CLI profile.
// Set description only for workflows authorized to read the requirement.
func Read(ctx context.Context, executable, project, id string, description bool) (Item, error) {
	if !ValidProject(project) || !itemID.MatchString(id) {
		return Item{}, errors.New("请输入飞书项目空间标识和数字编号")
	}
	path, err := exec.LookPath(executable)
	if err != nil {
		return Item{}, errMissing
	}
	// Without a session even "workitem" is hidden by dynamic discovery.
	data, err := run(ctx, path, "auth", "status", "--format", "json")
	if ctx.Err() != nil {
		return Item{}, ctx.Err()
	}
	var status struct {
		Authenticated bool
		Reason        string
	}
	if json.Unmarshal(data, &status) != nil {
		return Item{}, errors.New("无法检查 meegle，请在工作台电脑运行 meegle auth status")
	}
	if err != nil || !status.Authenticated {
		if status.Reason == "no local token" || status.Reason == "token rejected by server" {
			return Item{}, errors.New("飞书项目尚未登录或授权已失效，请在工作台电脑运行 meegle auth login 后重试")
		}
		return Item{}, errors.New("无法核实飞书项目登录状态，请检查网络后运行 meegle auth status")
	}
	args := []string{"workitem", "get", "--project-key", project, "--work-item-id", id, "--format", "json", "--envelope"}
	if description {
		args = append(args, "--fields", `["description"]`, "--auto-paginate")
	}
	data, err = run(ctx, path, args...)
	if ctx.Err() != nil {
		return Item{}, ctx.Err()
	}
	if err != nil {
		return Item{}, errors.New("读取飞书项目失败，请核对空间标识、工作项编号和阅读权限后重试")
	}
	return parse(data, project, id)
}

func parse(data []byte, project, id string) (Item, error) {
	var response struct {
		Data  json.RawMessage
		Error json.RawMessage
		Meta  struct {
			Truncated bool
			HasMore   bool `json:"has_more"`
		}
	}
	if json.Unmarshal(data, &response) != nil || (len(response.Error) > 0 && string(response.Error) != "null") || response.Meta.Truncated || response.Meta.HasMore {
		return Item{}, errInvalid
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(response.Data, &obj) != nil || obj == nil {
		return Item{}, errInvalid
	}
	var found bool
	var title string
	for _, fields := range []json.RawMessage{response.Data, obj["work_item_attribute"]} {
		if len(fields) == 0 {
			continue
		}
		var attr struct {
			ID         json.RawMessage `json:"id"`
			WorkItemID json.RawMessage `json:"work_item_id"`
			Project    string          `json:"project_key"`
			Name       string          `json:"work_item_name"`
			Title      string
			Short      string `json:"name"`
			HasMore    bool   `json:"has_more"`
			Pagination struct {
				HasMore bool `json:"has_more"`
			}
		}
		if json.Unmarshal(fields, &attr) != nil || attr.Project != "" && attr.Project != project || attr.HasMore || attr.Pagination.HasMore {
			return Item{}, errInvalid
		}
		for _, v := range []json.RawMessage{attr.ID, attr.WorkItemID} {
			if len(v) == 0 {
				continue
			}
			if string(v) != id && string(v) != `"`+id+`"` {
				return Item{}, errInvalid
			}
			found = true
		}
		for _, v := range []string{attr.Name, attr.Short, attr.Title} {
			if strings.TrimSpace(v) != "" {
				title = strings.TrimSpace(v)
				break
			}
		}
	}
	if !found || title == "" {
		return Item{}, errInvalid
	}
	return Item{ID: id, Title: title, Data: response.Data}, nil
}
