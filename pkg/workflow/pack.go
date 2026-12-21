package workflow

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

type Contract struct {
	Effect  string            `json:"effect"`
	Inputs  map[string]string `json:"inputs"`
	Outputs map[string]string `json:"outputs"`
}

type Pack struct {
	Example   bool                  `json:"example_only"`
	Contracts map[string]Contract   `json:"contracts"`
	Providers map[string][]string   `json:"providers"`
	Flows     map[string]Definition `json:"flows"`
	Bindings  []Binding             `json:"bindings"`
}

type Definition struct {
	Name   string            `json:"name"`
	Inputs map[string]string `json:"inputs"`
	Steps  []ActionStep      `json:"steps"`
	Result string            `json:"result"`
}

type ActionStep struct {
	ID      string         `json:"id"`
	Action  string         `json:"action"`
	Role    string         `json:"role,omitempty"`
	Confirm bool           `json:"confirm,omitempty"`
	Args    map[string]any `json:"args"`
}

type Target struct {
	Provider   string `json:"provider"`
	Connection string `json:"connection,omitempty"`
	Project    string `json:"project,omitempty"`
}

type Binding struct {
	Compose     bool              `json:"compose,omitempty"`
	Space       string            `json:"space_id"`
	Environment string            `json:"environment"`
	Revision    int               `json:"revision"`
	Flow        string            `json:"flow"`
	Roles       map[string]string `json:"roles"`
	Actions     map[string]Target `json:"actions"`
}

type BoundAction struct {
	ActionStep
	Target
	Actor          string   `json:"actor,omitempty"`
	Implementation string   `json:"implementation,omitempty"`
	Contract       Contract `json:"contract"`
}

type Invocation struct {
	Operation string `json:"operation"`
	Action    string `json:"action"`
	Target
	Actor string            `json:"actor,omitempty"`
	Args  map[string]string `json:"args"`
}

type Plan struct {
	Editable    bool              `json:"editable,omitempty"`
	Composition *Composition      `json:"composition,omitempty"`
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Space       string            `json:"space_id"`
	Environment string            `json:"environment"`
	Revision    int               `json:"revision"`
	Flow        string            `json:"flow"`
	Example     bool              `json:"example_only"`
	Inputs      map[string]string `json:"inputs"`
	Steps       []BoundAction     `json:"steps"`
	Result      string            `json:"result"`
}

type PackRun struct {
	Plan   Plan              `json:"plan"`
	Inputs map[string]string `json:"inputs"`
	Result string            `json:"result,omitempty"`
}

