package work

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/internal/delivery"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/githubpr"
	"github.com/yintamaa/life-agent/pkg/meegle"
)

// Stage positions are persisted under store.DeliveryTemplate.
const (
	intake = iota
	design
	designReview
	readerReview
	signOff
	implement
	writeTests
	snapshot
	verify
	codeReview
	publish
	checks
	confirmMerge
	merge
	receipt
)

var stages = []string{"读取飞书项目工作项和代码基线", "编写技术方案", "核对实现与风险", "独立验收评审", "确认技术方案", "实现需求", "编写测试", "固定提交", "执行测试", "代码评审", "推送分支并关联合并请求", "等待 CI 与仓库审批", "确认合入版本", "复核并自动合入", "核验合入结果"}

type DeliveryProfile struct {
	Meegle            bool     `yaml:"-" json:"meegle,omitempty"`
	ProjectSlug       string   `yaml:"project_slug" json:"project_slug,omitempty"`
	Adapter           string   `yaml:"adapter" json:"-"`
	Agent             string   `yaml:"agent" json:"agent"`
	Project           string   `yaml:"project" json:"project,omitempty"`
	Repo              string   `yaml:"repo" json:"repo,omitempty"`
	Target            string   `yaml:"target" json:"target,omitempty"`
	Host              string   `yaml:"origin_host" json:"origin_host,omitempty"`
	Exclusive         bool     `yaml:"exclusive_source" json:"exclusive_source"`
	Tests             []string `yaml:"test" json:"test"`
	workspace, policy string
}
type deliveryRunner struct {
	root, codex string
	profiles    []DeliveryProfile
	// Guarded by automationMu. Never hold it across git, test or forge calls.
	active map[string]context.CancelFunc
}

func (m *Manager) ConfigureDelivery(root, codex string, info node.Info, profiles []DeliveryProfile) error {
	root, err := filepath.Abs(filepath.Join(root, "deliveries"))
	if err != nil {
		return err
	}
	if strings.HasPrefix(codex, "~/") {
		home, e := os.UserHomeDir()
		if e != nil {
			return e
		}
		codex = filepath.Join(home, codex[2:])
	}
	if codex == "" {
		codex = "codex"
	}
	m.delivery = deliveryRunner{root: root, codex: codex, active: make(map[string]context.CancelFunc)}
	for _, p := range profiles {
		if p.Adapter == "" {
			continue
		}
		p.Meegle = delivery.Adapter(p.Adapter) == delivery.Meegle
		if p.Meegle {
			if !meegle.ValidProject(p.Project) {
				return errors.New("请在 deliveries.project 指定飞书项目空间标识")
			}
			if p.ProjectSlug != "" && !meegle.ValidProject(p.ProjectSlug) {
				return errors.New("请核对飞书项目链接中的空间短名 project_slug")
			}
			if p.Repo != "" && (p.Host != "github.com" || !githubpr.ValidRepo(p.Repo)) {
				return errors.New("内置发布仅支持 github.com 的 owner/repo，请检查 origin_host 和 repo")
			}
		} else if !filepath.IsAbs(p.Adapter) {
			return errors.New("交付适配器请填写 meegle 或已审核程序的绝对路径")
		}
		a, ok := m.preset(p.Agent)
		for _, w := range info.Workspaces {
			if w.Name == a.Workspace {
				p.workspace = w.Path
			}
		}
		if !ok || a.Node != info.Name || p.workspace == "" || a.Runtime != "codex" || len(p.Tests) == 0 || p.Tests[0] == "" {
			return fmt.Errorf("交付需要本机 Codex 预设与测试命令：%s", p.Agent)
		}
		if p.Repo != "" {
			_, _, err := delivery.ParseItem(p.Project + "/1")
			if !p.Exclusive || p.Host == "" || err != nil || p.Project == "" || !regexp.MustCompile(`^[\w.-]+(/[\w.-]+)+$`).MatchString(p.Repo) || !regexp.MustCompile(`^[\w][\w./-]*$`).MatchString(p.Target) || strings.Contains(p.Target, "..") {
				return fmt.Errorf("请核实交付项目、仓库、目标和源分支独占权限：%s", p.Agent)
			}
		}
		for _, old := range m.delivery.profiles {
			if old.Agent == p.Agent {
				return errors.New("交付 Agent 配置重复")
			}
		}
		policy, _ := json.Marshal([]any{p, p.workspace, a, codex, p.Adapter})
		p.policy = fmt.Sprintf("%x", sha256.Sum256(policy))
		m.delivery.profiles = append(m.delivery.profiles, p)
	}
	return nil
}
func (m *Manager) DeliveryProfiles() []DeliveryProfile { return m.delivery.profiles }
func (m *Manager) deliveryProfile(agent string) (DeliveryProfile, bool) {
	for _, p := range m.delivery.profiles {
		if p.Agent == agent {
			return p, true
		}
	}
	return DeliveryProfile{}, false
}

