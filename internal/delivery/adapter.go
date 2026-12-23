package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/githubpr"
	"github.com/yintamaa/life-agent/pkg/meegle"
)

var itemPattern = regexp.MustCompile(`^([a-zA-Z0-9][a-zA-Z0-9_-]{0,79})/(?:story/detail/|issue/detail/)?([1-9][0-9]{0,18})$`)

func ParseItem(s string) (string, string, error) {
	s = strings.TrimSpace(s)
	if u, err := url.Parse(s); err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil {
		s = strings.Trim(u.Path, "/")
	}
	match := itemPattern.FindStringSubmatch(s)
	if match == nil {
		return "", "", errors.New("请输入飞书项目工作项链接或项目/数字编号")
	}
	return match[1], match[2], nil
}

type Adapter string

// Meegle is an explicit opt-in. Existing absolute adapter paths keep their
// original protocol, including their previous authorization boundaries.
const Meegle Adapter = "meegle"

func githubAPI(ctx context.Context, args ...string) (string, error) {
	return command(ctx, "", append([]string{"gh", "api", "--hostname", "github.com"}, args...)...)
}

func githubRequest(d *store.Delivery) githubpr.Request {
	return githubpr.Request{Repo: d.Repo, Base: d.Target, Head: d.Branch, SHA: d.Tested, Project: d.Project, Item: d.Item, Number: d.MR}
}

func (adapter Adapter) BeforePush(ctx context.Context) error {
	if adapter != Meegle {
		return nil
	}
	if _, err := command(ctx, "", "gh", "auth", "status", "--hostname", "github.com", "--active"); err != nil {
		return errors.New("未能确认 GitHub 登录，推送前请在工作台电脑检查 gh auth status")
	}
	return nil
}

func (adapter Adapter) cli(ctx context.Context, dst any, args ...string) error {
	out, err := command(ctx, "", append([]string{string(adapter), "--json"}, args...)...)
	if err != nil {
		return err
	}
	var envelope struct {
		Status string
		Data   json.RawMessage
	}
	if json.Unmarshal([]byte(out), &envelope) != nil || envelope.Status != "success" || string(envelope.Data) == "null" || json.Unmarshal(envelope.Data, dst) != nil {
		return errors.New("无法确认交付适配器返回结果，请检查登录、权限和 CLI 版本")
	}
	return nil
}

func (adapter Adapter) ReadItem(ctx context.Context, d *store.Delivery) (string, error) {
	if adapter == Meegle {
		item, err := meegle.Read(ctx, "meegle", d.Project, d.Item, true)
		if err != nil {
			return "", err
		}
		if len(item.Data) > 32000 {
			return "", errors.New("需求过长，请精简需求正文后重试")
		}
		return string(item.Data), nil
	}
	var raw json.RawMessage
	if err := adapter.cli(ctx, &raw, "issue", "item", "get", "--project-key", d.Project, "--work-item-id", d.Item); err != nil {
		return "", err
	}
	return requirement(raw, d.Item)
}

// The CLI has returned both unwrapped records and MCP text envelopes.
func requirement(raw json.RawMessage, id string) (string, error) {
	for range 7 {
		var obj map[string]json.RawMessage
		if json.Unmarshal(raw, &obj) != nil {
			var list []json.RawMessage
			if json.Unmarshal(raw, &list) != nil || len(list) != 1 {
				break
			}
			raw = list[0]
			continue
		}
		if obj["isError"] != nil && string(obj["isError"]) != "false" {
			break
		}
		key := obj["work_item_id"]
		if key == nil {
			key = obj["id"]
		}
		if key != nil && strings.Trim(string(key), "\"") != id {
			break
		}
		hasContent := false
		for _, field := range []string{"name", "title", "work_item_name", "description", "fields"} {
			value := strings.TrimSpace(string(obj[field]))
			if value != "" && value != "null" && value != "[]" && value != "{}" && strings.Trim(value, "\" \t") != "" {
				hasContent = true
			}
		}
		if key != nil && hasContent {
			if len(raw) > 32000 {
				return "", errors.New("需求过长，请精简需求正文后重试")
			}
			return string(raw), nil
		}
		if obj["text"] != nil {
			var text string
			if json.Unmarshal(obj["text"], &text) != nil {
				break
			}
			raw = json.RawMessage(text)
			continue
		}
		raw = nil
		for _, k := range []string{"result", "content", "data", "work_item", "work_items", "items"} {
			if obj[k] != nil {
				raw = obj[k]
				break
			}
		}
		if raw == nil {
			break
		}
	}
	return "", errors.New("未读到与编号一致的飞书项目工作项正文，已停止")
}

