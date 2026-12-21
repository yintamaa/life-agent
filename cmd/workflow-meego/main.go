package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/yintamaa/life-agent/internal/delivery"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/workflow"
)

func readIssue(ctx context.Context, request workflow.Invocation, read func(context.Context, *store.Delivery) (string, error)) (map[string]string, error) {
	if request.Action != "issue.read@1" || request.Provider != "meego.cli@1" || request.Connection != "local-bytedcli" || len(request.Args) != 1 {
		return nil, errors.New("不支持此绑定")
	}
	project, id, err := delivery.ParseItem(request.Project + "/" + request.Args["id"])
	if err != nil || project != request.Project || id != request.Args["id"] {
		return nil, errors.New("项目或编号不合法")
	}
	raw, err := read(ctx, &store.Delivery{Project: project, Item: id})
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &fields) != nil {
		return nil, errors.New("响应无效")
	}
	for _, key := range []string{"name", "title", "work_item_name"} {
		var title string
		if json.Unmarshal(fields[key], &title) == nil && title != "" {
			return map[string]string{"id": id, "title": title, "revision": fmt.Sprintf("%x", sha256.Sum256([]byte(raw)))}, nil
		}
	}
	return nil, errors.New("缺少标题")
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	var request workflow.Invocation
	decoder := json.NewDecoder(io.LimitReader(os.Stdin, 256<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF {
		os.Exit(1)
	}
	fields, err := readIssue(ctx, request, delivery.ReadItem)
	if err != nil || json.NewEncoder(os.Stdout).Encode(fields) != nil {
		os.Exit(1)
	}
}
