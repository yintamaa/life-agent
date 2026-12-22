package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestQuotaWindows(t *testing.T) {
	now := time.Unix(1800000000, 0)
	const reset = 1800018000
	check := func(q Quota, want ...float64) {
		t.Helper()
		if q.Status != "ok" || len(q.Windows) != len(want) {
			t.Fatalf("unexpected windows %+v", q)
		}
		for i, p := range want {
			if w := q.Windows[i]; w.Remaining == nil || *w.Remaining != p {
				t.Errorf("window %d: %+v want %g%%", i, w, p)
			}
		}
		data, err := json.Marshal(q)
		if err != nil || strings.Contains(string(data), "private") || strings.Contains(string(data), "credits") {
			t.Fatal("raw metadata in quota")
		}
	}
	var c codexLimits
	err := json.Unmarshal([]byte(`{
		"accountId":"private","ordinaryUsageAllowed":false,
		"rateLimits":{"planType":"pro","primary":{"usedPercent":84,"windowDurationMins":10080}},
		"rateLimitsByLimitId":{
			"codex":{"primary":{"usedPercent":84,"windowDurationMins":10080,"resetsAt":1800018000},
				"credits":{"balance":"private"}},
			"spark":{"limitName":"GPT-5.3-Codex-Spark","primary":{"usedPercent":100,"windowDurationMins":300},
				"secondary":{"windowDurationMins":10080}}
		}
	}`), &c)
	if err != nil {
		t.Fatal(err)
	}
	q := c.quota().Checked(now)
	check(q, 16, 0)
	if q.Plan != "Pro" || !q.Blocked || q.Windows[0].ResetsAt != reset || q.Windows[0].Minutes != 10080 ||
		q.Windows[1].Group != "GPT-5.3-Codex-Spark" {
		t.Fatal(q)
	}
	c.OrdinaryUsageAllowed, c.RateLimitsByLimitID = nil, nil
	check(c.quota().Checked(now), 16)

	var cl claudeLimits
	if err := json.Unmarshal([]byte(`{"rate_limits_available":true,"subscription_type":"max",
		"rate_limits":{"five_hour":{"utilization":0,"resets_at":"2027-01-15T13:00:00Z"},
			"seven_day":{"utilization":75.5,"resets_at":1800018000},
			"model_scoped":[{"display_name":"Sonnet","utilization":5}],
			"limits":[{"kind":"session","percent":0},{"kind":"weekly_scoped","percent":20,"scope":{"model":{"display_name":"Opus"}}}],
			"spend_limit":{"used_usd":20,"limit_usd":40}}}`), &cl); err != nil {
		t.Fatal(err)
	}
	q = cl.quota().Checked(now)
	check(q, 100, 24.5, 80, 95)
	if q.Plan != "Max" || q.Windows[0].ResetsAt <= 0 || q.Windows[2].Group != "Opus" {
		t.Fatal(q)
	}
	*cl.Available = false
	if q = cl.quota().Checked(now); q.Status != "unreported" || len(q.Windows) != 0 {
		t.Fatal(q)
	}

	var ag agyLimits
	if err := json.Unmarshal([]byte(`{"status":"SUCCESS","num_turns":0,"response":"private","command":{"data":{"groups":[
		{"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.25,"reset_time":"2027-01-15T13:00:00Z"},
		{"window":"18000s","remaining_fraction":0},{"window":"daily","remaining_fraction":1.1}]},
		{"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":1},{"window":"7d"}]}
	]}}}`), &ag); err != nil {
		t.Fatal(err)
	}
	q = ag.quota().Checked(now)
	check(q, 100, 0, 25)
	if q.Windows[0].Group != "Claude and GPT models" || q.Windows[0].ResetsAt != 0 ||
		q.Windows[1].Minutes != 300 || q.Windows[2].Minutes != 10080 {
		t.Fatal(q)
	}
	ag.NumTurns = 1
	if ag.quota().Status != "failed" {
		t.Fatal("accepted a model turn as an account check")
	}
}

func TestQuotaValidation(t *testing.T) {
	now := time.Unix(1800000000, 0)
	var q Quota
	if err := json.Unmarshal([]byte(`{"runtime":"codex","plan":"private","status":"ok","windows":[
		{},{"minutes":300},{"remaining_percent":-1},{"remaining_percent":101},
		{"remaining_percent":40,"group":"private"},{"remaining_count":-1},
		{"remaining_percent":0,"resets_at":1800000000},{"remaining_percent":100,"resets_at":1700000000},
		{"remaining_percent":42,"resets_at":1800000000000},{"remaining_count":0,"minutes":1440}]}`), &q); err != nil {
		t.Fatal(err)
	}
	got := q.Checked(now)
	if got.Plan != "" || got.Status != "ok" || len(got.Windows) != 1 || got.Windows[0].Count == nil || *got.Windows[0].Count != 0 {
		t.Fatal(got)
	}
	q.Windows = q.Windows[:len(q.Windows)-1]
	if q.Checked(now).Status != "unreported" {
		t.Fatal("unknown became zero")
	}
	q.Status = "private"
	if q.Checked(now).Status != "failed" {
		t.Fatal("raw error exposed")
	}
}

