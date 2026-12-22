package agent

import (
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Quota is an account snapshot, independent of UsageReport and task events.
// Never forward a provider response, error, account identifier or balance.
type Quota struct {
	Runtime string        `json:"runtime"`
	Status  string        `json:"status"`
	Plan    string        `json:"plan,omitempty"`
	Blocked bool          `json:"blocked,omitempty"` // only an explicit provider denial
	Windows []QuotaWindow `json:"windows,omitempty"`
}

// QuotaReading adds the time of an actual check. Only temporary failures
// preserve a previous result. A revoked grant or an absent report clears it.
type QuotaReading struct {
	Quota
	At int64 `json:"at,omitempty"` // Unix milliseconds
}

func (q Quota) KeepsPrevious() bool { return q.Status == "failed" || q.Status == "timeout" }

type QuotaWindow struct {
	Group     string   `json:"group,omitempty"`
	Minutes   int      `json:"minutes"`
	Remaining *float64 `json:"remaining_percent,omitempty"`
	Count     *int64   `json:"remaining_count,omitempty"`
	ResetsAt  int64    `json:"resets_at,omitempty"` // Unix seconds, zero if not provided
}

// Treat labels as untrusted even on a paired node. Unrecognized provider
// fields must not become a way to relay login details or diagnostic output.
func quotaPlan(s string) string {
	switch strings.ToLower(s) {
	case "free", "go", "plus", "pro", "max", "ultra", "team", "business", "edu", "enterprise", "prolite":
		return strings.ToUpper(s[:1]) + strings.ToLower(s[1:])
	}
	return ""
}

var quotaGroup = regexp.MustCompile(`(?i)^(?:(?:gemini|claude|gpt|codex|sonnet|opus|haiku|spark)(?:[ ._-](?:[0-9]{1,3}|[0-9]{1,2}[a-z]|models?|and|claude|gpt|codex|spark|opus|sonnet|haiku|pro|flash|mini|fast|preview)){0,8}|#(?:[1-9]|[12][0-9]|3[0-2]))$`)

func groupName(name string, index int) string {
	name = strings.TrimSpace(name)
	if quotaGroup.MatchString(name) {
		return name
	}
	return "#" + strconv.Itoa(index+1)
}

// Checked is also used by the Hub after decoding an untrusted remote answer.
// A missing value, a malformed percentage and a passed reset never mean 0%.
func (q Quota) Checked(now time.Time) Quota {
	q.Plan = quotaPlan(q.Plan)
	switch q.Status {
	case "ok":
	case "missing", "disabled", "detected", "wrong_cli", "unverified", "unsupported", "unreported", "timeout", "failed":
		q.Windows = nil
		q.Blocked = false
		return q
	default:
		return Quota{Runtime: q.Runtime, Status: "failed"}
	}
	windows := q.Windows
	q.Windows = nil
	for _, w := range windows {
		if w.Minutes < 0 || w.Minutes > 366*24*60 || w.ResetsAt != 0 && (w.ResetsAt <= now.Unix() || w.ResetsAt > now.AddDate(2, 0, 0).Unix()) ||
			w.Group != "" && !quotaGroup.MatchString(w.Group) {
			continue
		}
		if w.Remaining != nil {
			if *w.Remaining < 0 || *w.Remaining > 100 || math.IsNaN(*w.Remaining) {
				continue
			}
			w.Count = nil
		} else if w.Count == nil || *w.Count < 0 || *w.Count > (1<<53)-1 {
			continue
		}
		q.Windows = append(q.Windows, w)
		if len(q.Windows) == 32 {
			break
		}
	}
	if len(q.Windows) == 0 && !q.Blocked {
		q.Status = "unreported"
	}
	sort.SliceStable(q.Windows, func(i, j int) bool {
		a, b := q.Windows[i], q.Windows[j]
		if a.Group != b.Group {
			return a.Group < b.Group
		}
		return a.Minutes < b.Minutes
	})
	return q
}

func resetTime(raw json.RawMessage) int64 {
	if len(raw) == 0 || string(raw) == "null" || string(raw) == `""` {
		return 0
	}
	s := strings.Trim(string(raw), `"`)
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.Unix()
	}
	if sec, err := strconv.ParseInt(s, 10, 64); err == nil {
		return sec
	}
	return -1
}

func percent(value *float64, scale float64, used bool) *float64 {
	if value == nil {
		return nil
	}
	p := *value * scale
	if used {
		p = 100 - p
	}
	return &p
}

type codexWindow struct {
	UsedPercent        *float64
	WindowDurationMins int
	ResetsAt           int64
}

type codexLimit struct {
	PlanType, LimitName, LimitID string
	Primary, Secondary           *codexWindow
}

type codexLimits struct {
	OrdinaryUsageAllowed *bool
	RateLimits           codexLimit
	RateLimitsByLimitID  map[string]codexLimit
}

