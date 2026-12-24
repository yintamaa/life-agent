package config

import (
	"bytes"
	"errors"
	"io"
	"path/filepath"

	"github.com/yintamaa/life-agent/internal/node"
	"gopkg.in/yaml.v3"
)

// Decode only bytes from the observed save. Do not read a newer file between
// validation and publication. Do not put YAML values (possibly credentials)
// in logs or status errors.
var errReload = errors.New("节点配置为空、格式有误或含未知字段，请检查 YAML 后重试")

func strictNode(raw []byte, embedded bool) error {
	in := yaml.NewDecoder(bytes.NewReader(raw))
	var doc yaml.Node
	if in.Decode(&doc) != nil || len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode || in.Decode(&yaml.Node{}) != io.EOF {
		return errReload
	}
	target := any(&NodeFile{})
	nodeFields := doc.Content[0]
	if embedded {
		fields := nodeFields.Content
		raw = nil
		for i := 0; i < len(fields); i += 2 {
			if fields[i].Value == "node" && fields[i+1].Kind == yaml.MappingNode {
				nodeFields = fields[i+1]
				var err error
				raw, err = yaml.Marshal(nodeFields)
				if err != nil {
					return errReload
				}
			}
		}
		target = &NodeConfig{}
	}
	// yaml.v3 treats a null scalar as "use the default". In particular,
	// saving "control:" halfway through an edit must not enable control.
	for i := 0; i < len(nodeFields.Content); i += 2 {
		key, value := nodeFields.Content[i], nodeFields.Content[i+1]
		if (key.Value == "max_concurrent" || key.Value == "outside") && value.ShortTag() == "!!null" {
			return errReload
		}
		if value.Kind != yaml.MappingNode {
			continue
		}
		for j := 0; j < len(value.Content); j += 2 {
			name, scalar := value.Content[j].Value, value.Content[j+1]
			if scalar.ShortTag() == "!!null" && (key.Value == "outside" || name == "path" || name == "model" || name == "timeout") {
				return errReload
			}
		}
	}
	d := yaml.NewDecoder(bytes.NewReader(raw))
	d.KnownFields(true)
	if d.Decode(target) != nil {
		return errReload
	}
	return nil
}

func (c *Config) ReloadNode(raw []byte) (node.Config, error) {
	if err := strictNode(raw, true); err != nil {
		return node.Config{}, err
	}
	next, err := decodeConfig(raw, "")
	if err != nil {
		return node.Config{}, errReload
	}
	if next.Listen != c.Listen || next.DataDir != c.DataDir || next.Node.Enabled != c.Node.Enabled {
		return node.Config{}, errors.New("工作台地址、数据目录或节点启用状态已变化，请在空闲时完整重启")
	}
	if next.Node.DataDir == "" {
		next.Node.DataDir = filepath.Join(next.DataDir, "node")
	}
	return next.Node.Config, nil
}

func (c *NodeFile) ReloadNode(raw []byte) (node.Config, error) {
	if err := strictNode(raw, false); err != nil {
		return node.Config{}, err
	}
	next, err := decodeNode(raw, "")
	if err != nil {
		return node.Config{}, errReload
	}
	if next.HubURL != c.HubURL || next.Token != c.Token {
		return node.Config{}, errors.New("连接目标或凭据已变化，请在空闲时重启独立节点")
	}
	return next.Config, nil
}
