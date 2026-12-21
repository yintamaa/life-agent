package goal

import (
	"errors"
	"strings"
	"time"
)

// Receipt is supplied by the integrating host, never by the candidate author.
type Receipt struct {
	Version  string `json:"version"`
	Entry    string `json:"entry"`
	Result   string `json:"result"`
	Recovery string `json:"recovery"`
}

type Goal struct {
	Integration bool     `json:"integration,omitempty"`
	Receipt     *Receipt `json:"receipt,omitempty"`
	ID          string   `json:"id"`
	Mode        string   `json:"mode"`
	Target      string   `json:"target"`
	State       string   `json:"state"`
	Reason      string   `json:"reason,omitempty"`
	Turns       int      `json:"turns"`
	Limit       int      `json:"limit"`
	Idle        int      `json:"idle,omitempty"`
	Notes       []string `json:"notes,omitempty"`
	Evidence    string   `json:"evidence,omitempty"`
	Lesson      string   `json:"lesson,omitempty"`
	Winner      string   `json:"winner,omitempty"`

	StartedAt    int64        `json:"started_at,omitempty"`
	FirstReport  int64        `json:"first_report,omitempty"`
	FinishedAt   int64        `json:"finished_at,omitempty"`
	Assignments  []Assignment `json:"assignments,omitempty"`
	LessonReview string       `json:"lesson_review,omitempty"`
}

func (goal *Goal) Open() bool {
	return goal != nil && (goal.State == "active" || goal.State == "paused")
}

// Unsettled also covers a reviewed candidate awaiting the host. Such a
// candidate must not schedule more turns or get silently replaced.
func (goal *Goal) Unsettled() bool {
	return goal.Open() || goal != nil && goal.State == "candidate"
}

func (goal *Goal) RequiresReview() bool {
	return goal.Open() && goal.Mode != "focus"
}

func New(id, target, mode string, limit int) (*Goal, error) {
	if limit == 0 {
		limit = 12
	}
	if limit < 3 || limit > 30 || (mode != "focus" && mode != "team" && mode != "compare") {
		return nil, errors.New("请选择目标模式及 3 到 30 轮的上限")
	}
	if strings.TrimSpace(id) == "" || strings.TrimSpace(target) == "" {
		return nil, errors.New("目标和 ID 不能为空")
	}
	return &Goal{ID: id, Mode: mode, Target: target, State: "active", Limit: limit, StartedAt: time.Now().UnixMilli()}, nil
}

func (goal *Goal) Pause(reason string) {
	if goal.State == "active" {
		goal.State, goal.Reason = "paused", reason
	}
}

func (goal *Goal) Control(command string, busy bool) error {
	if !goal.Open() && !(goal.Unsettled() && command == "end") {
		return errors.New("目标已变化，请刷新")
	}
	switch command {
	case "pause":
		goal.Pause("已暂停调度，已启动的回合仍会运行")
	case "resume":
		if goal.State != "paused" || busy {
			return errors.New("请等当前回合结束后再恢复")
		}
		if goal.Turns >= goal.Limit {
			goal.Limit += 6
		}
		goal.State, goal.Reason, goal.Idle = "active", "", 0
	case "end":
		if busy {
			return errors.New("请先暂停调度，等本轮结束再退出")
		}
		goal.State, goal.Reason = "ended", "已退出目标模式，已有便签仍可单独处理"
	default:
		return errors.New("未知操作")
	}
	return nil
}

func (goal *Goal) available() bool {
	if goal.Turns >= goal.Limit {
		goal.Pause("本次轮次已用完")
	}
	return goal.State == "active"
}

func (goal *Goal) BeginTurn() bool {
	if !goal.available() {
		return false
	}
	goal.Turns++
	return true
}

type Progress struct {
	Started     []string
	Applied     bool
	Waiting     bool
	Unavailable bool
	Problem     string
}

func (goal *Goal) Advance(progress Progress) bool {
	if goal.State != "active" {
		return false
	}
	goal.Notes = append(goal.Notes, progress.Started...)
	if !goal.available() {
		return false
	}
	if progress.Applied {
		goal.Idle = 0
	}
	if progress.Unavailable {
		goal.Pause("无法读取便签状态")
		return false
	}
	if progress.Waiting {
		return false
	}
	if !progress.Applied {
		goal.Idle++
	}
	if goal.Idle >= 2 {
		goal.Pause("连续两轮没有可执行动作，请核对进度")
		if progress.Problem != "" {
			goal.Reason += "：" + progress.Problem
		}
		return false
	}
	return true
}

