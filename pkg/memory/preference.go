package memory

import "regexp"

// Only complete, bounded choices can relax the leading-cue or question
// filters. "能不能用" alone is a question; in "汇报先说能不能用" it
// describes the desired order. Preserve the actual words in the receipt.
var (
	reportOrder   = regexp.MustCompile(`^(周报|日报|月报|报告|汇报|总结|回复|回答|答复|输出|交付)?(?:时|的时候)?(?:请|都)?(?:先|优先)(?:说|讲|给|写|告诉我|说明|交代)(能不能用|能否使用|能否用|是否可用|可用状态|实际可用性|结论|结果|风险|进展)$`)
	displayChoice = regexp.MustCompile(`^(工作台|项目|设备|电脑|会话)(?:的)?(左上角|标题栏?|详情|列表|菜单|导航栏?)?(?:中|里)?(?:都|请)?(?:只|仅|默认)?(?:显示|展示|用|使用|改用|改成|换成)(短名称|完整名称|短名|全名|简称|全称|别名|备注名)$`)
	// Publishing or deploying something is an action, even if requested
	// repeatedly. Keep descriptive uses like "发布说明用中文" eligible.
	externalAction = regexp.MustCompile(`(?:直接|自动|自行|代我|替我|帮我|马上|立即)(?:发版|上线|发布|部署)|(?:发版|上线|发布|部署)(?:$|到|至|所有|全部|新?版本|安装包|应用|网站|代码|一下|吧)`)
	subjectFirst   = regexp.MustCompile(`^((?:工作台|项目|设备|电脑|会话)(?:的)?(?:左上角|标题栏?|详情|列表|菜单|导航栏?)?|周报|日报|月报|报告|汇报|总结|回复|回答|答复|输出|交付)(?:以后|今后|往后|每次)(.+)$`)
)

// A field that names a location is a separate choice. Never merge a title
// and a detail view just because both describe names.
func fixedChoice(s string) (Style, bool) {
	if m := displayChoice.FindStringSubmatch(s); m != nil {
		slot := m[1] + m[2] + "/display"
		return Style{slot, m[1] + m[2] + "显示" + m[3]}, true
	}
	if m := reportOrder.FindStringSubmatch(s); m != nil {
		subject, what := m[1], m[2]
		switch subject {
		case "", "回答", "答复":
			subject = "回复"
		}
		switch what {
		case "能不能用", "能否使用", "能否用", "是否可用", "实际可用性":
			what = "可用状态"
		}
		return Style{subject + "/order", subject + "先说" + what}, true
	}
	if m := tableFormat.FindStringSubmatch(s); m != nil {
		return Style{slotFor(s), s}, true
	}
	return Style{}, false
}

func declaredChoice(text string) (Style, bool) {
	plain := clean(projectCue.ReplaceAllString(text, ""))
	if recurring.MatchString(text) || recurring.MatchString(plain) {
		return fixedChoice(compact(unprefix(text)))
	}
	// Accept subject-first declarations only for known complete formats.
	// Moving a durability cue in arbitrary text could turn a report into a rule.
	if m := subjectFirst.FindStringSubmatch(compact(plain)); m != nil {
		return fixedChoice(m[1] + m[2])
	}
	return Style{}, false
}
