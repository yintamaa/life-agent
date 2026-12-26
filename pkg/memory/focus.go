package memory

import (
	"regexp"
	"strings"
)

// Keep the question out of receipts. A scene narrows background suggestions
// only. Explicit references, workspace bindings and ordinary response styles
// keep their original semantics.
type focus uint8

const (
	delivery focus = 1 << iota
	product
	allFocus = delivery | product
)

var (
	aboutMemory   = regexp.MustCompile(`(?i)偏好|习惯|对我的了解|了解我|我(平常|平时|喜欢|不喜欢|的喜好)|记(得|过|住|忆)|忘记|按我的|what (do you know|do you remember) about me|my (preferences?|habits?)`)
	aboutDelivery = regexp.MustCompile(`(?i)交付|进度|进展|[周日月]报|汇报|报告|同步(?:一下)?(?:进度|进展|结果|工作)|总结|完成|做完|改完|弄好|搞定|好了[没吗么]|上线|验收|实测|测试|补测|待测|测完|验过|联调|验证(?:结果|情况|范围)|修好了|部署|发布|发版|合入|版本|[能可]用|能不能用|到哪了|\b(status|progress|deliver(y|ed)?|release|report|rollout)\b`)
	aboutProduct  = regexp.MustCompile(`(?i)产品|工作台|交互|界面|页面|设计|用户|操作|按钮|入口|菜单|导航|易用|上手|体验|好看|好用|弹窗|配对|第一次用|新手|\b(ui|ux|product|design|usability|onboarding)\b`)
	deliveryPref  = regexp.MustCompile(`^(?:项目进[展度]|交付|汇报|每?[周日月]报|进[展度]汇报|工作汇报|发布报告|验收报告)`)
	productPref   = regexp.MustCompile(`^(?:(?:讨论|设计|做|评审|看)?产品(?:体验|设计|交互|时|的时候|评审)|界面设计|交互设计|用户体验|工作台(?:的)?(?:标题|左上角|列表|导航|详情|只显示|显示))`)
)

func questionFocus(text string) focus {
	if strings.TrimSpace(text) == "" || aboutMemory.MatchString(text) {
		return allFocus
	}
	var f focus
	if aboutDelivery.MatchString(text) {
		f |= delivery
	}
	if aboutProduct.MatchString(text) {
		f |= product
	}
	return f
}

func preferenceFocus(h Hit) focus {
	if h.Kind != "偏好" || h.Project != "" || h.State != "active" {
		return 0
	}
	var f focus
	for _, field := range []string{h.Title, h.Body} {
		s := unprefix(field)
		if deliveryPref.MatchString(s) {
			f |= delivery
		}
		if productPref.MatchString(s) {
			f |= product
		}
	}
	return f
}

// Match reasons are coarse, non-sensitive labels. They never authorize an
// action, change the scope or assert that a model adopted the suggestion.
func (q Query) reason(h Hit) (string, bool) {
	switch {
	case h.Project != "":
		return "project", true
	case h.Relevant:
		return "match", true
	}
	f := preferenceFocus(h)
	switch {
	case f == 0 || q.focus == allFocus:
		return "default", true
	case f&q.focus&delivery != 0:
		return "delivery", true
	case f&q.focus&product != 0:
		return "product", true
	default:
		return "", false
	}
}