var fieldName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)
var versioned = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]{0,95}@[0-9]+(\.[0-9]+)*$`)

func (p Plan) Fingerprint() string {
	data, _ := json.Marshal(p)
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func validFields(fields map[string]string) bool {
	if len(fields) > 24 {
		return false
	}
	for name, typ := range fields {
		if !fieldName.MatchString(name) || typ != "string" {
			return false
		}
	}
	return true
}

func CheckValues(fields, values map[string]string) error {
	if len(fields) != len(values) {
		return errors.New("字段数量与契约不符")
	}
	for key := range fields {
		if strings.TrimSpace(values[key]) == "" || len(values[key]) > 8192 {
			return fmt.Errorf("字段 %s 不能为空或超过 8 KiB", key)
		}
	}
	return nil
}

func (pack Pack) Resolve(binding Binding, authorize func(BoundAction) error) (Plan, error) {
	flow, ok := pack.Flows[binding.Flow]
	var plan Plan
	if !ok || !versioned.MatchString(binding.Flow) || !fieldName.MatchString(binding.Space) || !fieldName.MatchString(binding.Environment) || binding.Revision < 1 {
		return plan, errors.New("请检查流程版本、空间、环境和绑定修订号")
	}
	if len(flow.Steps) < 1 || len(flow.Steps) > 20 || !validFields(flow.Inputs) || authorize == nil {
		return plan, errors.New("请提供合法的输入契约、1 到 20 步和授权校验")
	}
	plan = Plan{ID: binding.Space + "/" + binding.Environment + "/" + binding.Flow, Name: flow.Name, Space: binding.Space, Environment: binding.Environment, Revision: binding.Revision, Flow: binding.Flow, Example: pack.Example, Inputs: flow.Inputs, Result: flow.Result}
	plan.Editable = binding.Compose
	if plan.Name == "" {
		plan.Name = binding.Flow
	}
	fields := map[string]string{}
	for field := range flow.Inputs {
		fields["input."+field] = "string"
	}
	seen := map[string]bool{"input": true}
	for index, step := range flow.Steps {
		target := binding.Actions[step.Action]
		contract := pack.Contracts[step.Action]
		if seen[step.ID] || !fieldName.MatchString(step.ID) || !versioned.MatchString(step.Action) || !versioned.MatchString(target.Provider) || !slices.Contains(pack.Providers[target.Provider], step.Action) {
			return Plan{}, fmt.Errorf("第 %d 步标识重复、无效或提供者不支持 %s", index+1, step.Action)
		}
		seen[step.ID] = true
		if !validFields(contract.Inputs) || !validFields(contract.Outputs) || len(contract.Outputs) == 0 || len(step.Args) != len(contract.Inputs) {
			return Plan{}, fmt.Errorf("步骤 %s 参数与契约不符", step.ID)
		}
		bound := BoundAction{ActionStep: step, Target: target, Contract: contract}
		if step.Role != "" {
			bound.Actor = binding.Roles[step.Role]
		}
		if (contract.Effect != "read" && contract.Effect != "draft_only") || (contract.Effect == "draft_only" && step.Role == "") || (step.Role != "" && strings.TrimSpace(bound.Actor) == "") {
			return Plan{}, fmt.Errorf("步骤 %s 缺少角色绑定或不支持此操作类型", step.ID)
		}
		for field, typ := range contract.Inputs {
			value := step.Args[field]
			if literal, ok := value.(string); ok && strings.TrimSpace(literal) != "" && len(literal) <= 8192 {
				continue
			}
			ref, ok := value.(map[string]any)
			key, _ := ref["ref"].(string)
			if !ok || len(ref) != 1 || fields[key] != typ || field == "instruction" {
				return Plan{}, fmt.Errorf("步骤 %s 的 %s 必须是合法常量或可用的前序字段，指令只允许常量", step.ID, field)
			}
		}
		if err := authorize(bound); err != nil {
			return Plan{}, fmt.Errorf("步骤 %s：%w", step.ID, err)
		}
		for field, typ := range contract.Outputs {
			fields[step.ID+"."+field] = typ
		}
		plan.Steps = append(plan.Steps, bound)
	}
	if fields[flow.Result] == "" || strings.HasPrefix(flow.Result, "input.") {
		return Plan{}, errors.New("流程结果必须引用步骤输出")
	}
	return plan, nil
}

func (run PackRun) Value(ref string, completed []RunStep) string {
	source, key, _ := strings.Cut(ref, ".")
	if source == "input" {
		return run.Inputs[key]
	}
	for index, step := range completed {
		if run.Plan.Steps[index].ID == source {
			return step.Fields[key]
		}
	}
	return ""
}

func (run PackRun) Arguments(completed []RunStep) (map[string]string, error) {
	if len(completed) >= len(run.Plan.Steps) {
		return nil, errors.New("当前步骤不可用")
	}
	step := run.Plan.Steps[len(completed)]
	args := map[string]string{}
	for key, value := range step.Args {
		switch arg := value.(type) {
		case string:
			args[key] = arg
		case map[string]any:
			ref, _ := arg["ref"].(string)
			args[key] = run.Value(ref, completed)
		}
	}
	return args, CheckValues(step.Contract.Inputs, args)
}
