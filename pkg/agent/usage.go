package agent

import "encoding/json"

type TokenUsage struct {
	Input      int64 `json:"input_tokens"`
	Output     int64 `json:"output_tokens"`
	CacheRead  int64 `json:"cached_input_tokens"`
	CacheWrite int64 `json:"cache_write_input_tokens"`
}

func (usage *TokenUsage) Add(other TokenUsage) {
	usage.Input += other.Input
	usage.Output += other.Output
	usage.CacheRead += other.CacheRead
	usage.CacheWrite += other.CacheWrite
}

func (usage TokenUsage) Total() int64 {
	return usage.Input + usage.Output
}

func tokens(input, output *int64, read, write int64, exclusive bool) *TokenUsage {
	const limit = 1<<53 - 1
	if input == nil || output == nil || *input < 0 || *output < 0 || read < 0 || write < 0 ||
		*input > limit || *output > limit || read > limit || write > limit {
		return nil
	}
	usage := TokenUsage{Input: *input, Output: *output, CacheRead: read, CacheWrite: write}
	if exclusive {
		usage.Input += read + write
	}
	if read+write > usage.Input || usage.Total() > limit {
		return nil
	}
	return &usage
}

func ParseTokenUsage(raw []byte) *TokenUsage {
	var counts struct {
		Input      *int64 `json:"input_tokens"`
		Output     *int64 `json:"output_tokens"`
		CacheRead  int64  `json:"cached_input_tokens"`
		CacheWrite int64  `json:"cache_write_input_tokens"`
	}
	if json.Unmarshal(raw, &counts) != nil {
		return nil
	}
	return tokens(counts.Input, counts.Output, counts.CacheRead, counts.CacheWrite, false)
}

func uncachedUsage(raw []byte) *TokenUsage {
	var counts struct {
		Input       *int64 `json:"input_tokens"`
		Output      *int64 `json:"output_tokens"`
		CacheRead   int64  `json:"cache_read_input_tokens"`
		CacheWrite  int64  `json:"cache_creation_input_tokens"`
		ReadTokens  int64  `json:"cache_read_tokens"`
		WriteTokens int64  `json:"cache_write_tokens"`
	}
	if json.Unmarshal(raw, &counts) != nil {
		return nil
	}
	return tokens(counts.Input, counts.Output, max(counts.CacheRead, counts.ReadTokens), max(counts.CacheWrite, counts.WriteTokens), true)
}

type nativeCounts struct {
	InputTokens, OutputTokens                *int64
	CachedInputTokens, CacheWriteInputTokens int64
	CacheCreationTokens, TotalTokens         int64
}

func (counts nativeCounts) usage() *TokenUsage {
	return tokens(counts.InputTokens, counts.OutputTokens, counts.CachedInputTokens,
		max(counts.CacheWriteInputTokens, counts.CacheCreationTokens), false)
}

type codexMeter struct {
	firstInput int64
	lastTotal  int64
	usage      *TokenUsage
}

func (meter *codexMeter) observe(raw json.RawMessage, active bool) {
	var update struct{ Total, Last nativeCounts }
	if json.Unmarshal(raw, &update) != nil {
		return
	}
	if !active {
		if meter.usage == nil {
			meter.lastTotal = max(meter.lastTotal, update.Total.TotalTokens)
		}
		return
	}
	if update.Total.TotalTokens > 0 && update.Total.TotalTokens <= meter.lastTotal {
		return
	}
	if meter.firstInput == 0 && update.Last.InputTokens != nil {
		meter.firstInput = *update.Last.InputTokens
	}
	if update.Total.TotalTokens <= 0 {
		return
	}
	meter.lastTotal = update.Total.TotalTokens
	if usage := update.Last.usage(); usage != nil {
		if meter.usage == nil {
			meter.usage = usage
		} else {
			meter.usage.Add(*usage)
		}
	}
}
