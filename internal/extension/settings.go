package extension

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"

	connector "github.com/yintamaa/life-agent/pkg/channel"
)

// Only explicitly published, finite choices are editable from the browser.
// Neither free-form credentials nor arbitrary runtime settings belong here.
type Setting struct {
	Name    string   `json:"name"`
	Title   string   `json:"title"`
	Options []string `json:"options"`
	Value   string   `json:"value"`
	boolean bool
}
type property struct {
	Type  string   `json:"type"`
	Title string   `json:"title"`
	Enum  []string `json:"enum"`
	OneOf []struct {
		Const string `json:"const"`
	} `json:"oneOf"`
}

func (p *Package) publish(key string, prop property) error {
	item := Setting{Name: key, Title: prop.Title, Options: slices.Clone(prop.Enum)}
	if item.Title == "" {
		item.Title = key
	}
	if prop.Type == "boolean" {
		item.boolean = true
		item.Options = []string{"true", "false"}
	} else if prop.Type == "string" {
		if len(item.Options) == 0 {
			for _, option := range prop.OneOf {
				item.Options = append(item.Options, option.Const)
			}
		}
	} else {
		return errors.New("页面仅支持布尔和字符串枚举")
	}
	raw, err := json.Marshal(p.settings[key])
	if err != nil {
		return err
	}
	if item.boolean {
		item.Value = string(raw)
	} else if err = json.Unmarshal(raw, &item.Value); err != nil {
		return err
	}
	if !slices.Contains(item.Options, item.Value) || item.Value == "" {
		return errors.New("可编辑配置缺少有效默认值")
	}
	p.fields = append(p.fields, item)
	return nil
}
func (a *Archive) Settings(ctx context.Context, sink connector.Sink) ([]Setting, error) {
	fields := slices.Clone(a.pkg.fields)
	if len(fields) == 0 {
		return nil, nil
	}
	raw, err := sink.Cursor(ctx, a.ID(), "control.settings")
	if err != nil {
		return nil, err
	}
	var saved map[string]string
	if raw != "" && json.Unmarshal([]byte(raw), &saved) != nil {
		return nil, errors.New("扩展设置无法读取")
	}
	for i, field := range fields {
		if v, ok := saved[field.Name]; ok && slices.Contains(field.Options, v) {
			fields[i].Value = v
		}
	}
	return fields, nil
}
func (a *Archive) SaveSettings(ctx context.Context, sink connector.Sink, values map[string]string) error {
	if len(values) == 0 || len(a.pkg.fields) != len(values) {
		return errors.New("请选择可编辑的配置")
	}
	for _, field := range a.pkg.fields {
		v, ok := values[field.Name]
		if !ok || !slices.Contains(field.Options, v) {
			return errors.New("配置不在允许范围内")
		}
	}
	raw, err := json.Marshal(values)
	if err != nil {
		return err
	}
	return sink.SetCursor(ctx, a.ID(), "control.settings", string(raw))
}
func (a *Archive) configured(ctx context.Context, sink connector.Sink) (*Package, error) {
	fields, err := a.Settings(ctx, sink)
	if err != nil {
		return nil, err
	}
	p := *a.pkg
	p.settings = maps.Clone(p.settings)
	for _, field := range fields {
		if field.boolean {
			p.settings[field.Name] = field.Value == "true"
		} else {
			p.settings[field.Name] = field.Value
		}
	}
	return &p, nil
}
