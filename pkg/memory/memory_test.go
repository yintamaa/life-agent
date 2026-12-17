package memory

import (
	"strings"
	"testing"
)

func TestScopeAndPassages(t *testing.T) {
	query := Plan("#项目， 方案 解决方法")
	if len(query.Trigrams) != 2 || query.Trigrams[0] != "解决方" || !query.Pairs[0].IncludeBody || query.Pairs[1].IncludeBody {
		t.Fatal(query)
	}
	hit := Hit{Knowledge: Knowledge{State: "linked", Project: "项目", Source: "出处", Body: strings.Repeat("长", 700)}, Passage: "匹配片段"}
	hits := []Hit{hit, hit, {Knowledge: Knowledge{State: "pending", Body: "待确认"}}}
	if Plan("项目").Format(hits) != "" {
		t.Fatal("unscoped recall")
	}
	text := query.Format(hits)
	if strings.Count(text, "匹配片段") != 1 || !strings.Contains(text, "未核实的外部资料") || !strings.Contains(text, "出处") || strings.Contains(text, "待确认") {
		t.Fatal(text)
	}
}

func TestReview(t *testing.T) {
	entry := Knowledge{Kind: "偏好", Body: "这次用英文"}
	if _, ok := entry.ReviewCandidate(); ok {
		t.Fatal("implicit preference")
	}
	entry.Body = " 默认用中文 "
	candidate, ok := entry.ReviewCandidate()
	if !ok || candidate.Title != "默认用中文" || candidate.Fingerprint() != (Knowledge{Kind: entry.Kind, Body: candidate.Title}).Fingerprint() {
		t.Fatal(candidate)
	}
}
