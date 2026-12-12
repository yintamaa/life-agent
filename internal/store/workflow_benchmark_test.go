package store

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/triage"
)

// Exercise the two hot queries with long, mostly completed history. The
// large step bodies make an accidental full scan or sort visible.
func BenchmarkWorkflowHistory(b *testing.B) {
	tri, err := triage.New(triage.Config{})
	if err != nil {
		b.Fatal(err)
	}
	s, err := Open(filepath.Join(b.TempDir(), "history.db"), tri)
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { s.Close() })
	ctx := b.Context()
	_, err = s.db.ExecContext(ctx, `WITH RECURSIVE runs(k) AS (VALUES(1) UNION ALL SELECT k+1 FROM runs WHERE k<20000)
 INSERT INTO workflow_runs(id,state,updated_at,active_task,data)
 SELECT printf('run%d',k),'done',k,'',json_object('id',printf('run%d',k),'template_id',printf('template%d',k%100),
 'state','done','steps',json_array(json_object('output',?))) FROM runs`, strings.Repeat("x", 2000))
	if err != nil {
		b.Fatal(err)
	}
	_, err = s.db.ExecContext(ctx, `UPDATE workflow_runs SET state='running',
 data=json_set(data,'$.state','running','$.current',0,'$.steps[0].branches',json_array(json_object('task_id','branch-'||id)))
 WHERE rowid<=5`)
	if err != nil {
		b.Fatal(err)
	}
	b.Run("active-branch", func(b *testing.B) {
		for b.Loop() {
			if owned, err := s.WorkflowOwnsTask(ctx, "branch-run4"); err != nil || !owned {
				b.Fatal(owned, err)
			}
		}
	})
	b.Run("recent", func(b *testing.B) {
		for b.Loop() {
			if rows, err := s.WorkflowHistory(ctx, ""); err != nil || len(rows) != 55 {
				b.Fatal(len(rows), err)
			}
		}
	})
}
