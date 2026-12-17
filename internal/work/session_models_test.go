package work

import (
	"context"
	"testing"

	"github.com/yintamaa/life-agent/pkg/agent"
)

func TestSessionModelsIndependentOfAssistant(t *testing.T) {
	m, _, _ := assistantRig(t, func(agent.Spec) string { return "" })
	m.Assistant.Agent = "missing"
	ctx := context.Background()
	out, err := m.SessionModels(ctx, "mac", "repo", "claude-code")
	if err != nil || out.Runtime != "claude-code" || len(out.Models) == 0 {
		t.Fatalf("catalog: %+v, %v", out, err)
	}
	for _, p := range [][3]string{{"offline", "repo", "claude-code"}, {"mac", "unknown", "claude-code"}, {"mac", "repo", "unknown"}} {
		if _, err := m.SessionModels(ctx, p[0], p[1], p[2]); err == nil {
			t.Errorf("unexpected catalog for %v", p)
		}
	}
}
