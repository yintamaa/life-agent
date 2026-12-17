package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
)

type gitItem struct {
	ID         int64  `json:"id"`
	Number     int    `json:"number"`
	Title      string `json:"title"`
	Body       string `json:"body"`
	URL        string `json:"html_url"`
	Name       string `json:"name"`
	Branch     string `json:"head_branch"`
	Conclusion string `json:"conclusion"`
	Attempt    int    `json:"run_attempt"`
	Pulls      []struct {
		Number int `json:"number"`
	} `json:"pull_requests"`
	Updated time.Time `json:"updated_at"`
}
type gitPayload struct {
	Repository struct {
		Full string `json:"full_name"`
	} `json:"repository"`
	Sender struct {
		Type string `json:"type"`
	} `json:"sender"`
	Action  string  `json:"action"`
	Pull    gitItem `json:"pull_request"`
	Issue   gitItem `json:"issue"`
	Review  gitItem `json:"review"`
	Comment gitItem `json:"comment"`
	Run     gitItem `json:"workflow_run"`
}

var errSkipDev = errors.New("忽略事件")

func parseGitEvent(kind string, raw []byte) (store.DevEvent, error) {
	var p gitPayload
	if err := json.Unmarshal(raw, &p); err != nil {
		return store.DevEvent{}, err
	}
	return p.event(kind)
}
func (p gitPayload) event(kind string) (store.DevEvent, error) {
	e := store.DevEvent{Repo: p.Repository.Full, Kind: "pr"}
	item := p.Pull
	if p.Sender.Type == "Bot" && kind != "workflow_run" {
		return e, errSkipDev
	}
	switch kind {
	case "workflow_run":
		if p.Action != "completed" {
			return e, errSkipDev
		}
		return failure(p.Run, e.Repo)
	case "pull_request":
		switch p.Action {
		case "opened", "reopened", "synchronize", "review_requested", "ready_for_review":
		default:
			return e, errSkipDev
		}
	case "issues", "issue_comment":
		item = p.Issue
		e.Kind = "issue"
		if kind == "issue_comment" {
			item.Body = p.Comment.Body
			item.URL = p.Comment.URL
			e.Kind = "mention"
		}
	case "pull_request_review":
		item.Body = p.Review.Body
		item.URL = p.Review.URL
	case "pull_request_review_comment":
		item.Body = p.Comment.Body
		item.URL = p.Comment.URL
	default:
		return e, errSkipDev
	}
	if item.Number <= 0 {
		return e, errSkipDev
	}
	e.Thread = fmt.Sprintf("#%d", item.Number)
	e.URL = item.URL
	e.Title = p.Action + " · " + item.Title
	e.Detail = limitDetail(item.Body)
	return e, nil
}
func limitDetail(s string) string {
	r := []rune(s)
	if len(r) > 3500 {
		return string(r[:3500]) + "…"
	}
	return s
}
func failure(run gitItem, repo string) (store.DevEvent, error) {
	switch run.Conclusion {
	case "failure", "timed_out", "action_required", "startup_failure":
	default:
		return store.DevEvent{}, errSkipDev
	}
	topic := fmt.Sprintf("run-%d", run.ID)
	if len(run.Pulls) > 0 {
		topic = fmt.Sprintf("#%d", run.Pulls[0].Number)
	}
	return store.DevEvent{Repo: repo, Kind: "ci", Thread: topic, Title: run.Name + " · " + run.Conclusion, Detail: run.Branch, URL: run.URL}, nil
}

// Outbound requests are confined to GitHub. No arbitrary URLs or tokens from
// event metadata. Only a dedicated optional token is used.
func (s *Server) getGit(ctx context.Context, path string, v any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", "https://api.github.com/repos/"+path, nil)
	if err != nil {
		return err
	}
	if key := s.GitHubToken; key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	client := http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("GitHub 连接失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("GitHub HTTP %d，请检查仓库、权限或请求额度", resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(v)
}

func (s *Server) pollLoop(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		ds, err := s.Store.DevSources(ctx)
		if err != nil {
			slog.Warn("dev sources", "err", err)
		}
		for _, d := range ds {
			if ctx.Err() != nil {
				return
			}
			if d.Paused || !d.Poll || !repoPattern.MatchString(d.Repo) {
				continue
			}
			until := max(d.Watermark, time.Now().Add(-15*time.Minute).UnixMilli())
			problem := ""
			if err = s.pollGit(ctx, d); err != nil {
				until = d.Watermark
				problem = err.Error()
			}
			if err = s.Store.DevChecked(ctx, d, until, problem); err != nil {
				slog.Warn("dev watermark", "err", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (s *Server) pollGit(ctx context.Context, d store.DevSource) error {
	return s.readGitEvents(ctx, d, s.getGit)
}
func (s *Server) readGitEvents(ctx context.Context, d store.DevSource, get func(context.Context, string, any) error) error {
	var events []struct {
		ID    string    `json:"id"`
		Type  string    `json:"type"`
		At    time.Time `json:"created_at"`
		Actor struct {
			Login string `json:"login"`
		} `json:"actor"`
		Payload gitPayload `json:"payload"`
	}
	if err := get(ctx, d.Repo+"/events?per_page=100", &events); err != nil {
		return err
	}
	var runs struct {
		Runs []gitItem `json:"workflow_runs"`
	}
	if err := get(ctx, d.Repo+"/actions/runs?status=completed&per_page=50", &runs); err != nil {
		return err
	}
	// Allow for GitHub's laggy public event feed, with persistent ID deduplication.
	since := d.Watermark
	kinds := map[string]string{"PullRequestEvent": "pull_request", "PullRequestReviewEvent": "pull_request_review", "PullRequestReviewCommentEvent": "pull_request_review_comment", "IssuesEvent": "issues", "IssueCommentEvent": "issue_comment"}
	sort.SliceStable(events, func(i, j int) bool { return events[i].At.Before(events[j].At) })
	for _, ev := range events {
		if ev.At.UnixMilli() <= since || strings.HasSuffix(ev.Actor.Login, "[bot]") {
			continue
		}
		e, err := ev.Payload.event(kinds[ev.Type])
		if err != nil {
			continue
		}
		e.Repo = d.Repo
		if _, err = s.ingestDev(ctx, e, "github:"+ev.ID); err != nil {
			return err
		}
	}
	for _, run := range runs.Runs {
		if run.Updated.UnixMilli() <= since {
			continue
		}
		e, err := failure(run, d.Repo)
		if err != nil {
			continue
		}
		if _, err = s.ingestDev(ctx, e, fmt.Sprintf("run:%d:%d", run.ID, run.Attempt)); err != nil {
			return err
		}
	}
	return nil
}