func (m *Manager) StartDelivery(ctx context.Context, agent, input string) (store.WorkflowRun, error) {
	var r store.WorkflowRun
	p, ok := m.deliveryProfile(agent)
	if !ok {
		return r, errors.New("未配置此交付 Agent")
	}
	var project, item string
	var err error
	if p.Meegle {
		project = p.Project
		item, err = meegle.Resolve(ctx, "meegle", project, p.ProjectSlug, input)
	} else {
		project, item, err = delivery.ParseItem(input)
	}
	if err != nil {
		return r, err
	}
	if p.Project != "" && project != p.Project {
		return r, errors.New("飞书项目空间与交付仓库不匹配")
	}
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	prior, err := m.store.FindDelivery(ctx, project, item, p.Repo, agent)
	if err == nil {
		return prior, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return r, err
	}
	id := rand.Text()
	d := &store.Delivery{Profile: agent, Policy: p.policy, Project: project, Item: item, Branch: "life-agent/meego-" + item + "-" + id, Repo: p.Repo, Target: p.Target}
	r = store.WorkflowRun{ID: id, TemplateID: store.DeliveryTemplate, Name: "飞书项目 · " + project + "/" + item, State: store.RunRunning, CreatedAt: time.Now(), Delivery: d}
	for i, name := range stages {
		if i == publish && p.Repo == "" {
			break
		}
		step := store.Step{Instruction: name, Confirm: i == signOff || i == confirmMerge}
		if agentStage(i) {
			step.Agent = agent
		}
		r.Steps = append(r.Steps, store.RunStep{Step: step})
	}
	err = m.store.SaveRun(ctx, &r)
	return r, err
}

type DeliveryDecision struct {
	Revision int    `json:"revision"`
	Action   string `json:"action"`
	Feedback string `json:"feedback"`
	Head     string `json:"head"`
	MR       int    `json:"mr"`
}

func record(r *store.WorkflowRun, text string) {
	d := r.Delivery
	d.History = append(d.History, time.Now().Format(time.RFC3339)+" · "+text)
}
func resetStage(s *store.RunStep) {
	if s.TaskID != "" {
		s.Previous = append(s.Previous, s.TaskID)
	}
	s.TaskID = ""
	s.Output = ""
}
func rework(r *store.WorkflowRun, to int, feedback string) {
	d := r.Delivery
	if to == design && r.Steps[design].Output != "" {
		feedback = clip(feedback, 4000) + "\n上版方案：" + r.Steps[design].Output
	}
	record(r, "退回"+stages[to]+" · "+clip(feedback, 600))
	for i := to; i < len(r.Steps); i++ {
		resetStage(&r.Steps[i])
	}
	d.Feedback, d.Head, d.Tested, d.Approved, d.ApprovedUntil, d.Next = feedback, "", "", "", 0, 0
	r.Current, r.State, r.Error = to, store.RunRunning, ""
}
func nextStage(r *store.WorkflowRun) {
	r.Current++
	r.State, r.Error = store.RunRunning, ""
	r.Delivery.Next = 0
	if r.Current == len(r.Steps) {
		r.State = store.RunDone
	} else if r.Steps[r.Current].Confirm {
		r.State = store.RunWaiting
	}
}