func (c Checkout) Push(ctx context.Context) error {
	d := c.D
	if !sha.MatchString(d.Head) || d.Head != d.Tested {
		return errors.New("尚未验证该提交")
	}
	if err := c.clean(ctx, d.Head); err != nil {
		return err
	}
	remote, err := c.remote(ctx)
	if err != nil {
		return err
	}
	_, err = git(ctx, c.Dir, "push", "--no-follow-tags", "--", remote, d.Head+":refs/heads/"+d.Branch)
	return err
}

func (adapter Adapter) CreateMR(ctx context.Context, d *store.Delivery) error {
	if adapter == Meegle {
		req := githubRequest(d)
		number, err := req.Create(ctx, githubAPI)
		if err != nil {
			return err
		}
		d.MR = number
		d.URL = githubRequest(d).URL()
		return nil
	}
	var result struct{ MergeRequest struct{ Number int } }
	err := adapter.cli(ctx, &result, "forge", "mr", "create", "-R", d.Repo, "--head", d.Branch, "--base", d.Target, "--title", "feat: "+d.Project+"/"+d.Item, "--issue", d.Item, "--merge-method", "merge_commit")
	if err != nil {
		return err
	}
	if result.MergeRequest.Number <= 0 {
		return errors.New("未返回合并请求编号")
	}
	d.MR = result.MergeRequest.Number
	return nil
}

type detail struct {
	MR struct {
		Number                                                         int
		Status, SourceBranchName, TargetBranchName, URL, MergeCommitId string
		Draft, AutoMerge, SquashCommits                                *bool
	} `json:"merge_request"`
	Version   struct{ SourceCommitId string }
	WorkItems struct {
		Items []struct {
			ID string `json:"external_id"`
		}
	} `json:"work_items"`
}

func (adapter Adapter) get(ctx context.Context, d *store.Delivery) (detail, error) {
	var data detail
	err := adapter.cli(ctx, &data, "forge", "mr", "get", strconv.Itoa(d.MR), "-R", d.Repo, "--work-items")
	if err != nil {
		return data, err
	}
	m := data.MR
	if d.MR <= 0 || m.Number != d.MR || m.SourceBranchName != d.Branch || m.TargetBranchName != d.Target || !sha.MatchString(d.Tested) || d.Head != d.Tested || data.Version.SourceCommitId != d.Tested {
		return data, errors.New("MR 分支或提交与已测试版本不符，禁止合入")
	}
	for _, link := range data.WorkItems.Items {
		if link.ID == d.Item {
			if u, e := url.Parse(m.URL); e == nil && u.Scheme == "https" && u.Host != "" && u.User == nil {
				d.URL = m.URL
			}
			return data, nil
		}
	}
	return data, errors.New("未核实 MR 与当前工作项的关联")
}

type status struct {
	MR struct {
		Head   string `json:"source_commit_id"`
		Status string
		Number int
	} `json:"merge_request"`
	Mergeability struct {
		Mergeable bool
		Checks    []struct {
			Name, Reason string
			Passed       bool
		}
	}
	Review struct {
		Disapproved []string `json:"disapproved_by"`
	}
	Runs struct {
		Truncated bool
		Total     int `json:"total_count"`
		Items     []struct{ Conclusion, Name string }
	} `json:"check_runs"`
}

