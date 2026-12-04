package node

import "testing"

func TestDecideReadOnly(t *testing.T) {
	cases := []struct {
		tool  string
		input map[string]any
		want  string
	}{
		{"Read", map[string]any{"file_path": "/x"}, Allow},
		{"Grep", nil, Allow},
		{"Edit", map[string]any{"file_path": "/repo/a.go"}, Deny},
		{"Write", map[string]any{"file_path": "/repo/a.go"}, Deny},
		{"Bash", map[string]any{"command": "git status && git log -3"}, Deny},
		{"Bash", map[string]any{"command": "rg --pre ./x foo"}, Deny},
		{"Bash", map[string]any{"command": "echo hi"}, Deny},
		{"Bash", map[string]any{"command": "find . -delete"}, Deny},
		{"Bash", map[string]any{"command": "git branch -D main"}, Deny},
		{"Bash", map[string]any{"command": "cat a > b"}, Deny},
		{"Task", nil, Deny},
	}
	for _, c := range cases {
		got, reason := DecideReadOnly(c.tool, c.input)
		if got != c.want {
			t.Errorf("%s %v: %s (%s), want %s", c.tool, c.input, got, reason, c.want)
		}
		if got == Deny && reason != ReadOnlyHint {
			t.Errorf("deny reason %q", reason)
		}
	}
}
