package delivery

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestParseItem(t *testing.T) {
	for _, s := range []string{"demo/42", "https://meego.example.invalid/demo/story/detail/42?x=1", "https://example.invalid/demo/issue/detail/42/"} {
		p, n, e := ParseItem(s)
		if p != "demo" || n != "42" || e != nil {
			t.Errorf("bad input %q", s)
		}
	}
	for _, s := range []string{"https://user@example.invalid/demo/story/detail/42", "--test/42", "demo/0", "demo/1;test", "demo/../42", "42", "http://example.invalid/demo/42"} {
		if _, _, e := ParseItem(s); e == nil {
			t.Errorf("accepted %s", s)
		}
	}
	for _, s := range []string{`{"id":43,"name":"other"}`, `{"result":{"isError":true,"content":[]}}`, `{"id":42}`, `{"id":42,"title":""}`} {
		if _, e := requirement(json.RawMessage(s), "42"); e == nil {
			t.Errorf("accepted %s", s)
		}
	}
}

func TestForgeReadiness(t *testing.T) {
	const good = `{"mergeability":{"mergeable":true,"checks":[{"name":"checkNoConflict","passed":true},{"name":"checkAutomaticCheckPassed","passed":true},{"name":"checkReviewPassed","passed":true}]},"check_runs":{"items":[{"Conclusion":"succeeded"}]}}`
	for _, tc := range []struct{ from, to string }{
		{"", ""},
		{`"checks":[`, `"checks":[{"name":"checkAutomaticCheckPassed","passed":false},`},
		{`"mergeable":true`, `"mergeable":false`},
		{"checkReviewPassed", "unknown"},
		{"succeeded", "neutral"},
		{"succeeded", "failed"},
		{"succeeded", ""},
		{`"items":`, `"truncated":true,"items":`},
		{`"items":`, `"total_count":20,"items":`},
		{`"check_runs":`, `"review":{"disapproved_by":["reviewer"]},"check_runs":`},
	} {
		var s status
		if err := json.Unmarshal([]byte(strings.Replace(good, tc.from, tc.to, 1)), &s); err != nil {
			t.Fatal(err)
		}
		ready, _, e := s.ready()
		if ready != (tc.from == "") || ready && e != nil {
			t.Errorf("case %s, ready %v err %v", tc.to, ready, e)
		}
	}
}