func TestReadQuotaCommands(t *testing.T) {
	for _, name := range []string{"codex", "claude-code", "agy", "t3", "traecli"} {
		t.Run(name, func(t *testing.T) {
			p := filepath.Join(t.TempDir(), "tool")
			t.Setenv("TOOL", name)
			if err := os.WriteFile(p, []byte(`#!/bin/sh
set -eu
echo "$*" >> "$0.calls"
case "$TOOL $*" in
"codex app-server")
  read -r init; case "$init" in *initialize*) ;; *) exit 2;; esac
  echo '{"id":1,"result":{}}'
  read -r ready; case "$ready" in *initialized*) ;; *) exit 2;; esac
  read -r req; case "$req" in *account/rateLimits/read*) ;; *) exit 2;; esac
  echo '{"method":"account/updated","params":{"private":true}}'
  echo '{"id":2,"result":{"rateLimits":{"planType":"plus","primary":{"usedPercent":50,"windowDurationMins":300}}}}';;
"claude-code -p --input-format stream-json --output-format stream-json --verbose --tools  --strict-mcp-config --setting-sources user --settings "*disableAllHooks*" --no-session-persistence")
  read -r init; case "$init" in *initialize*) ;; *) exit 2;; esac
  echo '{"type":"control_response","response":{"subtype":"success","request_id":"1","response":{"account":{"subscriptionType":"max"}}}}'
  read -r req; case "$req" in *skip_behaviors*get_usage*) ;; *) exit 2;; esac
  echo '{"type":"control_response","response":{"subtype":"success","request_id":"2","response":{"rate_limits_available":true,"rate_limits":{"five_hour":{"utilization":50}}}}}';;
"agy --help") echo "  usage   Show quota"; exit;;
"agy usage --json")
  test "$ANTIGRAVITY_CLI_CONFIG_DIR" = "test-scope"
  echo '{"status":"SUCCESS","command":{"data":{"buckets":[{"remaining_fraction":0.5,"window":"5h"}]}}}';;
*) exit 3;;
esac
if read -r line; then echo extra >> "$0.calls"; fi
`), 0700); err != nil {
				t.Fatal(err)
			}
			rt := map[string]Runtime{"codex": &Codex{Path: p}, "claude-code": &ClaudeCode{Path: p}, "agy": &Agy{Path: p, ConfigDir: "test-scope"}, "t3": &T3{Path: p}, "traecli": &Trae{Path: p}}[name]
			got := ReadQuota(t.Context(), rt)
			calls, err := os.ReadFile(p + ".calls")
			if name == "t3" || name == "traecli" {
				if got.Status != "unsupported" || SupportsQuota(rt) || !os.IsNotExist(err) {
					t.Fatal(got, err)
				}
				return
			}
			if !SupportsQuota(rt) || got.Runtime != name || got.Status != "ok" || len(got.Windows) != 1 ||
				got.Windows[0].Remaining == nil || *got.Windows[0].Remaining != 50 || got.Windows[0].Minutes != 300 || strings.Contains(string(calls), "extra") {
				t.Fatalf("got %+v, calls %s", got, calls)
			}
		})
	}
}

func TestReadQuotaOldAgy(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agy")
	if err := os.WriteFile(path, []byte(`#!/bin/sh
if [ "$*" = "--help" ]; then echo "  help   Show usage for a command"; exit; fi
echo unexpected > "$0.called"
`), 0700); err != nil {
		t.Fatal(err)
	}
	got := ReadQuota(t.Context(), &Agy{Path: path})
	if _, err := os.Stat(path + ".called"); !os.IsNotExist(err) || got.Status != "unsupported" {
		t.Fatal("called usage on an unsupported CLI", got.Status, err)
	}
}

func TestReadQuotaFailure(t *testing.T) {
	for _, tc := range []struct{ script, status string }{
		{"echo private >&2;exit 1", "failed"},
		{"echo 'not valid';exit 1", "failed"},
		{"exec /bin/sleep 10", "timeout"},
	} {
		path := filepath.Join(t.TempDir(), "tool")
		if err := os.WriteFile(path, fmt.Appendf(nil, "#!/bin/sh\n%s\n", tc.script), 0700); err != nil {
			t.Fatal(err)
		}
		// Only the timeout fixture needs a short deadline. Normal failure
		// cases must get a chance to start the process on a loaded host.
		ctx := t.Context()
		if tc.status == "timeout" {
			var cancel context.CancelFunc
			ctx, cancel = context.WithTimeout(ctx, 500*time.Millisecond)
			defer cancel()
		}
		got := ReadQuota(ctx, &Codex{Path: path})
		if got.Status != tc.status || len(got.Windows) > 0 {
			t.Fatalf("want %s, got %+v", tc.status, got)
		}
	}
}
