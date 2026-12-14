package store

import (
	"context"
	"errors"
	"strings"
	"testing"

	kb "github.com/yintamaa/life-agent/internal/knowledge"
)

func TestLibraryLifecycle(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	add := func(path string) LibrarySource {
		d := LibrarySource{Project: "A", Link: "https://example.org/" + path}
		id, e := s.AddLink(ctx, d)
		check(e)
		d.ID = id
		return d
	}
	a, b := add("first"), add("second")
	if _, e := s.AddLink(ctx, a); e == nil {
		t.Fatal("duplicate link")
	}
	put := func(d LibrarySource, body string) {
		check(s.PublishLink(ctx, d, kb.Snapshot{Documents: []kb.Document{{Title: "部署", Text: body}}}, nil))
	}
	group := func() Collection {
		gs, err := s.Collections(ctx)
		check(err)
		if len(gs) != 1 {
			t.Fatalf("unexpected %+v", gs)
		}
		return gs[0]
	}
	put(a, "先检查依赖")
	put(b, "先检查依赖")
	g := group()
	if g.Count != 1 || g.Duplicates != 1 || len(g.Items[0].Sources) != 2 {
		t.Fatal(g)
	}
	if !strings.Contains(s.Recall(ctx, "#A 依赖"), "先检查依赖") || s.Recall(ctx, "部署") != "" || s.Recall(ctx, "#A 无关") != "" || !strings.Contains(s.Recall(ctx, "#A 如何部署"), "example.org") {
		t.Fatal("scope or relevance")
	}
	k := g.Items[0].Knowledge
	k.Kind = "知识"
	k.State = "active"
	if _, e := s.SaveKnowledge(ctx, k); e == nil {
		t.Fatal("edited link")
	}
	if s.DeleteKnowledge(ctx, k.ID, k.Updated) == nil {
		t.Fatal("deleted link")
	}
	put(a, "先检查构建")
	if group().Conflicts != 2 {
		t.Fatal(group())
	}
	check(s.PublishLink(ctx, a, kb.Snapshot{}, errors.New("offline")))
	links, e := s.Links(ctx)
	check(e)
	if links[1].Parts != 1 || links[1].Problem != "offline" || group().Count != 2 {
		t.Fatal(links)
	}
	check(s.LinkAction(ctx, a.ID, "pause"))
	put(a, "隐藏")
	if strings.Contains(s.Recall(ctx, "#A 部署"), "隐藏") {
		t.Fatal("late fetch")
	}
	check(s.LinkAction(ctx, a.ID, "sync"))
	put(a, "先检查构建")
	k.ID = ""
	_, e = s.SaveKnowledge(ctx, k)
	check(e)
	if group().Duplicates != 1 {
		t.Fatal(group())
	}
	check(s.LinkAction(ctx, b.ID, "remove"))
	check(s.LinkAction(ctx, a.ID, "remove"))
	put(a, "隐藏")
	if group().Count != 1 || group().Items[0].State != "active" || strings.Contains(s.Recall(ctx, "#A 部署"), "构建") {
		t.Fatal(group())
	}
}