func (m *Manager) DeliveryAction(ctx context.Context, id string, q DeliveryDecision) (store.WorkflowRun, error) {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	r, err := m.store.WorkflowRun(ctx, id)
	if err != nil {
		return r, err
	}
	d := r.Delivery
	if d == nil || r.Revision != q.Revision || r.State == store.RunDone || r.State == store.RunCancelled {
		return r, errors.New("流程状态已变化，请刷新")
	}
	if cancel := m.delivery.active[id]; cancel != nil {
		if q.Action != "cancel" || r.Current == publish || r.Current >= merge || agentStage(r.Current) {
			return r, errors.New("步骤正在提交结果，请稍后刷新")
		}
		cancel()
	}
	failed, waiting := r.State == store.RunFailed, r.State == store.RunWaiting
	feedback := strings.TrimSpace(q.Feedback)
	if len(feedback) > 4000 {
		return r, errors.New("修改意见过长")
	}
	switch {
	case q.Action == "cancel":
		record(&r, "停止后续步骤")
		err = m.stopWorkflowTask(ctx, &r)
		return r, err
	case waiting && r.Current == signOff && q.Action == "design":
		record(&r, "本人确认方案")
		r.Steps[signOff].Output = "已确认本次方案和测试范围"
		d.Feedback = ""
		nextStage(&r)
	case waiting && r.Current == confirmMerge && q.Action == "merge" && q.MR == d.MR && q.MR > 0 && q.Head != "" && q.Head == d.Tested && d.Head == q.Head:
		d.Approved, d.ApprovedUntil = q.Head, time.Now().Add(10*time.Minute).Unix()
		r.Steps[confirmMerge].Output = fmt.Sprintf("本人确认 #%d @ %s", d.MR, d.Approved)
		record(&r, r.Steps[confirmMerge].Output)
		nextStage(&r)
	case q.Action == "revise" && (waiting || failed) && feedback != "" && r.Current > intake && r.Current < merge && d.Pending == "":
		to := implement
		if r.Current <= signOff {
			to = design
		}
		rework(&r, to, feedback)
	case failed && r.Current == publish && q.Action == "bind" && q.MR > 0 && d.Pending == "create":
		d.MR, d.Pending = q.MR, ""
		record(&r, fmt.Sprintf("手工关联待核验合并请求 #%d", q.MR))
		nextStage(&r)
	case failed && q.Action == "retry" && d.Pending != "create":
		if r.Current == merge {
			r.Current = checks
			d.Approved = ""
			d.ApprovedUntil = 0
			resetStage(&r.Steps[confirmMerge])
		}
		resetStage(&r.Steps[r.Current])
		r.State, r.Error, d.Next = store.RunRunning, "", 0
	default:
		return r, errors.New("当前状态不允许此操作，请核对版本和修改意见")
	}
	err = m.store.SaveRun(ctx, &r)
	return r, err
}

