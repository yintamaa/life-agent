package work

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestStudioRecallAndHandoff(t *testing.T) {
	ctx := context.Background()
	m, db, rt := assistantRig(t, func(agent.Spec) string { return "好" })
	k := store.Knowledge{Title: "查询优先级", Body: "先查看链路追踪", Kind: "经验", State: "active", Project: "Demo"}
	k, err := db.SaveKnowledge(ctx, k)
	if err != nil {
		t.Fatal(err)
	}
	if matches, err := db.Knowledge(ctx, "active", "链路追"); err != nil || len(matches) != 1 {
		t.Fatal(matches, err)
	}
	if !strings.Contains(db.Recall(ctx, "#Demo 查看链路"), k.Body) {
		t.Fatal("FTS recall")
	}
	if db.Recall(ctx, "描述 Demo") != "" {
		t.Fatal("scope leak")
	}
	task, err := m.Ask(ctx, "#Demo 以后默认用中文")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(promptsOf(t, rt, task.ID, 1)[0], k.Body) {
		t.Fatal("missing memory")
	}
	waitFor(t, "assistant idle", func() bool { main, ok := m.Main(ctx); return ok && !mainBusy(main) })
	now := time.Now().Add(time.Second)
	report, err := db.ReviewMemory(ctx, now)
	if err != nil || report.Added != 0 {
		t.Fatal(report, err)
	}
	if report, err = db.ReviewMemory(ctx, now); err != nil || report.Added != 0 {
		t.Fatal(report, err)
	}
	if db.Recall(ctx, "") != "" {
		t.Fatal("scoped memory exposed")
	}
	if list, err := db.Knowledge(ctx, "pending", ""); err != nil || len(list) != 0 {
		t.Fatal("confirmation requested", list, err)
	}
	list, err := db.Knowledge(ctx, "active", "默认用中文")
	if err != nil || len(list) != 1 || !list[0].Automatic || list[0].Project != "Demo" {
		t.Fatal(err, list)
	}
	// A separate private preference follows handoff without the project tag.
	if _, err = m.Ask(ctx, "以后请简明作答"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "preference turn", func() bool { main, ok := m.Main(ctx); return ok && !mainBusy(main) })
	list, err = db.Knowledge(ctx, "active", "简明作答")
	if err != nil || len(list) != 1 || list[0].Project != "" {
		t.Fatal(err, list)
	}
	pref := list[0]
	pref.Body = "简明作答"
	if _, err = db.SaveKnowledge(ctx, pref); err != nil {
		t.Fatal(err)
	}
	if _, err = db.SaveKnowledge(ctx, pref); err == nil {
		t.Fatal("stale edit")
	}
	next, err := m.Handoff(ctx)
	if err != nil {
		t.Fatal(err)
	}
	prompt := promptsOf(t, rt, next.ID, 1)[0]
	if !strings.Contains(prompt, pref.Body) || strings.Contains(prompt, k.Body) {
		t.Fatalf("handover lost preference or leaked scoped body")
	}
	waitFor(t, "new assistant idle", func() bool { main, ok := m.Main(ctx); return ok && !mainBusy(main) })
	k.State = "archive"
	k, err = db.SaveKnowledge(ctx, k)
	if err != nil || strings.Contains(db.Recall(ctx, "#Demo"), k.Body) {
		t.Fatal("archive", err)
	}
	if err = db.DeleteKnowledge(ctx, k.ID, k.Updated); err != nil {
		t.Fatal(err)
	}
}

func TestStudioDevModes(t *testing.T) {
	m, db, rt := assistantRig(t, func(agent.Spec) string { return "已分析" })
	ctx := context.Background()
	d := store.DevSource{Repo: "demo/test", Mode: "notify"}
	add := func(id string) {
		t.Helper()
		ok, err := db.AddDevEvent(ctx, store.DevEvent{ID: id, Thread: "#17", Title: id, Repo: d.Repo, Kind: "ci"})
		if !ok || err != nil {
			t.Fatal(ok, err)
		}
		m.DispatchDev(ctx)
	}
	get := func(id string) store.DevEvent {
		e, err := db.DevEvent(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return e
	}
	save := func() {
		if _, err := db.SaveDevSource(ctx, d, false); err != nil {
			t.Fatal(err)
		}
	}
	save()
	add("one")
	if get("one").State != "notice" {
		t.Fatal("unexpected dispatch")
	}
	if err := m.DevAction(ctx, "one", "analyze", "dev"); err != nil {
		t.Fatal(err)
	}
	if err := m.DevAction(ctx, "one", "analyze", "dev"); err == nil {
		t.Fatal("duplicate dispatch")
	}
	d.Mode = "agent"
	d.Agent = "dev"
	save()
	for _, id := range []string{"two", "three"} {
		add(id)
		waitFor(t, "tracked idle", func() bool { m.DispatchDev(ctx); e := get(id); return e.State == "sent" && e.TaskState == "idle" })
	}
	if get("two").Task != get("three").Task || get("one").Task == get("two").Task {
		t.Fatal("wrong subscription")
	}
	d.Mode = "advise"
	save()
	add("four")
	waitFor(t, "four", func() bool { return get("four").TaskState == "idle" })
	if get("four").Task == get("three").Task {
		t.Fatal("advise reused thread")
	}
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if len(rt.specs) != 4 {
		t.Fatal(len(rt.specs))
	}
	for _, sp := range rt.specs {
		if !sp.ReadOnly {
			t.Fatal("unsafe turn")
		}
	}
}

func TestStudioDigestOnlyProposes(t *testing.T) {
	ctx := context.Background()
	m, db, _ := assistantRig(t, func(sp agent.Spec) string {
		if strings.Contains(sp.Prompt, "只分析下列") {
			if !sp.ReadOnly || !strings.Contains(sp.Prompt, "项目交接") {
				return "invalid"
			}
			return "[{\"title\":\"交接\",\"kind\":\"知识\",\"body\":\"先查验收记录\",\"state\":\"active\"}]"
		}
		return "项目交接完成"
	})
	if _, err := m.Ask(ctx, "项目交接有哪些步骤"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "assistant idle", func() bool { main, ok := m.Main(ctx); return ok && !mainBusy(main) })
	if _, err := m.StartDigest(ctx, time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "digest", func() bool {
		if err := m.CollectDigest(ctx); err != nil {
			t.Fatal(err)
		}
		d, _ := db.LastDigest(ctx)
		return d.State != "running"
	})
	d, _ := db.LastDigest(ctx)
	if d.Added != 1 || d.State != "done" || db.Recall(ctx, "交接") != "" {
		t.Fatal("unexpected digest", d)
	}
	if _, err := m.StartDigest(ctx, time.Now().Add(2*time.Second)); err == nil {
		t.Fatal("no new inputs")
	}
}