type Result struct {
	Lesson                 string
	ID, RoleID, ReviewOf   string
	Version, ReviewVersion int64
	Accepted               bool
}

func Reviewed(results []Result, id string, version int64) bool {
	for _, result := range results {
		if result.Accepted && result.ID != id && result.ReviewOf == id && version > 0 && result.ReviewVersion == version {
			return true
		}
	}
	return false
}

type Delivery struct {
	Evidence, Lesson, Winner, Feedback string
	LessonReview                       string
	Results                            []Result
	Pending, OpenWork                  bool
}

func (goal *Goal) Finish(delivery Delivery) error {
	if goal.State != "active" {
		return errors.New("目标未在执行")
	}
	if delivery.Pending {
		return errors.New("先处理待答问题、新要求和督办回报")
	}
	if delivery.OpenWork {
		return errors.New("还有未关闭的便签，请先验收")
	}
	if strings.TrimSpace(delivery.Evidence) == "" || strings.TrimSpace(delivery.Lesson) == "" && delivery.LessonReview == "" {
		return errors.New("交付需要 evidence 和 lesson")
	}
	if goal.RequiresReview() || delivery.LessonReview != "" || delivery.Winner != "" && len(delivery.Results) > 0 {
		owned := make(map[string]bool)
		for _, id := range goal.Notes {
			owned[id] = true
		}
		var results []Result
		for _, result := range delivery.Results {
			if owned[result.ID] && result.ID != "" && result.Accepted {
				results = append(results, result)
			}
		}
		candidates := make(map[string]int64)
		for _, result := range results {
			if result.RoleID != "" && result.ReviewOf == "" && Reviewed(results, result.ID, result.Version) {
				candidates[result.ID] = result.Version
			}
		}
		if candidates[delivery.Winner] == 0 && (goal.RequiresReview() || delivery.LessonReview != "") {
			return errors.New("winner 必须是本目标中已独立复核并验收的执行便签")
		}
		if goal.Mode == "compare" {
			if len(candidates) < 2 || strings.TrimSpace(delivery.Feedback) == "" {
				return errors.New("比选需要两份独立复核通过的交付和 feedback 取舍理由")
			}
			delivery.Evidence += "\n取舍依据：" + delivery.Feedback
		}
		for _, review := range results {
			if review.ReviewOf != delivery.Winner || review.ReviewVersion <= 0 || review.ReviewVersion != candidates[delivery.Winner] || review.RoleID == "" || strings.TrimSpace(review.Lesson) == "" {
				continue
			}
			if delivery.LessonReview == review.ID || delivery.LessonReview == "" && review.Lesson == delivery.Lesson {
				goal.LessonReview, delivery.Lesson = review.ID, review.Lesson
				break
			}
		}
		if delivery.LessonReview != "" && goal.LessonReview == "" {
			return errors.New("该复核未确认获选版本的经验，请移除 lesson_review 并填写草稿 lesson")
		}
		if candidates[delivery.Winner] > 0 {
			goal.Winner = delivery.Winner
		}
	}
	goal.FinishedAt = time.Now().UnixMilli()
	goal.State, goal.Reason = "done", ""
	if goal.Integration {
		goal.State, goal.Reason = "candidate", "候选已复核，等待整合和真实入口验收"
	}
	goal.Evidence, goal.Lesson = delivery.Evidence, delivery.Lesson
	return nil
}

// Integrate records verification of the selected candidate only.
func (g *Goal) Integrate(id, winner string, receipt Receipt) error {
	if g == nil || !g.Integration || g.State != "candidate" || g.ID != id || g.Winner == "" || winner != g.Winner {
		return errors.New("当前目标或候选已变化，不能确认落地")
	}
	for _, field := range []string{receipt.Version, receipt.Entry, receipt.Result, receipt.Recovery} {
		if strings.TrimSpace(field) == "" || len(field) > 2048 {
			return errors.New("需提供实际版本、正式入口、真实结果和失败恢复验证")
		}
	}
	g.Receipt = &receipt
	g.State, g.Reason = "done", ""
	return nil
}
