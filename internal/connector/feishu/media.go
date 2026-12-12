package feishu

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
)

func (c *Connector) Reply(ctx context.Context, _ string, id, text string) error {
	if !c.cfg.Send {
		return connector.ErrSendUnsupported
	}
	return c.cli(ctx, nil, "im", "+messages-reply", "--as", "user", "--message-id", id, "--text", text)
}

func imageKeys(it message) []string {
	if it.MsgType != "image" && it.MsgType != "post" {
		return nil
	}
	var body struct {
		Key     string `json:"image_key"`
		Content [][]struct {
			Tag string `json:"tag"`
			Key string `json:"image_key"`
		} `json:"content"`
	}
	if json.Unmarshal([]byte(it.Body.Content), &body) != nil {
		return nil
	}
	var keys []string
	if body.Key != "" {
		keys = append(keys, body.Key)
	}
	for _, row := range body.Content {
		for _, v := range row {
			if v.Tag == "img" && v.Key != "" {
				keys = append(keys, v.Key)
			}
		}
	}
	return keys
}

var resourceID = regexp.MustCompile(`^(om|img)_[a-zA-Z0-9_-]+$`)

func (c *Connector) Image(ctx context.Context, _ string, m model.Message, i int) ([]byte, error) {
	if !resourceID.MatchString(m.ID) {
		return nil, errors.New("无效消息 ID")
	}
	keys := m.ImageKeys
	if len(keys) == 0 {
		var data struct {
			Items []message `json:"items"`
		}
		if err := c.api(ctx, &data, "GET", "/open-apis/im/v1/messages/"+m.ID, map[string]any{}); err != nil {
			return nil, err
		}
		for _, it := range data.Items {
			if it.MessageID == m.ID && !it.Deleted {
				keys = imageKeys(it)
				break
			}
		}
	}
	if i < 0 || i >= len(keys) || !resourceID.MatchString(keys[i]) {
		return nil, errors.New("找不到图片资源")
	}
	dir, err := os.MkdirTemp("", "lifeagent-image-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	cmd := exec.CommandContext(ctx, c.cfg.CLIPath, "im", "+messages-resources-download", "--as", "user", "--message-id", m.ID, "--file-key", keys[i], "--type", "image", "--output", "./image.bin")
	cmd.Dir = dir
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	f, err := os.Open(filepath.Join(dir, "image.bin"))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return connector.ReadImage(f)
}
