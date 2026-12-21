package goal

import (
	"errors"
	"strings"
)

type Policy struct {
	Routine string `yaml:"routine" json:"routine,omitempty"`
	Complex string `yaml:"complex" json:"complex,omitempty"`
}

type Assignment struct {
	ID       string `json:"id"`
	TaskID   string `json:"task_id"`
	Title    string `json:"title"`
	Role     string `json:"role"`
	ReviewOf string `json:"review_of,omitempty"`
	Model    string `json:"model,omitempty"`
	Tier     string `json:"tier"`
	Reason   string `json:"reason,omitempty"`
	Reworks  int    `json:"reworks,omitempty"`
	Outcome  string `json:"outcome,omitempty"`
	Tokens   int64  `json:"tokens,omitempty"`
}

func (policy Policy) Select(tier, reason string, review bool) (Assignment, error) {
	route := Assignment{Tier: tier, Reason: strings.TrimSpace(reason)}
	if review {
		route.Tier, route.Reason = "complex", "独立核对交付证据"
	}
	switch route.Tier {
	case "", "standard":
		route.Tier = "standard"
	case "routine":
		route.Model = policy.Routine
	case "complex":
		route.Model = policy.Complex
	default:
		return Assignment{}, errors.New("tier 仅允许 routine、standard 或 complex")
	}
	if route.Tier != "standard" && route.Reason == "" {
		return Assignment{}, errors.New("指定任务难度时请填写 route_reason")
	}
	return route, nil
}
