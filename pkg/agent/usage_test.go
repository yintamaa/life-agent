package agent

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUsageReceipts(t *testing.T) {
	for _, raw := range []string{`{}`, `null`, `{"input_tokens":3}`, `{"output_tokens":4}`, `{"input_tokens":-1,"output_tokens":3}`,
		`{"input_tokens":3,"output_tokens":4,"cached_input_tokens":4}`, `{"input_tokens":1e80,"output_tokens":0}`} {
		if ParseTokenUsage([]byte(raw)) != nil {
			t.Fatal(raw)
		}
	}
	legacy := `{"input":"{\"input_tokens\":11,\"cached_input_tokens\":8,\"output_tokens\":3,\"reasoning_output_tokens\":2}"}`
	if record := ReadUsage([]byte(legacy), "codex"); record.Tokens == nil || record.Tokens.Total() != 14 || record.CostUSD != nil {
		t.Fatal(record)
	}
	if ReadUsage([]byte(`{"input_tokens":3}`), "codex").Tokens != nil {
		t.Fatal("first request counted")
	}
	result := parseClaude([]byte(`{"type":"result","total_cost_usd":0,"modelUsage":{"example":{}},"usage":{"input_tokens":2,"output_tokens":3,"cache_read_input_tokens":5,"cache_creation_input_tokens":7}}`))[0]
	result.Runtime = "claude-code"
	data, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	record := ReadUsage(data, "codex")
	if record.Runtime != "claude-code" || record.Model != "example" || record.CostUSD == nil || *record.CostUSD != 0 ||
		record.Tokens == nil || *record.Tokens != (TokenUsage{Input: 14, Output: 3, CacheRead: 5, CacheWrite: 7}) {
		t.Fatal(record)
	}
}

func TestUsageInteractive(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "cli")
	script := `#!/bin/sh
read -r init
echo '{"id":1,"result":{}}'
read -r ready
read -r thread
echo '{"id":2,"result":{"thread":{"id":"abc"},"model":"native"}}'
read -r start
echo '{"method":"thread/tokenUsage/updated","params":{"threadId":"abc","turnId":"previous","tokenUsage":{"total":{"totalTokens":800},"last":{"inputTokens":700,"outputTokens":100}}}}'
echo '{"id":3,"result":{"turn":{"id":"round"}}}'
echo '{"method":"thread/tokenUsage/updated","params":{"threadId":"abc","turnId":"previous","tokenUsage":{"total":{"totalTokens":2000},"last":{"inputTokens":700,"outputTokens":100}}}}'
echo '{"method":"thread/tokenUsage/updated","params":{"threadId":"abc","turnId":"round","tokenUsage":{"total":{"totalTokens":800},"last":{"inputTokens":700,"outputTokens":100}}}}'
for repeat in 1 2; do
echo '{"method":"thread/tokenUsage/updated","params":{"threadId":"abc","turnId":"round","tokenUsage":{"total":{"totalTokens":826},"last":{"inputTokens":21,"cachedInputTokens":10,"outputTokens":5,"reasoningOutputTokens":4}}}}'
done
echo '{"method":"thread/tokenUsage/updated","params":{"threadId":"abc","turnId":"round","tokenUsage":{"total":{"totalTokens":846},"last":{"inputTokens":16,"cacheWriteInputTokens":2,"outputTokens":4}}}}'
echo '{"method":"turn/completed","params":{"threadId":"abc","turn":{"id":"round","status":"'$STATUS'"}}}'
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"completed", "failed"} {
		var events []Event
		err := (&Codex{Path: path}).Run(t.Context(), Spec{SessionID: "abc", Workdir: dir, Env: []string{"STATUS=" + status}, PublishInput: func(LiveInput) {}}, func(event Event) {
			if event.Type == EvUsage || event.Type == EvResult {
				events = append(events, event)
			}
		})
		if (err == nil) != (status == "completed") || len(events) != 1 {
			t.Fatal(status, events, err)
		}
		event := events[0]
		if event.Model != "native" || event.Usage == nil || *event.Usage != (TokenUsage{Input: 37, Output: 9, CacheRead: 10, CacheWrite: 2}) ||
			status == "completed" && (event.Type != EvResult || event.InputTokens != 21) || status == "failed" && event.Type != EvUsage {
			t.Fatalf("%+v %+v", event, event.Usage)
		}
	}
}

func TestUsageNativeResults(t *testing.T) {
	var result Event
	emit := func(event Event) {
		if event.Type == EvResult {
			result = event
		}
	}
	for _, status := range []string{"complete", "partial", "unavailable"} {
		data := `{"threadId":"thread","runId":"run","status":"completed","reply":"ok","usage":{"usageStatus":"` + status + `","inputTokens":10,"outputTokens":5,"cachedInputTokens":4}}`
		if err := t3Result([]byte(data), nil, "thread", emit); err != nil || (result.Usage != nil) != (status == "complete") {
			t.Fatal(err, result)
		}
	}
	var turn traeTurn
	turn.consume([]byte(`{"type":"thread.started","thread_id":"11111111-1111-1111-1111-111111111111"}`), emit)
	turn.consume([]byte(`{"type":"item.completed","item":{"type":"agent_message","text":"reply"}}`), emit)
	turn.consume([]byte(`{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5,"cached_input_tokens":4}}`), emit)
	if err := turn.finish(emit); err != nil || result.Usage == nil || result.Usage.Total() != 15 {
		t.Fatal(err, result)
	}
}

func TestUsageReportCalendar(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 3, 19, 1, 0, 0, 0, zone)
	report := NewUsageReport(now)
	if len(report.Days) != 30 || report.Days[0] != "2026-02-18" || report.Days[29] != "2026-03-19" {
		t.Fatal(report.Days)
	}
	for _, at := range []time.Time{report.Since().Add(-time.Millisecond), now.Add(time.Second)} {
		report.Add(at, "local", "repo", UsageRecord{})
	}
	report.Add(report.Since().UTC(), "local", "repo", UsageRecord{})
	report.Add(now.UTC(), "local", "repo", UsageRecord{Tokens: &TokenUsage{}})
	report.Add(now, "local", "repo", UsageRecord{CostUSD: new(float64)})
	report.Add(now, "other", "repo", UsageRecord{})
	if len(report.Rows) != 3 || report.Rows[0].Hour != 0 || report.Rows[1].Hour != 1 || report.Rows[1].Records != 2 ||
		report.Rows[1].Reported != 1 || report.Rows[1].Priced != 1 {
		t.Fatal(report.Rows)
	}
}
