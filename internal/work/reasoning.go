package work

import (
	"context"
	"slices"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/store"
)

// Snapshot preferences when accepting user input. CLI probes and remote calls
// must stay outside teamMu. A snapshot is valid only for the same target.
type effortPreference struct {
	target Preset
	level  string
	models node.ModelCatalog
}

func (m *Manager) preference(ctx context.Context, p Preset) effortPreference {
	level := m.reasoningDefaults()[p.Runtime]
	if level == "" || nativeCLI(p.Runtime) {
		return effortPreference{}
	}
	pref := effortPreference{target: p, level: level}
	if p.Runtime == "codex" {
		cat, err := m.modelCatalog(ctx, p)
		if err != nil || !cat.CanEffort {
			return effortPreference{}
		}
		pref.models = cat.ModelCatalog
	} else if link, err := m.link(p.Node); err != nil || !link.Info(ctx).Effort {
		return effortPreference{}
	}
	return pref
}

func (e effortPreference) forChoice(p Preset, choice store.ModelChoice) string {
	if choice.Effort != "" || e.level == "" || p.Node != e.target.Node || p.Workspace != e.target.Workspace || p.Runtime != e.target.Runtime {
		return ""
	}
	if p.Runtime != "codex" {
		return e.level
	}
	// Never send a workspace level to an unlisted or incompatible model.
	model := orName(choice.Model, orName(p.Model, e.models.Default))
	for _, opt := range e.models.Models {
		if opt.ID == model && slices.Contains(opt.Efforts, e.level) {
			return e.level
		}
	}
	return ""
}

func (m *Manager) assistantPreference(ctx context.Context, runtime string, choice *store.ModelChoice) effortPreference {
	if choice != nil && choice.Effort != "" || len(m.reasoningDefaults()) == 0 {
		return effortPreference{}
	}
	p, err := m.assistantPreset(ctx)
	if err != nil {
		return effortPreference{}
	}
	return m.preference(ctx, m.withRuntime(p, runtime))
}

func (m *Manager) taskPreference(ctx context.Context, t store.Task, override *string) string {
	p := Preset{Node: t.Node, Runtime: t.Runtime, Workspace: t.Workspace, Model: t.Model}
	choice := store.ModelChoice{Effort: t.Effort}
	if t.Team != nil && t.Team.Role == store.TeamNote {
		choice = t.Team.Selection
	}
	if override != nil {
		choice.Effort = *override
	}
	if choice.Effort != "" || isMain(t) {
		return ""
	}
	return m.preference(ctx, p).forChoice(p, choice)
}
