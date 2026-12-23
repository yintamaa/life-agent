package work

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/yintamaa/life-agent/pkg/meegle"
	"github.com/yintamaa/life-agent/pkg/workflow"
)

//go:embed workflow-plugins.example.json
var packExample []byte

const nativeDraft = "native.agent@1"

type PackGrant struct {
	Binding    string `yaml:"binding"`
	Action     string `yaml:"action"`
	Provider   string `yaml:"provider"`
	Connection string `yaml:"connection"`
	Project    string `yaml:"project"`
	Actor      string `yaml:"actor"`
	Executable string `yaml:"executable"`
	SHA256     string `yaml:"sha256"`
}

type packRegistry struct {
	plans   map[string]workflow.Plan
	blocked map[string]PackOption
	grants  []PackGrant
	active  map[string]func()
}

func digest(value any) string {
	data, _ := json.Marshal(value)
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func checkBinary(grant PackGrant) error {
	if !filepath.IsAbs(grant.Executable) || len(grant.SHA256) != 64 {
		return errors.New("需要配置可信插件的绝对路径和 SHA256")
	}
	file, err := os.Open(grant.Executable)
	if err != nil {
		return errors.New("无法打开已授权的插件")
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil || fmt.Sprintf("%x", hash.Sum(nil)) != grant.SHA256 {
		return errors.New("插件文件已变更，请核对版本后重新授权")
	}
	return nil
}

func (m *Manager) packGrant(planID string, step workflow.BoundAction, grants []PackGrant) (PackGrant, string, error) {
	for _, grant := range grants {
		if grant.Binding != planID || grant.Action != step.Action || grant.Provider != step.Provider || grant.Project != step.Project || grant.Connection != step.Connection || grant.Actor != step.Actor {
			continue
		}
		if step.Provider == nativeDraft {
			if !maps.Equal(step.Contract.Inputs, map[string]string{"instruction": "string", "subject": "string", "context": "string"}) || !maps.Equal(step.Contract.Outputs, map[string]string{"text": "string"}) {
				return grant, "", errors.New("草稿契约需要 instruction、subject、context 输入和 text 输出")
			}
			preset, ok := m.preset(step.Actor)
			if !ok || step.Action != "agent.draft@1" || step.Contract.Effect != "draft_only" || grant.Executable != "" || !supportsReadOnly(preset.Runtime) {
				return grant, "", errors.New("需要支持只读模式的 Agent 预设")
			}
			return grant, digest(preset), nil
		}
		if step.Contract.Effect != "read" || step.Project == "" || step.Connection == "" {
			return grant, "", errors.New("外部插件仅支持已授权项目的读取")
		}
		if step.Provider == meegle.Provider && (step.Action != "issue.read@1" || step.Connection != "local-reader" || step.Actor != "" || !meegle.ValidProject(step.Project)) {
			return grant, "", errors.New("飞书项目只允许本机只读查询需求标题，请核对项目键和授权")
		}
		if step.Action == "issue.read@1" && (!maps.Equal(step.Contract.Inputs, map[string]string{"id": "string"}) || !maps.Equal(step.Contract.Outputs, map[string]string{"id": "string", "title": "string", "revision": "string"})) {
			return grant, "", errors.New("需求读取契约需要 id 输入和 id、title、revision 输出")
		}
		return grant, grant.SHA256, checkBinary(grant)
	}
	return PackGrant{}, "", errors.New("未授权该空间的提供者、连接、项目或角色")
}

func (m *Manager) ConfigurePacks(base string, files []string, grants []PackGrant) error {
	registry := packRegistry{plans: map[string]workflow.Plan{}, blocked: map[string]PackOption{}, grants: grants, active: map[string]func(){}}
	for index, name := range append([]string{""}, files...) {
		data := packExample
		if index > 0 {
			if !filepath.IsAbs(name) {
				name = filepath.Join(base, name)
			}
			file, err := os.Open(name)
			if err != nil {
				return err
			}
			data, err = io.ReadAll(io.LimitReader(file, 1<<20+1))
			file.Close()
			if err != nil || len(data) > 1<<20 {
				return fmt.Errorf("无法读取流程包 %s 或超过 1 MiB", name)
			}
		}
		var pack workflow.Pack
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&pack); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if decoder.Decode(new(any)) != io.EOF || len(pack.Bindings) == 0 || pack.Example != (index == 0) {
			return fmt.Errorf("%s 需要有效的正式流程绑定，内置示例无需配置", name)
		}
		for _, binding := range pack.Bindings {
			id := binding.Space + "/" + binding.Environment + "/" + binding.Flow
			if pack.Example {
				id = "demo/" + id
			}
			if _, ok := registry.plans[id]; ok || registry.blocked[id].ID != "" {
				return fmt.Errorf("流程绑定重复 %s", id)
			}
			var versions []string
			plan, err := pack.Resolve(binding, func(step workflow.BoundAction) error {
				if pack.Example {
					return nil
				}
				if strings.HasPrefix(step.Provider, "mock.") {
					return errors.New("正式流程不能引用模拟插件")
				}
				_, version, err := m.packGrant(id, step, grants)
				versions = append(versions, version)
				return err
			})
			if err != nil {
				if pack.Example {
					return fmt.Errorf("%s: %w", id, err)
				}
				registry.blocked[id] = PackOption{ID: id, Name: pack.Flows[binding.Flow].Name, Error: err.Error(), Inputs: []string{}}
				continue
			}
			for idx, version := range versions {
				plan.Steps[idx].Implementation = version
			}
			plan.ID = id
			registry.plans[id] = plan
		}
	}
	m.packs = registry
	return nil
}

type PackOption struct {
	Blueprint *workflow.Plan `json:"blueprint,omitempty"`
	Base      string         `json:"base,omitempty"`
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	Inputs    []string       `json:"inputs"`
	Providers []string       `json:"providers,omitempty"`
	Example   bool           `json:"example_only"`
	Error     string         `json:"error,omitempty"`
}

func (m *Manager) PackOptions() []PackOption {
	options := []PackOption{}
	for _, plan := range m.packs.plans {
		fields := []string{}
		for name := range plan.Inputs {
			fields = append(fields, name)
		}
		slices.Sort(fields)
		option := PackOption{ID: plan.ID, Name: plan.Name, Inputs: fields, Example: plan.Example}
		if plan.Example || plan.Editable {
			option.Blueprint, option.Base = &plan, plan.Fingerprint()
		}
		for _, step := range plan.Steps {
			if step.Contract.Effect == "read" && !slices.Contains(option.Providers, step.Provider) {
				option.Providers = append(option.Providers, step.Provider)
			}
		}
		options = append(options, option)
	}
	for _, option := range m.packs.blocked {
		options = append(options, option)
	}
	slices.SortFunc(options, func(left, right PackOption) int {
		if left.Example != right.Example {
			if left.Example {
				return 1
			}
			return -1
		}
		return strings.Compare(left.ID, right.ID)
	})
	return options
}

type PackRequest struct {
	Composition *workflow.Composition `json:"composition,omitempty"`
	ID          string                `json:"id"`
	Inputs      map[string]string     `json:"inputs"`
	Fingerprint string                `json:"fingerprint,omitempty"`
}

type PackPreview struct {
	Plan        workflow.Plan `json:"plan"`
	Fingerprint string        `json:"fingerprint"`
}

func (m *Manager) PreviewPack(request PackRequest) (PackPreview, error) {
	if blocked, ok := m.packs.blocked[request.ID]; ok {
		return PackPreview{}, errors.New(blocked.Error)
	}
	plan, ok := m.packs.plans[request.ID]
	if !ok {
		return PackPreview{}, errors.New("此流程绑定不可用，请刷新")
	}
	if request.Composition != nil {
		var err error
		plan, err = plan.Compose(*request.Composition)
		if err != nil {
			return PackPreview{}, err
		}
	}
	if err := workflow.CheckValues(plan.Inputs, request.Inputs); err != nil {
		return PackPreview{}, err
	}
	return PackPreview{plan, digest(workflow.PackRun{Plan: plan, Inputs: request.Inputs})}, nil
}
