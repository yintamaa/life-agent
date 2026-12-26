package store

import (
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/pkg/memory"
)

func TestMemoryNaturalConflictAndNarrowerAudience(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	w := memory.NewWorkspace("node", "docs", "/repo")
	check := func(want string, forbid ...string) {
		v, e := s.MemoryContext(ctx, "工作台名称", memory.PlanFor("工作台名称", w, true), 3600)
		if e != nil || !strings.Contains(v.Text, want) {
			t.Fatal(want, v, e)
		}
		for _, key := range forbid {
			if strings.Contains(v.Text, key) {
				t.Fatal("stale preference", key, v)
			}
		}
	}
	first := learn(t, s, "工作台以后只显示短名称", w, false)
	learn(t, s, "以后工作台详情里显示完整名称", w, false)
	second := learn(t, s, "以后工作台只显示全名", w, false)
	if second.Action != "replaced" || first.ID != second.ReplacedID {
		t.Fatal(first, second)
	}
	check("只显示全名", "只显示短名称")
	check("详情里显示完整名称", "只显示短名称")
	if e := s.UndoMemory(ctx, second.ID, second.Updated); e != nil {
		t.Fatal(e)
	}
	check("只显示短名称", "只显示全名")
	check("详情里显示完整名称", "只显示全名")
	p := learn(t, s, "以后汇报先说能不能用", w, true)
	q := learn(t, s, "本项目汇报以后先讲风险", w, true)
	if !q.Shared || p.Shared {
		t.Fatal(p, q)
	}
	v, e := s.MemoryContext(ctx, "本项目进展", memory.PlanFor("本项目进展", w, false), 9600)
	if e != nil || strings.Contains(v.Text, "能不能用") || !strings.Contains(v.Text, "先讲风险") {
		t.Fatal(v, e)
	}
	if got := s.Recall(ctx, "进展"); !strings.Contains(got, "能不能用") || strings.Contains(got, "先讲风险") {
		t.Fatal(got)
	}
}
