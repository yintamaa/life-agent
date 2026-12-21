package node

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/agent"
)

type OutsideChild struct {
	ID        string    `json:"id"`
	ParentID  string    `json:"parent_id"`
	Title     string    `json:"title"`
	State     string    `json:"state"`
	UpdatedAt time.Time `json:"updated_at"`
	LastText  string    `json:"last_text,omitempty"`
}

func readCodexChild(path string, live bool) (OutsideChild, bool) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return OutsideChild{}, false
	}
	file, err := os.Open(path)
	if err != nil {
		return OutsideChild{}, false
	}
	defer file.Close()
	current, err := file.Stat()
	if err != nil || !os.SameFile(info, current) {
		return OutsideChild{}, false
	}
	first, err := bufio.NewReader(io.LimitReader(file, maxLine)).ReadBytes('\n')
	var header struct {
		Type      string    `json:"type"`
		Timestamp time.Time `json:"timestamp"`
		Payload   struct {
			ID           string          `json:"id"`
			Parent       string          `json:"parent_thread_id"`
			Nickname     string          `json:"agent_nickname"`
			Timestamp    time.Time       `json:"timestamp"`
			ThreadSource string          `json:"thread_source"`
			ThreadOrigin string          `json:"threadSource"`
			Source       json.RawMessage `json:"source"`
		} `json:"payload"`
	}
	if err != nil || json.Unmarshal(first, &header) != nil || header.Type != "session_meta" {
		return OutsideChild{}, false
	}
	meta := header.Payload
	if meta.Timestamp.IsZero() {
		meta.Timestamp = header.Timestamp
	}
	var source struct {
		Subagent struct {
			Spawn struct {
				Parent   string `json:"parent_thread_id"`
				Nickname string `json:"agent_nickname"`
			} `json:"thread_spawn"`
		} `json:"subagent"`
	}
	_ = json.Unmarshal(meta.Source, &source)
	spawn := source.Subagent.Spawn
	if spawn.Parent != "" {
		if meta.Parent != "" && meta.Parent != spawn.Parent {
			return OutsideChild{}, false
		}
		meta.Parent = spawn.Parent
		if meta.Nickname == "" {
			meta.Nickname = spawn.Nickname
		}
	} else if !strings.EqualFold(meta.ThreadSource, "subagent") && !strings.EqualFold(meta.ThreadOrigin, "subagent") &&
		!strings.EqualFold(string(meta.Source), `"subagent"`) {
		return OutsideChild{}, false
	}
	if !ValidOutsideID(meta.Parent) || !ValidOutsideID(meta.ID) || meta.Parent == meta.ID || !strings.HasSuffix(path, "-"+meta.ID+".jsonl") {
		return OutsideChild{}, false
	}
	child := OutsideChild{ID: meta.ID, ParentID: meta.Parent, Title: clipText(meta.Nickname, 60), State: OutsideStopped, UpdatedAt: info.ModTime()}
	if child.Title == "" {
		child.Title = "Codex · " + meta.ID[len(meta.ID)-6:]
	}
	if live {
		child.State = OutsideIdle
	}
	start := max(int64(len(first)), info.Size()-(256<<10))
	var sum outsideSum
	_, err = eachLineFrom(io.NewSectionReader(file, start, info.Size()-start), start, start > int64(len(first)), func(_ int64, line []byte) bool {
		parsed := agent.ParseCodexRollout(line)
		if !meta.Timestamp.IsZero() && !parsed.At.Before(meta.Timestamp) {
			sum.fold(parsed)
		}
		return true
	})
	if err != nil {
		return OutsideChild{}, false
	}
	child.LastText = sum.lastText
	if live && sum.inTurn {
		child.State = OutsideWorking
		if sum.approval {
			child.State = OutsideNeeds
		}
	}
	return child, true
}

func (s *outsideScanner) attachCodexChildren(list []OutsideSession) {
	if s.heldErr {
		return
	}
	parents := map[string]*OutsideSession{}
	for index := range list {
		if list[index].Runtime == "codex" {
			parents[list[index].SessionID] = &list[index]
		}
	}
	children := map[string]OutsideChild{}
	if s.history != nil {
		for id, child := range s.history.children {
			children[id] = child
		}
	}
	for id, child := range s.liveChildren {
		children[id] = child
	}
	for _, child := range children {
		parent := child.ParentID
		for depth := 0; depth < len(children); depth++ {
			if root := parents[parent]; root != nil {
				root.Subagents = append(root.Subagents, child)
				break
			}
			ancestor, found := children[parent]
			if !found {
				break
			}
			parent = ancestor.ParentID
		}
	}
	for _, parent := range parents {
		rows := parent.Subagents
		sort.Slice(rows, func(left, right int) bool {
			if rows[left].UpdatedAt.Equal(rows[right].UpdatedAt) {
				return rows[left].ID < rows[right].ID
			}
			return rows[left].UpdatedAt.After(rows[right].UpdatedAt)
		})
	}
}
