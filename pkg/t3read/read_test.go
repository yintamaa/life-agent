package t3read

import (
	"strings"
	"testing"
)

const listJSON = `[{"projectId":"p","threadId":"t","title":"Demo","status":"idle","extra":1}]`
const showJSON = `{"thread":{"projectId":"p","threadId":"t","title":"Demo","status":"idle"},"messages":[{"role":"user","text":"one","runId":null},{"role":"assistant","text":"two"}]}`

func TestDecode(t *testing.T) {
	h, err := Decode("p", "t", []byte(listJSON), []byte(showJSON))
	if err != nil || len(h.Threads) != 1 || len(h.Messages) != 2 || *h.Messages[1].Text != "two" {
		t.Fatal(err)
	}
	if _, err := Decode("p", "", []byte("[]"), nil); err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"null", "{}", "[null]", listJSON + "!", strings.Replace(listJSON, "p\"", "x\"", 1), strings.Replace(listJSON, `"t"`, `"   "`, 1), strings.Repeat(" ", MaxBytes+1) + listJSON, "[" + listJSON[1:len(listJSON)-1] + "," + listJSON[1:]} {
		if _, err := Decode("p", "", []byte(s), nil); err != ErrData {
			t.Errorf("bad list accepted %v", err)
		}
	}
	for _, s := range []string{"{}", "null", strings.Replace(showJSON, `"t"`, `"x"`, 1), strings.Replace(showJSON, `"p"`, `"x"`, 1), strings.Replace(showJSON, "user", "tool", 1), strings.Replace(showJSON, `"one"`, "null", 1)} {
		if _, err := Decode("p", "t", []byte(listJSON), []byte(s)); err != ErrData {
			t.Errorf("bad show accepted %v", err)
		}
	}
	if _, err := Decode("p", "other", []byte(listJSON), []byte(showJSON)); err != ErrThread {
		t.Fatal(err)
	}
}

func TestV0111Contract(t *testing.T) {
	for _, status := range []string{"idle", "preparing", "queued", "starting", "running", "waiting", "completed", "interrupted", "failed", "cancelled", "rolled_back"} {
		id := "--线程 / +" + strings.Repeat("x", 220)
		convert := strings.NewReplacer(`"t"`, `" `+id+` "`, "Demo", "", "idle", status)
		h, err := Decode(" p ", id, []byte(convert.Replace(listJSON)), []byte(convert.Replace(showJSON)))
		if err != nil || h.Threads[0].ID != id || h.Threads[0].Title != "" || h.Threads[0].Status != status {
			t.Fatal(status, err)
		}
	}
	for _, change := range [][2]string{{"idle", "unknown"}, {`"title":"Demo",`, ""}, {`"Demo"`, "null"}, {`"t"`, `" "`}, {`"p"`, `"other"`}} {
		bad := func(s string) []byte { return []byte(strings.Replace(s, change[0], change[1], 1)) }
		if _, err := Decode("p", "", bad(listJSON), nil); err != ErrData {
			t.Fatal("list", change, err)
		}
		if _, err := Decode("p", "t", []byte(listJSON), bad(showJSON)); err != ErrData {
			t.Fatal("show", change, err)
		}
	}
}
