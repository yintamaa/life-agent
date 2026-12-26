package store

import (
	"context"
	"encoding/json"
	"time"

	"github.com/yintamaa/life-agent/pkg/memory"
)

// MemoryActivity describes prepared inputs only. A response may have failed,
// been stopped early or simply ignored a suggestion.
type MemoryActivity struct {
	Updated int64  `json:"updated"`
	Count   int    `json:"count"`
	Task    string `json:"task"`
	At      int64  `json:"at"`
}

// Read receipts only when the user opens the library. No second copy of the
// conversation or long-lived counter survives removal or a change of revision.
func (s *Store) RecentMemory(ctx context.Context, items []Knowledge, now time.Time) (map[string]MemoryActivity, error) {
	versions := make(map[string]int64, len(items))
	for _, k := range items {
		if k.State == "active" {
			versions[k.ID] = k.Updated
		}
	}
	activity := make(map[string]MemoryActivity)
	if len(versions) == 0 {
		return activity, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT task_id,at,payload FROM task_events
 WHERE type='memory_context' AND at>? AND at<=? ORDER BY at DESC`, now.AddDate(0, 0, -7).UnixMilli(), now.UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var event struct {
			Included []memory.Reference `json:"included"`
		}
		var task string
		var at int64
		var payload []byte
		if err := rows.Scan(&task, &at, &payload); err != nil {
			return nil, err
		}
		if json.Unmarshal(payload, &event) != nil {
			continue
		}
		seen := make(map[string]bool)
		for _, ref := range event.Included {
			if ref.Updated == 0 || versions[ref.ID] != ref.Updated || seen[ref.ID] {
				continue
			}
			seen[ref.ID] = true
			stat := activity[ref.ID]
			if stat.Count == 0 {
				stat = MemoryActivity{Updated: ref.Updated, Task: task, At: at}
			}
			stat.Count++
			activity[ref.ID] = stat
		}
	}
	return activity, rows.Err()
}
