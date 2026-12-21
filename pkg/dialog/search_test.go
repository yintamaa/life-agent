package dialog

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestDialogueSearch(t *testing.T) {
	for _, request := range []Search{{}, {Query: "  "}, {Query: strings.Repeat("字", 129)}, {Query: "ok", Before: &Cursor{}}} {
		if _, err := request.Compile(); err == nil {
			t.Fatal("invalid query accepted")
		}
	}
	matcher, err := (Search{Query: " 配对.C++_% "}).Compile()
	if err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"text", "user", "result", "error", "tool", "thinking", "log", "tool_result", "state", "approval"} {
		hit := Match{Type: kind}
		body := strings.Repeat("🐳", 60) + "配对.c++_%" + strings.Repeat("继续", 60)
		want := kind == "user" || kind == "text" || kind == "result" || kind == "error"
		if matcher.Find(body, &hit) != want {
			t.Fatal(kind)
		}
		if want && (hit.Text != "配对.c++_%" || !utf8.ValidString(hit.Prefix+hit.Suffix) ||
			utf8.RuneCountInString(hit.Prefix) != 33 || utf8.RuneCountInString(hit.Suffix) != 55) {
			t.Fatal(hit)
		}
	}
}
