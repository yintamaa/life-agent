// Package t3read reads project-scoped T3 Code history without controlling T3.
package t3read

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	ErrProject   = errors.New("未配置项目，请用 --project 指定 T3 登记的根目录，导入 JSON 时填写项目 ID")
	ErrAmbiguous = errors.New("该目录有多个有效项目，已停止读取。请用 --project <项目ID> 和 --list-json <已有列表文件> 精确选择项目")
	ErrUnknown   = errors.New("本地快照没有该项目，请核对项目根目录、T3CODE_HOME 和快照更新时间")
	ErrThread    = errors.New("该线程不在当前项目列表中，请重新列出后选择")
	ErrData      = errors.New("T3 数据异常或超过限制，请核对 v0.1.11 格式或使用较小的导出")
	ErrSnapshot  = errors.New("无法读取 T3 历史，请核对 T3CODE_HOME、版本及本地快照是否完整")
)

const MaxBytes = 4 << 20

// Entity IDs in v0.1.11 are trimmed, non-blank strings, not slugs.
func trimID(value string) string {
	return strings.TrimFunc(value, func(r rune) bool { return r == '\ufeff' || (unicode.IsSpace(r) && r != '\u0085') })
}

func validStatus(s string) bool {
	switch s {
	case "idle", "preparing", "queued", "starting", "running", "waiting", "completed", "interrupted", "failed", "cancelled", "rolled_back":
		return true
	}
	return false
}

// Empty titles are valid. Missing and null titles are not.
type wireThread struct {
	ID      string  `json:"threadId"`
	Project string  `json:"projectId"`
	Title   *string `json:"title"`
	Status  string  `json:"status"`
}

func (w wireThread) thread() (Thread, error) {
	if w.Title == nil || !validStatus(w.Status) {
		return Thread{}, ErrData
	}
	return Thread{ID: trimID(w.ID), Project: trimID(w.Project), Title: *w.Title, Status: w.Status}, nil
}

type Thread struct {
	ID      string `json:"threadId"`
	Project string `json:"projectId"`
	Title   string `json:"title"`
	Status  string `json:"status"`
}
type Message struct {
	Role string  `json:"role"`
	Text *string `json:"text"`
}
type History struct {
	Threads  []Thread
	Messages []Message
}

func (h History) check(project, selected string) error {
	if project == "" {
		return ErrProject
	}
	seen := map[string]bool{}
	size := 0
	for _, t := range h.Threads {
		size += len(t.ID) + len(t.Project) + len(t.Title) + len(t.Status)
		if t.ID == "" || trimID(t.ID) != t.ID || !utf8.ValidString(t.ID) || seen[t.ID] || t.Project != project || !utf8.ValidString(t.Title) || size > MaxBytes {
			return ErrData
		}
		seen[t.ID] = true
	}
	if selected != "" && !seen[selected] {
		return ErrThread
	}
	return nil
}

// Decode validates existing official list/show JSON. project is a project ID.
func Decode(project, selected string, list, show []byte) (History, error) {
	var h History
	project = trimID(project)
	if selected != "" && trimID(selected) == "" {
		return History{}, ErrThread
	}
	selected = trimID(selected)
	var items []wireThread
	if len(list) > MaxBytes || len(show) > MaxBytes || !utf8.Valid(list) || !utf8.Valid(show) || json.Unmarshal(list, &items) != nil || items == nil {
		return History{}, ErrData
	}
	h.Threads = make([]Thread, 0, len(items))
	for _, item := range items {
		t, err := item.thread()
		if err != nil {
			return History{}, err
		}
		h.Threads = append(h.Threads, t)
	}
	if err := h.check(project, selected); err != nil {
		return History{}, err
	}
	if selected == "" {
		if len(show) != 0 {
			return History{}, ErrData
		}
		return h, nil
	}
	var detail struct {
		Thread   wireThread
		Messages []Message
	}
	if json.Unmarshal(show, &detail) != nil || detail.Messages == nil {
		return History{}, ErrData
	}
	thread, err := detail.Thread.thread()
	if err != nil || thread.ID != selected || thread.Project != project {
		return History{}, ErrData
	}
	for _, m := range detail.Messages {
		if (m.Role != "user" && m.Role != "assistant") || m.Text == nil {
			return History{}, ErrData
		}
	}
	h.Messages = detail.Messages
	return h, nil
}