// One worker per run. A fresh revision check prevents a stale scheduler
// snapshot from dispatching a canceled step. Writes from a stopped worker lose.
func (m *Manager) queueDelivery(parent context.Context, r store.WorkflowRun) {
	m.automationMu.Lock()
	defer m.automationMu.Unlock()
	if m.delivery.active == nil {
		m.delivery.active = make(map[string]context.CancelFunc)
	}
	if m.updating || len(m.delivery.active) >= 3 || m.delivery.active[r.ID] != nil || r.Delivery.Next > time.Now().Unix() {
		return
	}
	latest, err := m.store.WorkflowRun(parent, r.ID)
	if err != nil || latest.Revision != r.Revision || latest.State != store.RunRunning {
		return
	}
	timeout := 2 * time.Minute
	if r.Current == verify {
		timeout = 30 * time.Minute
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	m.delivery.active[r.ID] = cancel
	m.bg.Add(1)
	go func() {
		defer m.bg.Done()
		defer cancel()
		rev := r.Revision
		err := m.runDeliveryStep(ctx, &r)
		m.automationMu.Lock()
		defer m.automationMu.Unlock()
		delete(m.delivery.active, r.ID)
		if parent.Err() != nil {
			return
		}
		saved, e := m.store.WorkflowRun(parent, r.ID)
		if e != nil || saved.Revision != r.Revision || saved.State != store.RunRunning {
			return
		}
		if err != nil && !automaticRevision(&r, err) {
			r.State, r.Error = store.RunFailed, err.Error()
			record(&r, stages[r.Current]+" · "+clip(r.Error, 300))
		} else if rev == r.Revision && r.Current == saved.Current && agentStage(r.Current) {
			return
		}
		if e = m.store.SaveRun(parent, &r); e != nil {
			slog.Error("save delivery", "id", r.ID, "err", e)
		}
	}()
}

func automaticRevision(r *store.WorkflowRun, err error) bool {
	d := r.Delivery
	switch {
	case (r.Current == designReview || r.Current == readerReview) && errors.Is(err, errReviewBlocked) && !d.Revised:
		d.Revised = true
		rework(r, design, "自动修订："+err.Error())
	case ((r.Current == codeReview && errors.Is(err, errReviewBlocked)) || (r.Current == verify && errors.Is(err, delivery.ErrTests))) && !d.Repaired:
		d.Repaired = true
		rework(r, implement, "自动修复："+err.Error()+"\n"+clip(r.Steps[r.Current].Output, 4000))
	default:
		return false
	}
	return true
}

func agentStage(i int) bool {
	return i == design || i == designReview || i == readerReview || i == implement || i == writeTests || i == codeReview
}

func (m *Manager) runDeliveryStep(ctx context.Context, r *store.WorkflowRun) error {
	d := r.Delivery
	p, ok := m.deliveryProfile(d.Profile)
	if !ok || p.policy != d.Policy {
		return errors.New("交付配置已变化，请恢复原配置或取消后新建")
	}
	adapter := delivery.Adapter(p.Adapter)
	s := &r.Steps[r.Current]
	c := delivery.Checkout{Dir: filepath.Join(m.delivery.root, r.ID), Host: p.Host, Codex: m.delivery.codex, Workspace: p.workspace, Tests: p.Tests, D: d}
	var err error
	switch r.Current {
	case intake:
		s.Output, err = adapter.ReadItem(ctx, d)
		if err == nil {
			err = c.Prepare(ctx)
		}
	case snapshot:
		s.Output, err = c.Commit(ctx)
	case verify:
		s.Output, err = c.Test(ctx)
	case publish:
		if d.Pending == "create" {
			return errors.New("创建合并请求的结果未知，请按分支核实后关联合并请求编号，禁止重复创建")
		}
		if err = adapter.BeforePush(ctx); err != nil {
			return err
		}
		if err = c.Push(ctx); err != nil {
			return err
		}
		if d.MR == 0 {
			d.Pending = "create"
			if err = m.store.SaveRun(ctx, r); err != nil {
				return err
			}
			if err = adapter.CreateMR(ctx, d); err != nil {
				return fmt.Errorf("请核实分支上的合并请求后关联：%w", err)
			}
			d.Pending = ""
		}
		s.Output = fmt.Sprintf("合并请求 #%d · %s → %s", d.MR, d.Branch, d.Target)
	case checks:
		var ready bool
		ready, s.Output, err = adapter.Check(ctx, d)
		if err == nil && !ready {
			d.Next = time.Now().Add(45 * time.Second).Unix()
			return nil
		}
	case merge:
		ready, msg, e := adapter.Check(ctx, d)
		if e != nil {
			return e
		}
		if !ready || d.Approved != d.Tested || time.Now().Unix() >= d.ApprovedUntil {
			return errors.New("授权失效，请重新核验并确认 · " + msg)
		}
		// Cross the durable boundary before the non-idempotent operation.
		// A crash from here on can only recover by reading the receipt.
		s.Output = "已登记一次性合入授权"
		nextStage(r)
		d.Pending = "merge"
		if err = m.store.SaveRun(ctx, r); err != nil {
			return err
		}
		if err = adapter.Merge(ctx, d); err != nil {
			s.Output = "合入响应不明确，将只读核验"
		}
		return nil
	case receipt:
		s.Output, err = c.Receipt(ctx, adapter)
		if err == nil {
			d.Pending = ""
		}
	default:
		if !agentStage(r.Current) {
			return errors.New("缺少本人确认")
		}
		if s.TaskID == "" {
			s.TaskID = "delivery-" + reservedTaskID()
			if err = m.store.SaveRun(ctx, r); err != nil {
				return err
			}
		}
		t, e := m.store.GetTask(ctx, s.TaskID)
		if errors.Is(e, sql.ErrNoRows) {
			_, err = m.Create(ctx, CreateReq{Agent: p.Agent, Title: r.Name + " · " + stages[r.Current], Instruction: deliveryPrompt(r), reservedID: s.TaskID, deliveryDir: c.Dir, readOnly: r.Current != implement && r.Current != writeTests})
			return err
		}
		if e != nil {
			return e
		}
		if busyStatus(t.Status) {
			return nil
		}
		if t.Status != store.TaskIdle || t.Error != "" || strings.TrimSpace(t.Result) == "" {
			return errors.New(orName(t.Error, "任务中断或无有效输出，请检查后重试"))
		}
		if len(t.Result) > 32000 {
			return errors.New("产物过长，请精简后重试")
		}
		s.Output = t.Result
		if r.Current == implement && d.BeforeTests == "" {
			d.BeforeTests, err = c.Tree(ctx)
		}
		if r.Current == designReview || r.Current == readerReview || r.Current == codeReview {
			err = reviewVerdict(t.Result)
		}
	}
	if err != nil {
		return err
	}
	nextStage(r)
	return nil
}
