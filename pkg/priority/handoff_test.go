package priority

import (
	"encoding/json"
	"testing"
)

func TestHandoffQueueSurvivesRollbackAndRestarts(t *testing.T) {
	first := Ref{ID: "same", Revision: 1}
	second := Ref{ID: "same", Revision: 1, Personal: true}
	original := Queue{}.Add(1, first).Add(3, second)
	if original.Batch(4, false) != 1 || original.Batch(0, false) != 0 {
		t.Fatal("mixed user and source text")
	}
	q := original.Take(1)
	if q.Active != nil || q.Pending[0] != first || q.Pending[2] != second || q.Batch(3, true) != 0 || q.Batch(3, false) != 1 {
		t.Fatalf("order: %+v", q)
	}
	if restored := q.Finish(1); restored.Pending[1] != first || restored.Pending[3] != second {
		t.Fatal("ordinary retry shifted source")
	}
	q = q.Take(1)
	data, err := json.Marshal(q)
	if err != nil {
		t.Fatal(err)
	}
	var fresh Queue
	if err := json.Unmarshal(data, &fresh); err != nil {
		t.Fatal(err)
	}
	if *fresh.Active != first || fresh.Pending[1] != second {
		t.Fatal("restart lost origin")
	}
	fresh = fresh.Finish(1)
	if fresh.Pending[0] != first || fresh.Pending[2] != second || fresh.Active != nil {
		t.Fatal("wrong retry source")
	}
	fresh = fresh.Take(1).Finish(0).Take(1).Take(1)
	if *fresh.Active != second || !fresh.Finish(0).IsZero() {
		t.Fatal("reply attributed to another source")
	}
	if original.Pending[1] != first || original.Pending[3] != second || len(original.Pending) != 2 || original.Active != nil {
		t.Fatal("rollback mutated")
	}
}
