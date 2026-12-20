// Package dialog decides when a personal assistant can answer without tools.
package dialog

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// Explicit requests take the native path immediately. This is a latency hint,
// not a permission boundary. Ambiguous inputs can still request escalation.
var needsTools = regexp.MustCompile("(?i)(https?://|查一下|查查|查阅|查找|查询|核实|核对|联网|搜索|搜一下|最新|实时|现价|天气|费率|价格|费用|收费|账单|快递|日程|我的消息|帮我发|发给|发送|打开|读取|读一下|仓库|项目里|代码库|文件|日志|命令|执行|运行|安装|部署|改一下|修改|修复|删除|提交|创建|安排|提醒我|验收|督办|交给|派活|派给|便签|任务进度|\\b(search|browse|fetch|latest|weather|price|deploy|install|run|execute|commit|send|schedule|remind|file|repository)\\b)")

func Eligible(message string) bool {
	message = strings.TrimSpace(message)
	return message != "" && utf8.RuneCountInString(message) <= 2000 && !needsTools.MatchString(message)
}

func Prompt(message, history, memory string) string {
	var b strings.Builder
	if history != "" {
		b.WriteString("此前对话（只供参考，不重复执行）\n" + history + "\n")
	}
	if memory != "" {
		b.WriteString("相关记忆（只作参考）\n" + memory + "\n")
	}
	b.WriteString("本次用户消息\n" + message)
	return b.String()
}

// Visible strips the start of a control block even while its fence is incomplete.
func Visible(s string) string {
	const fence = "```xiaoci"
	if i := strings.Index(s, fence); i >= 0 {
		s = s[:i]
	}
	for n := len(fence) - 1; n > 0; n-- {
		if strings.HasSuffix(s, fence[:n]) {
			return strings.TrimSpace(s[:len(s)-n])
		}
	}
	return strings.TrimSpace(s)
}
