package store

import (
	"context"
	"errors"
	"testing"
	"time"

	kb "github.com/yintamaa/life-agent/internal/knowledge"
)

func TestLibraryScopes(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	add := func(kind, link string) string {
		id, e := s.AddLink(ctx, LibrarySource{Kind: kind, Link: link, Project: "P"})
		check(e)
		return id
	}
	next := func() LibrarySource { d, e := s.NextLink(ctx, time.Now()); check(e); return d }
	list := func() []LibrarySource { v, e := s.Links(ctx); check(e); return v }
	const url = "https://team.feishu.cn/wiki/root"
	id := add("lark_dir", url)
	g := next()
	if g.ID != id {
		t.Fatal(g)
	}
	a := kb.Member{Kind: "doc", Link: url}
	b := kb.Member{Kind: "doc", Link: url + "2"}
	both := kb.Inventory{Members: []kb.Member{a, b}}
	check(s.PublishInventory(ctx, g, both, nil))
	for i := 0; i < 2; i++ {
		d := next()
		if d.ID == "" || d.Kind != "doc" {
			t.Fatal("missing member", d)
		}
		check(s.PublishLink(ctx, d, kb.Snapshot{Documents: []kb.Document{{Title: "部署", Text: "部署 " + d.Link}}}, nil))
	}
	if next().ID != "" || len(list()) != 1 || list()[0].Parts != 2 {
		t.Fatal(list())
	}
	standalone := add("lark", url)
	if len(list()) != 2 {
		t.Fatal(list())
	}
	check(s.LinkAction(ctx, id, "sync"))
	check(s.PublishInventory(ctx, next(), kb.Inventory{}, errors.New("offline")))
	if list()[1].Problem != "offline" || list()[1].Parts != 2 {
		t.Fatal(list())
	}
	check(s.LinkAction(ctx, id, "sync"))
	check(s.PublishInventory(ctx, next(), kb.Inventory{Members: []kb.Member{b}}, nil))
	if list()[1].Parts != 1 || list()[0].Parts != 1 {
		t.Fatal(list())
	}
	child := next()
	check(s.LinkAction(ctx, id, "pause"))
	check(s.PublishLink(ctx, child, kb.Snapshot{Documents: []kb.Document{{Text: "late"}}}, nil))
	if next().ID != "" {
		t.Fatal("paused")
	}
	_, err := s.db.Exec(subscriptionSchema)
	check(err)
	if len(list()) != 2 {
		t.Fatal("reopen created extra subscriptions")
	}
	check(s.LinkAction(ctx, id, "remove"))
	check(s.PublishInventory(ctx, g, both, nil))
	if len(list()) != 1 || list()[0].ID != standalone || list()[0].Parts != 1 {
		t.Fatal(list())
	}
	check(s.LinkAction(ctx, standalone, "remove"))
	if len(list()) != 0 || s.Recall(ctx, "#P 部署") != "" {
		t.Fatal("orphaned source")
	}
}

func TestLibraryMigrateSubscriptions(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	_, err := s.db.Exec(`INSERT INTO library_sources(id,link,kind,project,disabled) VALUES('legacy','https://example.org','doc','',1);` + subscriptionSchema + subscriptionSchema)
	if err != nil {
		t.Fatal(err)
	}
	links, err := s.Links(ctx)
	if err != nil || len(links) != 1 || !links[0].Disabled || links[0].ID != "legacy" {
		t.Fatal(links, err)
	}
}

func TestLibraryArchivedSubscription(t *testing.T) {
	s := newStore(t)
	ctx := t.Context()
	_, err := s.db.ExecContext(ctx, `INSERT INTO library_subscriptions(id,link,kind,project,problem) VALUES('old','team/*','codebase','','obsolete error')`)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.LinkAction(ctx, "old", "sync"); err == nil {
		t.Fatal("accepted archived refresh")
	}
	if d, e := s.NextLink(ctx, time.Now()); e != nil || d.ID != "" {
		t.Fatal(d, e)
	}
	if links, e := s.Links(ctx); e != nil || len(links) != 1 || links[0].Kind != "archived" || !links[0].Disabled || links[0].Problem != "" {
		t.Fatal(links, e)
	}
	if err = s.LinkAction(ctx, "old", "remove"); err != nil {
		t.Fatal(err)
	}
}