func (adapter Adapter) Check(ctx context.Context, d *store.Delivery) (bool, string, error) {
	if adapter == Meegle {
		req := githubRequest(d)
		if d.Tested != d.Head {
			return false, "", errors.New("提交与已测试版本不符")
		}
		ok, msg, err := req.Check(ctx, githubAPI)
		if err == nil {
			d.URL = req.URL()
		}
		return ok, msg, err
	}
	data, err := adapter.get(ctx, d)
	if err != nil {
		return false, "", err
	}
	m := data.MR
	if m.Status != "open" || m.Draft == nil || *m.Draft || m.AutoMerge == nil || *m.AutoMerge || m.SquashCommits == nil || *m.SquashCommits {
		return false, "", errors.New("要求开放、非草稿、未开启平台自动合入且不压缩提交的 MR")
	}
	var s status
	if err = adapter.cli(ctx, &s, "forge", "mr", "status", strconv.Itoa(d.MR), "-R", d.Repo); err != nil {
		return false, "", err
	}
	if s.MR.Number != d.MR || s.MR.Status != "open" || s.MR.Head != d.Tested {
		return false, "", errors.New("检查期间 MR 已变化")
	}
	return s.ready()
}
func (s status) ready() (bool, string, error) {
	required := map[string]bool{"checkNoConflict": true, "checkAutomaticCheckPassed": true, "checkReviewPassed": true}
	var blocked []string
	for _, check := range s.Mergeability.Checks {
		delete(required, check.Name)
		if !check.Passed {
			blocked = append(blocked, check.Name+" "+check.Reason)
		}
	}
	if len(required) > 0 || s.Runs.Truncated || s.Runs.Total > len(s.Runs.Items) {
		return false, "", errors.New("冲突、CI 或评审检查不完整，不能放行")
	}
	if len(s.Review.Disapproved) > 0 {
		blocked = append(blocked, "存在反对意见")
	}
	success := false
	for _, run := range s.Runs.Items {
		switch run.Conclusion {
		case "succeeded":
			success = true
		case "neutral", "skipped":
		case "":
			blocked = append(blocked, run.Name+" 等待 CI")
		default:
			return false, "", fmt.Errorf("CI 未通过：%s %s", run.Name, run.Conclusion)
		}
	}
	if !success {
		blocked = append(blocked, "等待实际成功的 CI")
	}
	if !s.Mergeability.Mergeable {
		blocked = append(blocked, "平台尚未允许合入")
	}
	if len(blocked) > 0 {
		return false, strings.Join(blocked, " · "), nil
	}
	return true, "CI、评审、冲突和工作项检查均通过", nil
}

// The custom adapter protocol has no expected-SHA option. Require an
// operator-configured exclusive source branch in addition to fresh checks.
func (adapter Adapter) Merge(ctx context.Context, d *store.Delivery) error {
	if adapter == Meegle {
		if d.Approved != d.Tested || d.Tested != d.Head {
			return errors.New("未确认该提交")
		}
		return githubRequest(d).Merge(ctx, githubAPI)
	}
	var result json.RawMessage
	return adapter.cli(ctx, &result, "forge", "mr", "merge", strconv.Itoa(d.MR), "-R", d.Repo, "--merge-method", "merge_commit", "--squash-commits", "false")
}
func (adapter Adapter) mergedCommit(ctx context.Context, d *store.Delivery) (string, error) {
	if adapter == Meegle {
		return githubRequest(d).MergedCommit(ctx, githubAPI)
	}
	data, err := adapter.get(ctx, d)
	if err != nil {
		return "", err
	}
	if data.MR.Status != "merged" || !sha.MatchString(data.MR.MergeCommitId) || d.Approved != d.Tested {
		return "", errors.New("尚未核实已合入，请核对平台后重新查询，不会重发合入命令")
	}
	return data.MR.MergeCommitId, nil
}

func (c Checkout) Receipt(ctx context.Context, adapter Adapter) (string, error) {
	d := c.D
	if d.Approved != d.Tested || d.Tested != d.Head || !sha.MatchString(d.Tested) {
		return "", errors.New("合入提交未经确认")
	}
	commit, err := adapter.mergedCommit(ctx, d)
	if err != nil {
		return "", err
	}
	remote, err := c.remote(ctx)
	if err != nil {
		return "", err
	}
	if _, err = git(ctx, c.Dir, "fetch", "--no-tags", "--", remote, "refs/heads/"+d.Target); err != nil {
		return "", err
	}
	if _, err = git(ctx, c.Dir, "merge-base", "--is-ancestor", commit, "FETCH_HEAD"); err != nil {
		return "", errors.New("目标分支未包含平台返回的合并提交")
	}
	parent, err := git(ctx, c.Dir, "rev-parse", commit+"^2")
	if err != nil || parent != d.Tested {
		return "", errors.New("合并提交的源版本与已测试提交不符，请人工核查")
	}
	return "合并请求 #" + strconv.Itoa(d.MR) + " 已合入 " + d.Target + " · " + commit, nil
}
