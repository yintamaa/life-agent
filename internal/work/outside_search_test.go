package work

import (
	"context"
	"testing"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/dialog"
)

type dialogueLink struct {
	*remoteLink
	read func(node.OutsideSearch) dialog.Page
}

func (link *dialogueLink) SearchOutside(_ context.Context, request node.OutsideSearch) (dialog.Page, error) {
	return link.read(request), nil
}

func TestOutsideSearchOnlyCurrentWindows(t *testing.T) {
	manager := New(nil)
	link := &dialogueLink{remoteLink: &remoteLink{name: "desk"}}
	manager.replace(link)
	session := node.OutsideSession{ID: "codex:11111111", SessionID: "11111111", Runtime: "codex", Title: "真实标题"}
	manager.SetOutside("desk", link, []node.OutsideSession{session})
	request := dialog.Search{Query: "查找"}
	response := dialog.Page{Hits: []dialog.Match{{Cursor: dialog.Cursor{ID: session.ID, Seq: 256}, Type: "text", Text: "查找", Title: "旧标题"}}}
	link.read = func(search node.OutsideSearch) dialog.Page {
		if len(search.IDs) != 1 || search.IDs[0] != session.ID || search.Query != request.Query {
			t.Fatal(search)
		}
		return response
	}
	page, err := manager.SearchOutside(t.Context(), "desk", request)
	if err != nil || len(page.Hits) != 1 || page.Hits[0].Title != session.Title || page.Hits[0].Node != "desk" {
		t.Fatal(page, err)
	}
	checkRejected := func() {
		t.Helper()
		if page, err := manager.SearchOutside(t.Context(), "desk", request); err != ErrOutsideGone || len(page.Hits) != 0 {
			t.Fatal(page, err)
		}
	}
	response.Next = &dialog.Cursor{ID: "codex:22222222", Seq: 256}
	checkRejected()
	response.Next = nil
	response.Hits[0].ID = "codex:22222222"
	checkRejected()
	response.Hits[0].ID = session.ID
	link.read = func(node.OutsideSearch) dialog.Page {
		manager.replace(&remoteLink{name: "desk"})
		return response
	}
	checkRejected()
}
