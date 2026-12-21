package node

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"slices"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

// Only return display metadata. In particular config/read may contain secrets.
type ModelOption struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Efforts       []string `json:"efforts,omitempty"`
	DefaultEffort string   `json:"default_effort,omitempty"`
}
type ModelCatalog struct {
	VerificationRequired bool          `json:"verification_required,omitempty"`
	Warning              string        `json:"warning,omitempty"`
	Models               []ModelOption `json:"models,omitempty"`
	Default              string        `json:"default,omitempty"`
	Effort               string        `json:"effort,omitempty"`
}

// ResumeEffort returns the same default the picker presents. Codex resumes
// the previous turn's effort when an override is simply omitted. Never carry
// a configured level across to an unrelated model or guess a missing value.
func (c ModelCatalog) ResumeEffort(model string) string {
	if model == "" {
		model = c.Default
	}
	for _, option := range c.Models {
		if option.ID != model {
			continue
		}
		if model == c.Default && slices.Contains(option.Efforts, c.Effort) {
			return c.Effort
		}
		if slices.Contains(option.Efforts, option.DefaultEffort) {
			return option.DefaultEffort
		}
		break
	}
	return ""
}

type modelCache struct {
	sync.Mutex
	until  time.Time
	result ModelCatalog
}

func (n *Node) Models(ctx context.Context, runtime string) ModelCatalog {
	if runtime == "t3" {
		return ModelCatalog{Default: n.cfg.T3.Model}
	}
	if runtime == "traecli" {
		result := ModelCatalog{Default: n.cfg.Trae.Model}
		if checker, ok := n.activeRuntime(runtime).(interface{ CheckLogin(context.Context) error }); ok {
			if err := checker.CheckLogin(ctx); err != nil {
				result.Warning = err.Error()
				result.VerificationRequired = true
			}
		}
		return result
	}
	if runtime == "agy" {
		return n.agyCatalog(ctx)
	}
	if runtime == "claude-code" {
		// CLI aliases, not an assertion about account entitlements.
		return ModelCatalog{Default: n.cfg.Claude.Model, Models: []ModelOption{
			{ID: "sonnet", Name: "Sonnet"}, {ID: "opus", Name: "Opus"}, {ID: "haiku", Name: "Haiku"},
		}}
	}
	if runtime != "codex" {
		return ModelCatalog{}
	}
	cache := &n.models
	cache.Lock()
	defer cache.Unlock()
	if time.Now().Before(cache.until) {
		return cache.result
	}
	bin := n.cfg.Codex.Path
	if cli, ok := n.activeRuntime("codex").(*agent.Codex); ok {
		bin = cli.Path
	}
	if bin == "" {
		bin = "codex"
	}
	// Multiple tabs share one short-lived native catalog request. Never block
	// Info, session attachment or a default-model turn on this probe.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
	defer cancel()
	result, err := codexModels(ctx, bin)
	if err != nil {
		cache.until = time.Now().Add(30 * time.Second)
		if len(cache.result.Models) > 0 {
			return cache.result
		}
		result = ModelCatalog{}
	} else {
		cache.until = time.Now().Add(5 * time.Minute)
	}
	if n.cfg.Codex.Model != "" && n.cfg.Codex.Model != result.Default {
		result.Default, result.Effort = n.cfg.Codex.Model, ""
	}
	cache.result = result
	return result
}

// Check the capabilities already advertised to the picker without waiting
// for the model probe under the hub's team lock. Custom IDs are CLI-validated.
func (n *Node) SupportsCodexEffort(model, effort string) bool {
	if !n.models.TryLock() {
		return true
	}
	defer n.models.Unlock()
	c := n.models.result
	if model == "" {
		model = c.Default
	}
	for _, m := range c.Models {
		if m.ID == model && len(m.Efforts) > 0 {
			return slices.Contains(m.Efforts, effort)
		}
	}
	return true
}

// Use a separate stdio client with no threads or turns. Do not join, change
// settings on, or depend on the presence of a running Codex desktop app.
func codexModels(ctx context.Context, bin string) (ModelCatalog, error) {
	var out ModelCatalog
	cmd := exec.CommandContext(ctx, bin, "app-server")
	in, err := cmd.StdinPipe()
	if err != nil {
		return out, err
	}
	defer in.Close()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return out, err
	}
	if err = cmd.Start(); err != nil {
		return out, err
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	enc := json.NewEncoder(in)
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(nil, 8<<20)
	id := 0
	call := func(method string, params any, result any) error {
		id++
		if err := enc.Encode(map[string]any{"id": id, "method": method, "params": params}); err != nil {
			return err
		}
		for scanner.Scan() {
			var msg struct {
				ID     int
				Result json.RawMessage
			}
			if json.Unmarshal(scanner.Bytes(), &msg) != nil || msg.ID != id {
				continue
			}
			if result == nil && msg.Result != nil {
				return nil
			}
			return json.Unmarshal(msg.Result, result)
		}
		return errors.New("Codex 未返回模型目录")
	}
	if err = call("initialize", map[string]any{"clientInfo": map[string]string{"name": "life_agent", "version": "1"}}, nil); err != nil {
		return out, err
	}
	if err = enc.Encode(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
		return out, err
	}
	out, err = listCodexModels(call)
	if err != nil {
		return out, err
	}
	var cfg struct {
		Config struct {
			Model  string
			Effort string `json:"model_reasoning_effort"`
		}
	}
	if call("config/read", map[string]any{}, &cfg) == nil {
		if cfg.Config.Model != "" {
			out.Default = cfg.Config.Model
		}
		out.Effort = cfg.Config.Effort
	}
	return out, nil
}

// Both stdio sessions and attached desktop sessions must use their own server's catalog.
func listCodexModels(call func(string, any, any) error) (ModelCatalog, error) {
	var out ModelCatalog
	params := map[string]any{"limit": 100}
	for range 10 {
		var page struct {
			Data []struct {
				Model, ID, DisplayName, DefaultReasoningEffort string
				IsDefault, Hidden                              bool
				SupportedReasoningEfforts                      []struct{ ReasoningEffort string }
			}
			NextCursor string
		}
		if err := call("model/list", params, &page); err != nil {
			return out, err
		}
		for _, item := range page.Data {
			if item.Hidden {
				continue
			}
			opt := ModelOption{ID: item.Model, Name: item.DisplayName, DefaultEffort: item.DefaultReasoningEffort}
			if opt.ID == "" {
				opt.ID = item.ID
			}
			if opt.ID == "" {
				continue
			}
			for _, e := range item.SupportedReasoningEfforts {
				if e.ReasoningEffort != "" {
					opt.Efforts = append(opt.Efforts, e.ReasoningEffort)
				}
			}
			if item.IsDefault {
				out.Default = opt.ID
			}
			out.Models = append(out.Models, opt)
		}
		if page.NextCursor == "" {
			break
		}
		params["cursor"] = page.NextCursor
	}
	return out, nil
}
