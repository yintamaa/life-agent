package desktop

import (
	"context"
	"testing"
)

func TestLocalActions(t *testing.T) {
	for _, page := range []string{"file:///app", "http://user@127.0.0.1", "http://example.com", "relative"} {
		if OpenWorkbench(t.Context(), page) == nil {
			t.Fatal(page)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if OpenWorkbench(ctx, "http://127.0.0.1:7788/#/today") == nil {
		t.Fatal("cancelled open succeeded")
	}
	if path, err := PickFolder(ctx); path != "" || err == nil {
		t.Fatal("cancelled operation must not select a folder")
	}
}
