package extension

import (
	"testing"

	model "github.com/yintamaa/life-agent/pkg/channel"
)

func TestFilterEmotions(t *testing.T) {
	page := map[string]model.Message{
		"a": {ID: "first", Text: "[表情]好[表情]"},
		"b": {ID: "second", Text: "[表情]"},
		"c": {ID: "third", Text: "[表情]"},
		"d": {ID: "fourth", Text: "no reactions left"},
	}
	got := filterEmotions(page, map[string]MessageEmotions{
		"a":       {Mine: []string{"removed", "invalid]", "THUMBSUP"}, Inline: []string{"Lark_Emoji_Glance_0", "OK"}, Reactions: map[string]int{"THUMBSUP": 2, "invalid]": 2, "removed": 0}},
		"b":       {Inline: []string{"OK", "SMILE"}},
		"c":       {Inline: []string{"unsafe]"}},
		"foreign": {Reactions: map[string]int{"OK": 9}},
	})
	a := got["first"]
	if len(a.Mine) != 1 || a.Mine[0] != "THUMBSUP" || len(got) != 4 || len(a.Inline) != 2 || a.Inline[1] != "OK" || len(a.Reactions) != 1 || a.Reactions["THUMBSUP"] != 2 {
		t.Fatal(got)
	}
	for _, id := range []string{"second", "third", "fourth"} {
		if v, ok := got[id]; !ok || len(v.Inline) != 0 || len(v.Reactions) != 0 {
			t.Fatal(id, got)
		}
	}
}
