package work

import (
	"context"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/agent"
	kb "github.com/yintamaa/life-agent/internal/knowledge"
	"github.com/yintamaa/life-agent/internal/store"
)

func TestLibraryOrganizer(t *testing.T) {
	ctx := context.Background()
	m, s, _ := assistantRig(t, func(sp agent.Spec) string {
		if !sp.ReadOnly || !strings.Contains(sp.Prompt, "按批灰度") || !strings.Contains(sp.Prompt, "每天发布") {
			return "bad"
		}
		return "核对发布频率"
	})
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	k, err := s.SaveKnowledge(ctx, store.Knowledge{Title: "部署", Body: "按批灰度", Kind: "知识", State: "active"})
	check(err)
	d := store.LibrarySource{Link: "https://example.org/guide"}
	d.ID, err = s.AddLink(ctx, d)
	check(err)
	check(s.PublishLink(ctx, d, kb.Snapshot{Documents: []kb.Document{{Title: "发布", Text: "每天发布"}}}, nil))
	check(m.OrganizeLibrary(ctx))
	reports, err := s.LibraryReports(ctx)
	check(err)
	if len(reports) > 0 {
		t.Fatal("unexpected dispatch")
	}
	check(s.SetCursor(ctx, "library", "ai", "yes"))
	waitFor(t, "organization", func() bool {
		check(m.OrganizeLibrary(ctx))
		reports, err = s.LibraryReports(ctx)
		check(err)
		for _, r := range reports {
			if r.State == "running" {
				return false
			}
			if r.Result != "核对发布频率" {
				t.Fatal(r)
			}
			ro, err := s.IsReadOnlyTask(ctx, r.Task)
			check(err)
			if !ro {
				t.Fatal("lost read-only restriction")
			}
			return true
		}
		return false
	})
	check(m.OrganizeLibrary(ctx))
	again, err := s.LibraryReports(ctx)
	check(err)
	if len(again) != 1 {
		t.Fatal(again)
	}
	k.Body = "新版"
	_, err = s.SaveKnowledge(ctx, k)
	check(err)
	groups, err := s.Collections(ctx)
	check(err)
	if _, stale := reports[groups[0].Batches()[0].ID]; stale {
		t.Fatal("stale report")
	}
}
