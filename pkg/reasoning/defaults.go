// Package reasoning defines per-runtime defaults. The empty string delegates
// to the runtime. A default never replaces a deliberate session selection.
package reasoning

import "slices"

type Defaults map[string]string

// Levels is the protocol allowlist. A particular model may advertise fewer
// levels. Runtimes with native-only controls don't get a workspace preference.
func Levels(runtime string) []string {
	switch runtime {
	case "codex":
		return []string{"none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"}
	case "claude-code":
		return []string{"low", "medium", "high", "xhigh", "max"}
	case "agy":
		return []string{"none", "low", "medium", "high", "xhigh", "max"}
	}
	return nil
}

func Valid(runtime, value string) bool {
	levels := Levels(runtime)
	return len(levels) > 0 && (value == "" || slices.Contains(levels, value))
}
