package agent

import (
	"encoding/json"
	"time"
)

type UsageRecord struct {
	Runtime string
	Model   string
	Tokens  *TokenUsage
	CostUSD *float64
}

func ReadUsage(payload []byte, runtime string) UsageRecord {
	var result struct {
		Runtime      string
		Model        string
		Usage        json.RawMessage
		Input        string
		CostUSD      *float64 `json:"cost_usd"`
		CostReported bool     `json:"cost_reported"`
	}
	if json.Unmarshal(payload, &result) != nil {
		return UsageRecord{Runtime: runtime}
	}
	if result.Runtime != "" {
		runtime = result.Runtime
	}
	record := UsageRecord{Runtime: runtime, Model: result.Model}
	if len(result.Usage) != 0 {
		record.Tokens = ParseTokenUsage(result.Usage)
	} else if result.Runtime == "" && result.Input != "" {
		record.Tokens = ParseTokenUsage([]byte(result.Input))
	}
	if result.CostUSD != nil && *result.CostUSD >= 0 {
		record.CostUSD = result.CostUSD
	} else if result.CostUSD == nil && result.CostReported {
		record.CostUSD = new(float64)
	}
	return record
}

type UsageGroup struct {
	Day       string `json:"day"`
	Hour      int    `json:"hour"`
	Runtime   string `json:"runtime"`
	Model     string `json:"model"`
	Node      string `json:"node"`
	Workspace string `json:"workspace"`
}

type UsageBucket struct {
	UsageGroup
	TokenUsage
	Records  int     `json:"records"`
	Reported int     `json:"reported"`
	Priced   int     `json:"priced"`
	CostUSD  float64 `json:"cost_usd"`
}

type UsageReport struct {
	AsOf  time.Time     `json:"as_of"`
	Days  []string      `json:"days"`
	Rows  []UsageBucket `json:"rows"`
	since time.Time
	index map[UsageGroup]int
}

func NewUsageReport(now time.Time) *UsageReport {
	since := time.Date(now.Year(), now.Month(), now.Day()-29, 0, 0, 0, 0, now.Location())
	report := &UsageReport{AsOf: now, since: since, Rows: []UsageBucket{}, index: make(map[UsageGroup]int)}
	for day := since; !day.After(now); day = day.AddDate(0, 0, 1) {
		report.Days = append(report.Days, day.Format(time.DateOnly))
	}
	return report
}

func (report *UsageReport) Since() time.Time { return report.since }

func (report *UsageReport) Add(at time.Time, node, workspace string, record UsageRecord) {
	if at.Before(report.since) || at.After(report.AsOf) {
		return
	}
	local := at.In(report.AsOf.Location())
	group := UsageGroup{Day: local.Format(time.DateOnly), Hour: local.Hour(), Node: node, Workspace: workspace,
		Runtime: record.Runtime, Model: record.Model}
	index, ok := report.index[group]
	if !ok {
		index = len(report.Rows)
		report.index[group] = index
		report.Rows = append(report.Rows, UsageBucket{UsageGroup: group})
	}
	row := &report.Rows[index]
	row.Records++
	if record.Tokens != nil {
		row.Reported++
		row.TokenUsage.Add(*record.Tokens)
	}
	if record.CostUSD != nil {
		row.Priced++
		row.CostUSD += *record.CostUSD
	}
}
