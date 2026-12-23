// Package githubpr binds a GitHub pull request to a reviewed work item and
// tested commit. The host supplies authentication, persistence and approvals.
package githubpr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// API executes gh api --hostname github.com with the given arguments.
type API func(context.Context, ...string) (string, error)

type Request struct {
	Repo, Base, Head, SHA, Project, Item string
	Number                               int
}

var (
	repoName    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+$`)
	sha         = regexp.MustCompile(`^[0-9a-f]{40}$`)
	ref         = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_./-]*$`)
	project     = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$`)
	id          = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
	errMismatch = errors.New("GitHub PR 与指定仓库、工作项、分支或实测提交不符")
)

func ValidRepo(name string) bool {
	return repoName.MatchString(name) && !strings.HasSuffix(name, "/.") && !strings.HasSuffix(name, "/..")
}

func (r Request) valid() bool {
	return ValidRepo(r.Repo) && sha.MatchString(r.SHA) && ref.MatchString(r.Base) && ref.MatchString(r.Head) && r.Base != r.Head && !strings.Contains(r.Base+r.Head, "..") && project.MatchString(r.Project) && id.MatchString(r.Item)
}
func (r Request) marker() string { return "Meegle: " + r.Project + "/" + r.Item }
func (r Request) URL() string {
	return "https://github.com/" + r.Repo + "/pull/" + strconv.Itoa(r.Number)
}

// Create is non-idempotent. Record intent before calling and reconcile by
// branch if the reply is lost. Never copy a requirement body into the PR.
func (r Request) Create(ctx context.Context, api API) (int, error) {
	if !r.valid() || r.Number != 0 {
		return 0, errMismatch
	}
	data, err := api(ctx, "repos/"+r.Repo+"/pulls", "--method", "POST", "-f", "head="+r.Head, "-f", "base="+r.Base, "-f", "title=feat: "+r.Project+"/"+r.Item, "-f", "body="+r.marker())
	if err != nil {
		return 0, err
	}
	var result struct {
		Number int
		URL    string `json:"html_url"`
	}
	if json.Unmarshal([]byte(data), &result) != nil || result.Number <= 0 {
		return 0, errMismatch
	}
	r.Number = result.Number
	if !strings.EqualFold(result.URL, r.URL()) {
		return 0, errMismatch
	}
	return r.Number, nil
}

const query = `query($owner:String!, $repo:String!, $number:Int!) {
 repository(owner:$owner, name:$repo) {
  nameWithOwner
  pullRequest(number:$number) {
   number body state headRefName baseRefName headRefOid headRepository { nameWithOwner }
   isDraft autoMergeRequest { enabledAt } mergeable mergeStateStatus reviewDecision
   mergeCommit { oid }
   commits(last:1) { nodes { commit { oid statusCheckRollup {
    state contexts(first:100) { totalCount pageInfo { hasNextPage } nodes {
     __typename
     ... on CheckRun { status conclusion }
     ... on StatusContext { state }
    } }
   } } } }
  }
 }
}`

type pull struct {
	Number                                            int
	Body, State, HeadRefName, BaseRefName, HeadRefOid string
	HeadRepository                                    struct{ NameWithOwner string }
	IsDraft                                           *bool
	AutoMergeRequest                                  json.RawMessage
	Mergeable, MergeStateStatus, ReviewDecision       string
	MergeCommit                                       struct{ OID string }
	Commits                                           struct {
		Nodes []struct {
			Commit struct {
				OID               string
				StatusCheckRollup *struct {
					State    string
					Contexts struct {
						TotalCount int
						PageInfo   struct{ HasNextPage *bool }
						Nodes      []struct {
							Type                      string `json:"__typename"`
							Status, Conclusion, State string
						}
					}
				}
			}
		}
	}
}

func (r Request) get(ctx context.Context, api API) (pull, error) {
	if !r.valid() || r.Number <= 0 {
		return pull{}, errMismatch
	}
	owner, name, _ := strings.Cut(r.Repo, "/")
	raw, err := api(ctx, "graphql", "-f", "query="+query, "-f", "owner="+owner, "-f", "repo="+name, "-F", "number="+strconv.Itoa(r.Number))
	if err != nil {
		return pull{}, err
	}
	var data struct {
		Errors []json.RawMessage
		Data   struct {
			Repository struct {
				NameWithOwner string
				PullRequest   pull
			}
		}
	}
	if json.Unmarshal([]byte(raw), &data) != nil || len(data.Errors) != 0 {
		return pull{}, errors.New("GitHub PR 结果不完整，请检查 gh 登录和读取权限")
	}
	p := data.Data.Repository.PullRequest
	if !strings.EqualFold(data.Data.Repository.NameWithOwner, r.Repo) || !strings.EqualFold(p.HeadRepository.NameWithOwner, r.Repo) || p.Number != r.Number || p.HeadRefName != r.Head || p.BaseRefName != r.Base || p.HeadRefOid != r.SHA {
		return pull{}, errMismatch
	}
	linked := false
	for line := range strings.SplitSeq(p.Body, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "Meegle:") {
			if line != r.marker() || linked {
				return pull{}, errMismatch
			}
			linked = true
		}
	}
	if !linked {
		return pull{}, errMismatch
	}
	return p, nil
}

// Check requires an explicit review decision and the complete rollup on the
// exact head. Unknown or truncated evidence can never authorize a merge.
func (r Request) Check(ctx context.Context, api API) (bool, string, error) {
	p, err := r.get(ctx, api)
	if err != nil {
		return false, "", err
	}
	if p.State != "OPEN" || p.IsDraft == nil || *p.IsDraft || string(p.AutoMergeRequest) != "null" {
		return false, "", errors.New("GitHub PR 必须开放、非草稿且未启用自动合并")
	}
	if len(p.Commits.Nodes) != 1 || p.Commits.Nodes[0].Commit.OID != r.SHA {
		return false, "", errMismatch
	}
	rollup := p.Commits.Nodes[0].Commit.StatusCheckRollup
	if rollup == nil {
		return false, "等待 GitHub CI", nil
	}
	checks := rollup.Contexts
	if checks.PageInfo.HasNextPage == nil || *checks.PageInfo.HasNextPage || checks.TotalCount != len(checks.Nodes) {
		return false, "", errors.New("GitHub 检查项不完整或超过 100 项，已停止合入")
	}
	success := false
	for _, check := range checks.Nodes {
		result := check.Conclusion
		switch check.Type {
		case "CheckRun":
			if check.Status != "COMPLETED" {
				return false, "等待 GitHub CI 完成", nil
			}
		case "StatusContext":
			result = check.State
		default:
			return false, "", errors.New("无法确认 GitHub 检查项类型")
		}
		switch result {
		case "SUCCESS":
			success = true
		case "NEUTRAL", "SKIPPED":
		case "PENDING", "EXPECTED":
			return false, "等待 GitHub CI 完成", nil
		default:
			return false, "", errors.New("GitHub CI 未通过，请检查后重试")
		}
	}
	if !success || rollup.State != "SUCCESS" {
		return false, "等待 GitHub CI 成功", nil
	}
	if p.ReviewDecision == "" {
		return false, "", errors.New("GitHub 未返回审批结论，请确认目标分支要求 PR 审批")
	}
	if p.ReviewDecision != "APPROVED" {
		return false, "等待 GitHub PR 审批", nil
	}
	if p.Mergeable != "MERGEABLE" || p.MergeStateStatus != "CLEAN" {
		return false, "等待 GitHub 解决冲突或合并限制", nil
	}
	return true, "GitHub CI、审批、分支及工作项核对通过", nil
}

// Merge uses the server's expected-head condition. Always verify the receipt,
// including on error. Do not replay a request with an ambiguous outcome.
func (r Request) Merge(ctx context.Context, api API) error {
	if !r.valid() || r.Number < 1 {
		return errMismatch
	}
	raw, err := api(ctx, fmt.Sprintf("repos/%s/pulls/%d/merge", r.Repo, r.Number), "--method", "PUT", "-f", "sha="+r.SHA, "-f", "merge_method=merge")
	if err != nil {
		return err
	}
	var result struct {
		Merged bool
		SHA    string
	}
	if json.Unmarshal([]byte(raw), &result) != nil || !result.Merged || !sha.MatchString(result.SHA) {
		return errors.New("未收到 GitHub 合并回执")
	}
	return nil
}
func (r Request) MergedCommit(ctx context.Context, api API) (string, error) {
	p, err := r.get(ctx, api)
	if err != nil {
		return "", err
	}
	if p.State != "MERGED" || !sha.MatchString(p.MergeCommit.OID) {
		return "", errors.New("GitHub 尚未确认合并，请稍后重新查询")
	}
	return p.MergeCommit.OID, nil
}