// Snapshot reads the v0.1.11 checkpoint. The caller must supply a complete, stable read-only database including all committed changes.
func Snapshot(ctx context.Context, db *sql.DB, root, selected string) (History, error) {
	if strings.TrimSpace(root) == "" {
		return History{}, ErrProject
	}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return History{}, ErrSnapshot
	}
	defer tx.Rollback()
	var project sql.NullString
	var count int
	err = tx.QueryRowContext(ctx, `SELECT count(*),min(project_id) FROM (
 SELECT project_id FROM projection_projects WHERE workspace_root=? COLLATE BINARY
 AND deleted_at IS NULL AND archived_at IS NULL LIMIT 2)`, root).Scan(&count, &project)
	if err != nil {
		return History{}, ErrSnapshot
	}
	if count == 0 {
		return History{}, ErrUnknown
	}
	if count > 1 {
		return History{}, ErrAmbiguous
	}
	if !project.Valid || project.String == "" || trimID(project.String) != project.String || !utf8.ValidString(project.String) {
		return History{}, ErrData
	}
	// Messages only carry thread IDs. Refuse ambiguous keys even in malformed snapshots.
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM projection_projects WHERE project_id=?`, project.String).Scan(&count); err != nil {
		return History{}, ErrSnapshot
	}
	if count != 1 {
		return History{}, ErrData
	}
	rows, err := tx.QueryContext(ctx, `SELECT thread_id, project_id, substr(title,1,1024),
 (SELECT count(*) FROM orchestration_v2_projection_threads other WHERE other.thread_id=t.thread_id)
 FROM orchestration_v2_projection_threads t
 WHERE project_id=? AND deleted_at IS NULL AND archived_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents s WHERE s.child_thread_id=t.thread_id)
 ORDER BY updated_at DESC, thread_id LIMIT 501`, project.String)
	if err != nil {
		return History{}, ErrSnapshot
	}
	defer rows.Close()
	h := History{Threads: []Thread{}}
	for rows.Next() {
		t := Thread{Status: "本地历史"}
		var owners int
		if rows.Scan(&t.ID, &t.Project, &t.Title, &owners) != nil || owners != 1 || len(h.Threads) >= 500 {
			return History{}, ErrData
		}
		h.Threads = append(h.Threads, t)
	}
	if rows.Err() != nil {
		return History{}, ErrSnapshot
	}
	if err = h.check(project.String, selected); err != nil {
		return History{}, err
	}
	if selected == "" {
		return h, nil
	}
	msgs, err := tx.QueryContext(ctx, `SELECT m.role,
 CASE WHEN json_type(m.payload_json,'$.text')='text' THEN json_extract(m.payload_json,'$.text') END
 FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id COLLATE BINARY
 WHERE t.project_id=? COLLATE BINARY AND t.thread_id=? COLLATE BINARY AND m.role COLLATE BINARY IN ('user','assistant')
 ORDER BY m.created_at DESC,m.message_id DESC LIMIT 20`, project.String, selected)
	if err != nil {
		return History{}, ErrSnapshot
	}
	defer msgs.Close()
	size := 0
	for msgs.Next() {
		var m Message
		if msgs.Scan(&m.Role, &m.Text) != nil || m.Text == nil || !utf8.ValidString(*m.Text) || utf8.RuneCountInString(*m.Text) > 65536 {
			return History{}, ErrData
		}
		size += len(*m.Text)
		if size > MaxBytes {
			return History{}, ErrData
		}
		h.Messages = append(h.Messages, m)
	}
	if msgs.Err() != nil {
		return History{}, ErrSnapshot
	}
	slices.Reverse(h.Messages)
	return h, nil
}
