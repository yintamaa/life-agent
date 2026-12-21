package node

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"slices"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/dialog"
)

type OutsideSearch struct {
	dialog.Search
	IDs []string `json:"ids"`
}

func transcriptReader(runtime string) func([]byte) agent.TranscriptLine {
	switch runtime {
	case "codex":
		return agent.ParseCodexRollout
	case "agy":
		return agent.ParseAgyTranscript
	default:
		return agent.ParseClaudeTranscript
	}
}

func (n *Node) SearchOutside(ctx context.Context, request OutsideSearch) (dialog.Page, error) {
	page := dialog.Page{Hits: []dialog.Match{}}
	if n.cfg.Outside.Disabled || len(request.IDs) > outsideMaxRow+3*historyPerRuntime {
		return page, errors.New("原窗口不可用")
	}
	matcher, err := request.Compile()
	if err != nil {
		return page, err
	}
	ctx, cancel := context.WithTimeout(ctx, 28*time.Second)
	defer cancel()
	slices.Sort(request.IDs)
	ids := slices.Compact(request.IDs)
	if request.Before != nil {
		start, found := slices.BinarySearch(ids, request.Before.ID)
		if !found {
			return page, errors.New("会话列表已变化")
		}
		ids = ids[start:]
	}
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return page, err
		}
		n.outside.mu.Lock()
		source, listed := n.outside.files[id]
		n.outside.mu.Unlock()
		if !listed {
			page.Skipped++
			continue
		}
		if source.path == "" {
			continue
		}
		var after int64
		if request.Before != nil && request.Before.ID == id {
			after = request.Before.Seq
		}
		if err := searchTranscript(ctx, source, id, after, matcher, &page); err != nil {
			page.Skipped++
		}
		if page.Next != nil {
			break
		}
	}
	return page, ctx.Err()
}

func searchTranscript(ctx context.Context, source outsideFile, id string, after int64, matcher dialog.Matcher, page *dialog.Page) error {
	info, err := os.Lstat(source.path)
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("无法读取会话")
	}
	file, err := os.Open(source.path)
	if err != nil {
		return err
	}
	defer file.Close()
	current, err := file.Stat()
	if err != nil || !os.SameFile(info, current) {
		return errors.New("会话已变化")
	}
	start := max(0, (after>>seqShift)-1)
	if start > info.Size() {
		return errors.New("会话已变化")
	}
	parse := transcriptReader(source.runtime)
	_, err = eachLineFrom(io.NewSectionReader(file, start, info.Size()-start), start, false, func(offset int64, line []byte) bool {
		if ctx.Err() != nil {
			return false
		}
		if source.runtime == "codex" && !bytes.Contains(line, []byte(`"message"`)) {
			return true
		}
		for index, event := range parse(line).Events {
			seq := (offset+1)<<seqShift | int64(min(index, seqLine))
			if seq <= after {
				continue
			}
			hit := dialog.Match{Cursor: dialog.Cursor{ID: id, Seq: seq, At: event.At.UnixMilli()}, Type: event.Type}
			if matcher.Find(event.Text, &hit) {
				if len(page.Hits) == dialog.PageSize {
					page.Next = &page.Hits[len(page.Hits)-1].Cursor
					return false
				}
				page.Hits = append(page.Hits, hit)
			}
		}
		return true
	})
	return err
}