func (r codexLimits) quota() Quota {
	q := Quota{Status: "ok", Plan: r.RateLimits.PlanType, Blocked: r.OrdinaryUsageAllowed != nil && !*r.OrdinaryUsageAllowed}
	// The legacy view mirrors one entry in the multi-limit view.
	groups := r.RateLimitsByLimitID
	if len(groups) == 0 {
		groups = map[string]codexLimit{"codex": r.RateLimits}
	}
	var ids []string
	for id := range groups {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for i, id := range ids {
		limit := groups[id]
		if q.Plan == "" {
			q.Plan = limit.PlanType
		}
		group := ""
		if id != "codex" || len(groups) == 1 && limit.LimitID != "" && limit.LimitID != "codex" {
			name := limit.LimitName
			if name == "" {
				name = limit.LimitID
			}
			if name == "" {
				name = id
			}
			group = groupName(name, i)
		}
		for _, w := range []*codexWindow{limit.Primary, limit.Secondary} {
			if w != nil {
				q.Windows = append(q.Windows, QuotaWindow{Group: group, Minutes: w.WindowDurationMins,
					Remaining: percent(w.UsedPercent, 1, true), ResetsAt: w.ResetsAt})
			}
		}
	}
	return q
}

type claudeQuotaWindow struct {
	Utilization *float64        `json:"utilization"` // get_usage reports percentage points
	ResetsAt    json.RawMessage `json:"resets_at"`
	DisplayName string          `json:"display_name"`
}

type claudeLimits struct {
	Plan      string `json:"subscription_type"`
	Available *bool  `json:"rate_limits_available"`
	Limits    struct {
		FiveHour claudeQuotaWindow   `json:"five_hour"`
		SevenDay claudeQuotaWindow   `json:"seven_day"`
		Opus     claudeQuotaWindow   `json:"seven_day_opus"`
		Sonnet   claudeQuotaWindow   `json:"seven_day_sonnet"`
		Scoped   []claudeQuotaWindow `json:"model_scoped"`
		Rows     []struct {
			Kind     string
			Percent  *float64
			ResetsAt json.RawMessage `json:"resets_at"`
			Scope    struct {
				Model struct {
					Name string `json:"display_name"`
				}
			}
		} `json:"limits"`
	} `json:"rate_limits"`
}

func (r claudeLimits) quota() Quota {
	q := Quota{Status: "ok", Plan: r.Plan}
	if r.Available == nil || !*r.Available {
		q.Status = "unreported"
		return q
	}
	add := func(minutes int, group string, w claudeQuotaWindow) {
		if w.Utilization == nil || slices.ContainsFunc(q.Windows, func(v QuotaWindow) bool {
			return v.Minutes == minutes && strings.EqualFold(v.Group, group)
		}) {
			return
		}
		q.Windows = append(q.Windows, QuotaWindow{Group: group, Minutes: minutes,
			Remaining: percent(w.Utilization, 1, true), ResetsAt: resetTime(w.ResetsAt)})
	}
	add(300, "", r.Limits.FiveHour)
	add(10080, "", r.Limits.SevenDay)
	add(10080, "Opus", r.Limits.Opus)
	add(10080, "Sonnet", r.Limits.Sonnet)
	for i, w := range r.Limits.Scoped {
		add(10080, groupName(w.DisplayName, i), w)
	}
	for i, row := range r.Limits.Rows {
		w := claudeQuotaWindow{Utilization: row.Percent, ResetsAt: row.ResetsAt}
		switch row.Kind {
		case "session":
			add(300, "", w)
		case "weekly_all":
			add(10080, "", w)
		case "weekly_scoped":
			add(10080, groupName(row.Scope.Model.Name, i), w)
		}
	}
	return q
}

type agyBucket struct {
	Window    string          `json:"window"`
	Remaining *float64        `json:"remaining_fraction"`
	Count     *int64          `json:"remaining_count"`
	ResetTime json.RawMessage `json:"reset_time"`
}

type agyLimits struct {
	Status   string
	NumTurns int `json:"num_turns"`
	Command  struct {
		Data struct {
			Buckets []agyBucket
			Groups  []struct {
				Name    string
				Buckets []agyBucket
			}
		}
	}
}

func windowMinutes(s string) int {
	switch s {
	case "daily", "1d":
		return 1440
	case "weekly", "7d":
		return 10080
	}
	if d, err := time.ParseDuration(s); err == nil && d > 0 && d%time.Minute == 0 {
		return int(d / time.Minute)
	}
	return 0
}

func (r agyLimits) quota() Quota {
	q := Quota{Status: "ok"}
	if r.Status != "SUCCESS" || r.NumTurns != 0 {
		q.Status = "failed"
		return q
	}
	add := func(group string, buckets []agyBucket) {
		for _, b := range buckets {
			q.Windows = append(q.Windows, QuotaWindow{Group: group, Minutes: windowMinutes(b.Window),
				Remaining: percent(b.Remaining, 100, false), Count: b.Count, ResetsAt: resetTime(b.ResetTime)})
		}
	}
	add("", r.Command.Data.Buckets)
	for i, group := range r.Command.Data.Groups {
		add(groupName(group.Name, i), group.Buckets)
	}
	return q
}
