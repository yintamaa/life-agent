package store

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/memory"
)

func learn(t *testing.T, s *Store, text string, ws memory.Workspace, main bool) MemoryReceipt {
	t.Helper()
	c, ok := memory.Capture(text, ws, main)
	if !ok {
		t.Fatalf("input not recognized: %s", text)
	}
	r, err := s.Learn(t.Context(), "test-task", c)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func memoryRows(t *testing.T, s *Store, state string) []Knowledge {
	t.Helper()
	list, err := s.Knowledge(t.Context(), state, "")
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func TestMemoryRevisions(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	w := memory.NewWorkspace("mac", "repo", "/repo")
	first := learn(t, s, "以后周报写两段", w, false)
	retry := learn(t, s, "以后周报写两段", w, false)
	if retry.ID != first.ID || retry.Updated != first.Updated || retry.Action != "unchanged" {
		t.Fatal(first, retry)
	}
	next := learn(t, s, "周报改成三段", w, false)
	if next.Action != "replaced" || !next.Shared || next.Project != "repo" {
		t.Fatal(next)
	}
	items := memoryRows(t, s, "active")
	if len(items) != 1 || !items[0].Replaces || !items[0].Automatic || !items[0].Shared || items[0].Task != "test-task" || items[0].Body != "周报改成三段" {
		t.Fatal(items)
	}
	if err := s.UndoMemory(ctx, first.ID, first.Updated); err == nil {
		t.Fatal("stale undo")
	}
	if err := s.UndoMemory(ctx, next.ID, next.Updated); err != nil {
		t.Fatal(err)
	}
	items = memoryRows(t, s, "active")
	if len(items) != 1 || items[0].ID != first.ID || items[0].Updated <= first.Updated {
		t.Fatal(items)
	}
	if err := s.UndoMemory(ctx, next.ID, next.Updated); err == nil {
		t.Fatal("same undo twice")
	}
	// A stale edit and an attempted move cannot expand an item's audience.
	v := items[0]
	v.Project = ""
	if _, err := s.SaveKnowledge(ctx, v); err == nil {
		t.Fatal("scope changed")
	}
	v = items[0]
	v.Body = "周报使用四段"
	if _, err := s.SaveKnowledge(ctx, v); err != nil {
		t.Fatal(err)
	}
	if err := s.UndoMemory(ctx, items[0].ID, items[0].Updated); err == nil {
		t.Fatal("manual edit undone")
	}
	if _, err := s.SaveKnowledge(ctx, v); err == nil {
		t.Fatal("stale edit")
	}
	if rows := memoryRows(t, s, "active"); len(rows) != 1 || rows[0].Automatic || !rows[0].Shared {
		t.Fatal(rows)
	}
	if collections, err := s.Collections(ctx); err != nil || len(collections) > 0 {
		t.Fatal("automatic context included in library batch", collections, err)
	}
}

func TestMemoryNoResurrection(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	ws := memory.Workspace{}
	old := learn(t, s, "以后默认用中文", ws, true)
	now := learn(t, s, "改用英文", ws, true)
	prior := memoryRows(t, s, "archive")[0]
	if prior.ID != old.ID {
		t.Fatal(prior)
	}
	if err := s.DeleteKnowledge(ctx, prior.ID, prior.Updated); err != nil {
		t.Fatal(err)
	}
	if err := s.UndoMemory(ctx, now.ID, now.Updated); err == nil {
		t.Fatal("resurrected deletion")
	}
	if !strings.Contains(s.Recall(ctx, ""), "改用英文") {
		t.Fatal("partial revert")
	}
	if r := learn(t, s, "忘记语言偏好", ws, true); r.Action != "forgotten" {
		t.Fatal(r)
	}
	if s.Recall(ctx, "英语") != "" {
		t.Fatal("forgotten item recalled")
	}
	for i := range 2 {
		r, err := s.ReviewMemory(ctx, time.Now().Add(time.Duration(i)*time.Hour))
		if err != nil || r.Added != 0 || len(memoryRows(t, s, "pending")) != 0 {
			t.Fatal(r, err)
		}
	}
	if err := s.SetLearning(ctx, false); err != nil {
		t.Fatal(err)
	}
	if r := learn(t, s, "以后默认用中文", ws, true); r.Action != "paused" {
		t.Fatal(r)
	}
	if _, err := s.ReserveDigest(ctx, "paused", time.Now()); err == nil {
		t.Fatal("digest while paused")
	}
	if err := s.SetLearning(ctx, true); err != nil {
		t.Fatal(err)
	}
	if len(memoryRows(t, s, "active")) > 0 {
		t.Fatal("paused turn replayed")
	}
}

func TestMemoryRankingAndScopes(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	w := memory.NewWorkspace("node", "repo", "/ab/repo")
	for i := range 32 {
		if _, err := s.SaveKnowledge(ctx, Knowledge{Kind: "偏好", Title: fmt.Sprintf("格式%d", i), Body: fmt.Sprintf("个人偏好%d", i), State: "active"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.SaveKnowledge(ctx, Knowledge{Kind: "知识", Title: "发布前置步骤", Project: "repo", Body: "回滚开关是青竹", Source: "会议草案第七页", State: "active"}); err != nil {
		t.Fatal(err)
	}
	ask := func(text string, ws memory.Workspace, worker bool) memory.Context {
		t.Helper()
		c, err := s.MemoryContext(ctx, text, memory.PlanFor(text, ws, worker), 9600)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	hit := ask("#repo 回滚开关是什么", w, false)
	if !strings.Contains(hit.Text, "青竹") || !strings.Contains(hit.Text, "会议草案第七页") || len(hit.Included) > 6 || hit.Included[0].Project != "repo" {
		t.Fatal(hit)
	}
	learn(t, s, "#repo 以后周报写两段", w, true)
	learn(t, s, "#其他 以后周报使用表格", w, true)
	learn(t, s, "以后用中文", w, true)
	got := ask("写本周周报", w, true)
	if len(got.Included) != 1 || !strings.Contains(got.Text, "写两段") || strings.Contains(got.Text, "中文") || strings.Contains(got.Text, "青竹") || strings.Contains(got.Text, "个人偏好") || strings.Contains(got.Text, "表格") {
		t.Fatal(got)
	}
	for _, foreign := range []memory.Workspace{{}, memory.NewWorkspace("node", "repo", "/cd/repo"), memory.NewWorkspace("another", "repo", "/ab/repo")} {
		if ask("写周报", foreign, true).Text != "" || strings.Contains(ask("#repo 写周报", foreign, false).Text, "写两段") {
			t.Fatal("same-name checkout leak")
		}
	}
	if strings.Contains(ask("#其他 写周报", w, false).Text, "写两段") || ask("#其他 写周报", w, true).Text != "" {
		t.Fatal("foreign tag")
	}
}

func TestMemoryManualDefaultsAreSelectedWithoutChangingRecords(t *testing.T) {
	ctx, s := t.Context(), newStore(t)
	save := func(k Knowledge) Knowledge {
		t.Helper()
		x, err := s.SaveKnowledge(ctx, k)
		if err != nil {
			t.Fatal(err)
		}
		return x
	}
	add := func(title, body string) Knowledge {
		return save(Knowledge{Kind: "偏好", Title: title, Body: body, State: "active"})
	}
	a := add("周报使用表格", "周报使用表格")
	b := add("周报禁用表格", "周报禁用表格")
	// An exact text match should not resurrect the old default. Reproduce
	// same-millisecond saves deterministically on both slow and fast hosts.
	if _, err := s.db.Exec("UPDATE knowledge SET updated=? WHERE id=?", b.Updated, a.ID); err != nil {
		t.Fatal(err)
	}
	if got := s.Recall(ctx, a.Title); strings.Contains(got, a.Body) || !strings.Contains(got, b.Body) {
		t.Fatal("old instruction won by rank", got)
	}
	if len(memoryRows(t, s, "active")) != 2 || len(memoryRows(t, s, "archive")) != 0 {
		t.Fatal("retrieval rewrote manual knowledge")
	}
	b.State = "archive"
	save(b)
	if got := s.Recall(ctx, "写周报"); !strings.Contains(got, a.Body) || strings.Contains(got, b.Body) {
		t.Fatal("earlier preference should still be available", got)
	}
	old := add("答复语言", "用中文回复")
	fresh := add("答复语言", "用英文回复")
	if got := s.Recall(ctx, "答复语言"); strings.Contains(got, old.Body) || !strings.Contains(got, fresh.Body) {
		t.Fatal("conflicting languages", got)
	}
	old.Body = "用中文回答"
	save(old)
	if got := s.Recall(ctx, "答复语言"); !strings.Contains(got, old.Body) || strings.Contains(got, fresh.Body) {
		t.Fatal("newer edit must beat insertion order", got)
	}
}

func TestConcurrentMemoryChanges(t *testing.T) {
	s := newStore(t)
	ws := memory.NewWorkspace("desk", "repo", "/repo")
	var wg sync.WaitGroup
	for _, text := range []string{"以后用中文", "以后用日语", "以后用英文", "以后用中文", "以后用英语"} {
		wg.Go(func() {
			c, _ := memory.Capture(text, ws, false)
			if _, err := s.Learn(context.Background(), "task", c); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if rows := memoryRows(t, s, "active"); len(rows) != 1 {
		t.Fatal(rows)
	}
}

func TestMemoryUpgradeAndRestart(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "test.db")
	open := func() *Store {
		s, err := Open(path, nil)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := open()
	if _, err := s.db.Exec("DROP TABLE memory_rules"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`INSERT INTO knowledge VALUES('old','旧偏好','原样保留','偏好','','手工','active',11),('pending','建议','需要判断','经验','A','手工','pending',12)`); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s = open()
	auto := learn(t, s, "以后用英文", memory.Workspace{}, true)
	if err := s.SetLearning(ctx, false); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s = open()
	defer s.Close()
	if on, err := s.Learning(ctx); err != nil || on {
		t.Fatal(on, err)
	}
	if len(memoryRows(t, s, "pending")) != 1 || !strings.Contains(s.Recall(ctx, ""), "原样保留") {
		t.Fatal("upgrade")
	}
	if err := s.UndoMemory(ctx, auto.ID, auto.Updated); err != nil {
		t.Fatal(err)
	}
	if rows := memoryRows(t, s, "active"); len(rows) != 1 || rows[0].ID != "old" || rows[0].Updated != 11 {
		t.Fatal(rows)
	}
}

func TestScopedOverridesAndSpecificForget(t *testing.T) {
	s := newStore(t)
	w := memory.NewWorkspace("node", "repo", "/repo")
	learn(t, s, "以后默认用中文", w, true)
	first := learn(t, s, "#repo 以后默认用英文", w, true)
	got, err := s.MemoryContext(t.Context(), "#repo 写周报", memory.PlanFor("#repo 写周报", w, false), 9600)
	if err != nil || !strings.Contains(got.Text, "英文") || strings.Contains(got.Text, "中文") || !strings.Contains(s.Recall(t.Context(), "写周报"), "中文") {
		t.Fatal(err, got)
	}
	next := learn(t, s, "#repo 改用日语", w, true)
	if next.ReplacedID != first.ID {
		t.Fatal(next)
	}
	if r := learn(t, s, "#repo 忘记英文", w, true); r.Action != "missing" {
		t.Fatal(r)
	}
	if r := learn(t, s, "请把标题改成红色", w, false); r.Action != "" {
		t.Fatal("saved one-off edit", r)
	}
}

func TestMemoryCurrentWorkspaceAndPostProvenance(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	ws := memory.NewWorkspace("mac", "repo", "/repo")
	manual, err := s.SaveKnowledge(ctx, Knowledge{Kind: "偏好", State: "active", Project: "repo",
		Title: "仅标签可见", Body: "手动旧条目", Task: "not-authoritative", Automatic: true, Shared: true, Replaces: true})
	if err != nil || manual.Task != "" || manual.Shared || manual.Automatic || manual.Replaces {
		t.Fatal(manual, err)
	}
	learn(t, s, "本项目统一用 npm", ws, true)
	if r := learn(t, s, "这个项目默认用 pnpm", ws, true); r.Action != "replaced" {
		t.Fatal(r)
	}
	recall := func(q string, scope memory.Workspace) string {
		t.Helper()
		got, err := s.MemoryContext(ctx, q, memory.PlanFor(q, scope, false), 3600)
		if err != nil {
			t.Fatal(err)
		}
		return got.Text
	}
	if got := recall("本项目默认用什么？", ws); !strings.Contains(got, "pnpm") || strings.Contains(got, "手动旧条目") || strings.Contains(got, "用 npm") {
		t.Fatal(got)
	}
	if got := recall("#repo 用什么", ws); !strings.Contains(got, "手动旧条目") || !strings.Contains(got, "pnpm") {
		t.Fatal(got)
	}
	for _, got := range []string{recall("用什么", ws), recall("本项目用什么", memory.NewWorkspace("mac", "repo", "/other")), recall("#another 用什么", ws)} {
		if got != "" {
			t.Fatal(got)
		}
	}
}

func TestMemoryUndoForgetAndConflictingRestore(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	ws := memory.Workspace{}
	learn(t, s, "以后默认用中文", ws, true)
	learn(t, s, "改用英语", ws, true)
	r := learn(t, s, "忘掉语言偏好", ws, true)
	if r.Action != "forgotten" {
		t.Fatal(r)
	}
	if err := s.RestoreMemory(ctx, r.ID, r.Updated); err != nil {
		t.Fatal(err)
	}
	v := memoryRows(t, s, "active")[0]
	if v.ID != r.ID || v.Replaces || v.Updated <= r.Updated {
		t.Fatal(v)
	}
	if err := s.RestoreMemory(ctx, r.ID, r.Updated); err == nil {
		t.Fatal("stale restore")
	}
	if err := s.UndoMemory(ctx, v.ID, v.Updated); err != nil || len(memoryRows(t, s, "active")) != 0 {
		t.Fatal("restoring attached stale predecessor", err)
	}
	prior := memoryRows(t, s, "archive")[0]
	next := learn(t, s, "以后用日语", ws, true)
	if err := s.RestoreMemory(ctx, prior.ID, prior.Updated); err == nil || !strings.Contains(err.Error(), "未覆盖") {
		t.Fatal("conflicting restore", err)
	}
	if got := memoryRows(t, s, "active"); len(got) != 1 || got[0].ID != next.ID {
		t.Fatal(got)
	}
}
