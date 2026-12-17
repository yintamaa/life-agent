package roles

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	Worker   = "worker"
	Reviewer = "reviewer"
)

type Role struct {
	ID, Name, Kind, Agent, Notes string
}

type Request struct {
	Agent, ReviewOf, Specialty string
}

func (role Role) Assign(request Request) (Role, error) {
	if role.ID == "" || role.Agent == "" || (role.Kind != Worker && role.Kind != Reviewer) || (request.Agent != "" && request.Agent != role.Agent) {
		return Role{}, errors.New("角色不可用或与执行预设不匹配，请检查小刺团队名单")
	}
	if (role.Kind == Reviewer) != (request.ReviewOf != "") {
		return Role{}, errors.New("只有复核角色可以且必须指定 review_of")
	}
	specialty := strings.TrimSpace(request.Specialty)
	if specialty != "" {
		if role.Kind != Worker || utf8.RuneCountInString(specialty) > 24 || strings.ContainsAny(specialty, "\r\n") {
			return Role{}, errors.New("临时分工只适用于执行角色，specialty 限 24 字单行")
		}
		role.Name += " · " + specialty
		role.Notes += "\n本便签临时分工：" + specialty + "。仅在原职责和权限内执行。"
	}
	return role, nil
}

type Scope struct {
	Node, Workspace string
}

type Member struct {
	Kind  string
	Scope Scope
}

func Ready(available []Member, limit int) bool {
	if limit < 2 {
		return false
	}
	workers := make(map[Scope]bool)
	for _, member := range available {
		if member.Kind == Worker {
			workers[member.Scope] = true
		}
	}
	for _, member := range available {
		if member.Kind == Reviewer && workers[member.Scope] {
			return true
		}
	}
	return false
}

func (request Request) CheckCapacity(open, limit int, requireReview bool) error {
	if open >= limit {
		return fmt.Errorf("已经有 %d 张没关的便签，达到上限，先验收或取消一些", open)
	}
	if requireReview && request.ReviewOf == "" && open+1 >= limit {
		return errors.New("需为独立复核保留最后一个名额，请先复核并验收")
	}
	return nil
}
