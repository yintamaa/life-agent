package workflow

import (
	"errors"
	"fmt"
	"maps"
	"strings"
)

type Composition struct {
	Base   string         `json:"base"`
	Name   string         `json:"name"`
	Steps  []ComposedStep `json:"steps"`
	Result string         `json:"result"`
}

type ComposedStep struct {
	ID      string            `json:"id"`
	Source  string            `json:"source"`
	Refs    map[string]string `json:"refs"`
	Confirm bool              `json:"confirm"`
}

func (plan Plan) Compose(copySpec Composition) (Plan, error) {
	if (!plan.Example && !plan.Editable) || plan.Composition != nil || copySpec.Base != plan.Fingerprint() {
		return Plan{}, errors.New("原流程不可编排或已更新，请重新创建副本")
	}
	name := strings.TrimSpace(copySpec.Name)
	if name == "" || len([]rune(name)) > 80 || len(copySpec.Steps) < 1 || len(copySpec.Steps) > 20 {
		return Plan{}, errors.New("请输入 1 到 80 字的名称，并保留 1 到 20 步")
	}
	sources := map[string]BoundAction{}
	required := map[string]bool{}
	for _, step := range plan.Steps {
		sources[step.ID] = step
		if step.Confirm {
			required[step.ID] = true
		}
	}
	available := map[string]map[string]string{"input": plan.Inputs}
	plan.Name, plan.Result, plan.Composition = name, copySpec.Result, &copySpec
	plan.Steps, plan.Inputs = nil, map[string]string{}
	for index, edit := range copySpec.Steps {
		step, ok := sources[edit.Source]
		if _, exists := available[edit.ID]; !ok || exists || !fieldName.MatchString(edit.ID) {
			return Plan{}, fmt.Errorf("第 %d 步来源不可用或标识重复", index+1)
		}
		if step.Confirm && !edit.Confirm {
			return Plan{}, fmt.Errorf("第 %d 步需要保留执行前确认", index+1)
		}
		delete(required, edit.Source)
		step.ID, step.Confirm = edit.ID, edit.Confirm
		step.Args = maps.Clone(step.Args)
		count := 0
		for key, value := range step.Args {
			if _, fixed := value.(string); fixed {
				continue
			}
			count++
			ref := edit.Refs[key]
			source, field, _ := strings.Cut(ref, ".")
			if available[source][field] != step.Contract.Inputs[key] {
				return Plan{}, fmt.Errorf("第 %d 步的 %s 需要选择有效的前序字段", index+1, key)
			}
			if source == "input" {
				plan.Inputs[field] = available[source][field]
			}
			step.Args[key] = map[string]any{"ref": ref}
		}
		if count != len(edit.Refs) {
			return Plan{}, fmt.Errorf("第 %d 步包含不可修改的参数", index+1)
		}
		available[step.ID] = step.Contract.Outputs
		plan.Steps = append(plan.Steps, step)
	}
	if len(required) != 0 {
		return Plan{}, errors.New("请保留原流程中需要确认的步骤")
	}
	source, field, _ := strings.Cut(plan.Result, ".")
	if source == "input" || available[source][field] == "" {
		return Plan{}, errors.New("请从步骤输出中选择流程结果")
	}
	return plan, nil
}
