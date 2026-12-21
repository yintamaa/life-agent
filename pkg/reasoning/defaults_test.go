package reasoning

import "testing"

func TestAllowedDefaults(t *testing.T) {
	for _, tt := range []struct {
		runtime, level string
		want           bool
	}{
		{"codex", "persistent", true}, {"codex", "minimal", true}, {"codex", "", true},
		{"claude-code", "", true}, {"claude-code", "xhigh", true}, {"claude-code", "none", false},
		{"agy", "none", true}, {"agy", "max", true}, {"agy", "ultra", false},
		{"codex", "HIGH", false}, {"t3", "low", false}, {"traecli", "", false}, {"other", "max", false},
	} {
		if Valid(tt.runtime, tt.level) != tt.want {
			t.Errorf("unexpected result for %q %q", tt.runtime, tt.level)
		}
	}
}
