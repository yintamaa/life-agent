package workflow

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestPackReferencesAndGrants(t *testing.T) {
	var pack Pack
	if err := json.Unmarshal([]byte(`{
	"contracts":{"item.read@1":{"effect":"read","inputs":{"key":"string"},"outputs":{"value":"string"}}},
	"providers":{"reader@1":["item.read@1"]},
	"flows":{"audit@1":{"inputs":{"key":"string"},"result":"second.value","steps":[
	{"id":"first","action":"item.read@1","args":{"key":{"ref":"input.key"}}},
	{"id":"second","action":"item.read@1","args":{"key":{"ref":"first.value"}}}]}},
	"bindings":[{"space_id":"support","environment":"stage","revision":1,"flow":"audit@1","actions":{"item.read@1":{"provider":"reader@1","connection":"test","project":"demo"}}}]}`), &pack); err != nil {
		t.Fatal(err)
	}
	binding := pack.Bindings[0]
	grant := func(step BoundAction) error {
		if step.Project != "demo" {
			return errors.New("wrong project")
		}
		return nil
	}
	plan, err := pack.Resolve(binding, grant)
	if err != nil {
		t.Fatal(err)
	}
	run := PackRun{Plan: plan, Inputs: map[string]string{"key": "42"}}
	args, err := run.Arguments(nil)
	if err != nil || args["key"] != "42" {
		t.Fatal(args, err)
	}
	args, err = run.Arguments([]RunStep{{Fields: map[string]string{"value": "123"}}})
	if err != nil || args["key"] != "123" {
		t.Fatal(args, err)
	}
	if _, err = run.Arguments([]RunStep{{}}); err == nil {
		t.Fatal("missing output")
	}
	for name, change := range map[string]func(*Pack, *Binding){
		"cross scope": func(_ *Pack, binding *Binding) {
			binding.Actions["item.read@1"] = Target{Provider: "reader@1", Project: "other"}
		},
		"version":          func(_ *Pack, binding *Binding) { binding.Flow = "audit@2" },
		"missing provider": func(pack *Pack, _ *Binding) { delete(pack.Providers, "reader@1") },
		"future": func(pack *Pack, _ *Binding) {
			pack.Flows["audit@1"].Steps[0].Args["key"] = map[string]any{"ref": "second.value"}
		},
		"duplicate":    func(pack *Pack, _ *Binding) { pack.Flows["audit@1"].Steps[1].ID = "first" },
		"missing role": func(pack *Pack, _ *Binding) { pack.Flows["audit@1"].Steps[1].Role = "operator" },
		"unknown field": func(pack *Pack, _ *Binding) {
			pack.Flows["audit@1"].Steps[1].Args["key"] = map[string]any{"ref": "first.id"}
		},
		"write": func(pack *Pack, _ *Binding) {
			contract := pack.Contracts["item.read@1"]
			contract.Effect = "send"
			pack.Contracts["item.read@1"] = contract
		},
	} {
		t.Run(name, func(t *testing.T) {
			data, _ := json.Marshal(pack)
			var changed Pack
			if err := json.Unmarshal(data, &changed); err != nil {
				t.Fatal(err)
			}
			change(&changed, &changed.Bindings[0])
			if _, err := changed.Resolve(changed.Bindings[0], grant); err == nil {
				t.Fatal("invalid plan accepted")
			}
		})
	}
}
