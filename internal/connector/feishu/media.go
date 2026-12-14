package feishu

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"

	"github.com/yintamaa/life-agent/internal/connector"
	"github.com/yintamaa/life-agent/internal/model"
)

func (c *Connector) Reply(ctx context.Context, _ string, id, text string) error {
	if !c.CanSend() {
		return connector.ErrSendUnsupported
	}
	return c.sendText(ctx, "+messages-reply", "--message-id", id, text)
}

// Text may start with a dash. Bind it to the flag so it can never be parsed as another CLI option.
func (c *Connector) sendText(ctx context.Context, action, target, id, text string) error {
	u, err := c.currentUser(ctx)
	account := c.Account()
	if err != nil || account == nil || u.OpenID != account.ID || !u.canSend() || !c.CanSend() {
		c.sendAuthorized.Store(false)
		return connector.ErrSendUnsupported
	}
	if err := c.cli(ctx, nil, "im", action, "--as", "user", target, id, "--text="+text); err != nil {
		return errors.New("飞书未确认发送成功，请检查原会话、登录状态和发言权限")
	}
	return nil
}

func imageKeys(it message) []string {
	if it.MsgType != "image" && it.MsgType != "post" && it.MsgType != "media" {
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

var messageID = regexp.MustCompile(`^om_[a-zA-Z0-9_-]+$`)
var imageID = regexp.MustCompile(`^img_[a-zA-Z0-9_-]+$`)
var fileID = regexp.MustCompile(`^file_[a-zA-Z0-9_-]+$`)

func (c *Connector) lookup(ctx context.Context, id string) (message, error) {
	var data struct {
		Items []message `json:"items"`
	}
	if err := c.api(ctx, &data, "GET", "/open-apis/im/v1/messages/"+id, map[string]any{}); err != nil {
		return message{}, err
	}
	for _, it := range data.Items {
		if it.MessageID == id && !it.Deleted {
			return it, nil
		}
	}
	return message{}, errors.New("原消息已删除或不可见")
}

func (c *Connector) Image(ctx context.Context, _ string, m model.Message, i int) ([]byte, error) {
	if !messageID.MatchString(m.ID) {
		return nil, errors.New("无效消息 ID")
	}
	keys := m.ImageKeys
	if len(keys) == 0 {
		it, err := c.lookup(ctx, m.ID)
		if err != nil {
			return nil, err
		}
		keys = imageKeys(it)
	}
	if i < 0 || i >= len(keys) || !imageID.MatchString(keys[i]) {
		return nil, errors.New("找不到图片资源")
	}
	f, err := c.download(ctx, m.ID, keys[i], "image")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return connector.ReadImage(f)
}

// Resolve the original file on demand, including messages synced before video support.
func (c *Connector) Video(ctx context.Context, _ string, m model.Message) (io.ReadSeekCloser, error) {
	if m.Type != model.TypeVideo || !messageID.MatchString(m.ID) {
		return nil, errors.New("无效视频消息")
	}
	it, err := c.lookup(ctx, m.ID)
	if err != nil {
		return nil, err
	}
	var body struct {
		Key string `json:"file_key"`
	}
	if it.MsgType != "media" || json.Unmarshal([]byte(it.Body.Content), &body) != nil || !fileID.MatchString(body.Key) {
		return nil, errors.New("找不到视频资源")
	}
	return c.download(ctx, m.ID, body.Key, "file")
}

func (c *Connector) download(ctx context.Context, id, key, kind string) (*os.File, error) {
	dir, err := os.MkdirTemp("", "lifeagent-media-*")
	if err != nil {
		return nil, err
	}
	// The open descriptor stays readable after unlink on macOS and Linux.
	defer os.RemoveAll(dir)
	name := kind + ".bin"
	cmd := exec.CommandContext(ctx, c.cfg.CLIPath, "im", "+messages-resources-download", "--as", "user", "--message-id", id, "--file-key", key, "--type", kind, "--output", "./"+name)
	cmd.Dir = dir
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	return os.Open(filepath.Join(dir, name))
}
