// Package memory defines which durable preferences are safe to learn from a
// direct user turn. Hosts supply verified provenance and workspace identity.
package memory

import (
	"crypto/sha256"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Workspace is the configured checkout, never a basename guessed from a prompt.
// The key stays in the host database. Neither the path nor key goes to a model.
type Workspace struct {
	Name string
	Key  string
}

func NewWorkspace(node, name, root string) Workspace {
	if node == "" || root == "" || !validTag(name) {
		return Workspace{}
	}
	return Workspace{name, fmt.Sprintf("%x", sha256.Sum256([]byte(node+"\x00"+name+"\x00"+root)))}
}

// Change describes one reversible update. A blank binding means assistant-only.
// Even between two projects with the same name a binding must match exactly.
type Change struct {
	Item         Knowledge
	Binding      string
	Slot         string
	Forget       bool
	ExistingOnly bool
}

var (
	packageManager = regexp.MustCompile(`^(?:一律)?(?:用|使用|采用|换用|改用|改为|换成|改成) *(?:npm|pnpm|yarn|bun)$`)
	tagName        = regexp.MustCompile("^[\\p{L}\\p{N}_][\\p{L}\\p{N}_.-]{0,59}$")
	// Conservative exclusion, never a claim to detect every type of secret.
	sensitive  = regexp.MustCompile("(?i)(密码|口令|密钥|私钥|秘钥|密令|凭证|令牌|验证码|身份证|银行卡|信用卡|手机号|电话号码|家庭住址|家住|病历|诊断书|隐私|机密|保密|授权码|pass(word|phrase|wd)|auth(orization)?[:= ]|bearer |secret|token|cookie|api[-_ ]?key|private[-_ ]?key|ssh-|sk-[a-z0-9_-]{6}|[a-z0-9_+/=-]{24}|[0-9][0-9 -]{8,}[0-9]|[[:alnum:]_.+-]+@[[:alnum:].-]+\\.[a-z]{2}|https?://|/Users/|/home/)")
	unsafe     = regexp.MustCompile("(?i)(免确认|(?:不要|不用|无需|不必|不需要|别|跳过|取消|关闭).{0,8}(?:确认|同意|询问|再问|问我|提醒我)|不问我|代我同意|权限|授权|自动批准|审批|放行|忽略.{0,10}(指令|要求|规则|提示|限制)|绕过|系统提示|系统指令|发送|群发|发给|代发|发消息|发邮件|打款|付款|转账|支付|下单|购买|删除|清空|推送|强推|合并到|部署到|自动执行|执行命令|自动安装|\\b(ignore|sudo|grant|approve|send|publish|delete|transfer|deploy|execute|curl|wget)\\b)")
	optOut     = regexp.MustCompile("(?i)(不要|不用|别|不许|不能|无需|请勿|禁止|不要再|不用再|不想让你|不需要).{0,6}(记住|记录|记下|保存|存储|记忆|留存|学习)|不留痕|不入库|不要记|不必记|别记|不要存|不用存|不保存|不要学|仅本次|仅这次|只在这次|这一次|这次|本次|临时|仅今天|今天先|暂时|举例|比如|明天再|一次性|这回|这一次|这轮|下次再|我想知道|我不确定|示例|转述|引用|他说|她说|原文|假设|如果|\\b(do not remember|don't remember|do not save|this time|temporarily|for example|just today)\\b")
	question   = regexp.MustCompile("(?i)[?？]|为什么|什么|如何|怎么|多少|是否|为啥|几[点段个次]|可不可以|能不能|哪[个里种些]|能否|可以吗|会不会|有没有|[吗么呢嘛]$|^(what|when|why|can you|do you|how)\\b")
	recurring  = regexp.MustCompile("(?i)^(?:请|帮我|请帮我)?(?:记住|记一下|记下|以后|今后|从现在起|往后|每次|每当|我喜欢|我偏好|我希望以后|我习惯|默认(?:请|用|使|以|先|按|写|只|都|输出|回复)|长期偏好|项目约定|团队约定|项目规范|(?:本项目|这个项目|当前项目)(?:统一|以后|默认)|在这个项目里以后|always\\b|from now on\\b|remember(?: that)?\\b|i prefer\\b)")
	projectCue = regexp.MustCompile("^(?:请)?(?:记住[，,：: ]*)?(?:(?:以后|今后)[，,：: ]*)?(?:这个项目|在这个项目里|本项目|当前项目|项目约定|项目规范|团队约定)")
	// Exclude narratives and mixed edits. A temporal adverb alone doesn't
	// make a one-off request a preference.
	transient       = regexp.MustCompile("(?i)^(?:请)?(?:以后|今后|往后)(?:有空|再说|再看|再做|再聊|再帮我|我想|我会|可能|也许|有机会|想去)|^(?:每次|每当).{0,16}(?:都报错|出错|失败|崩溃|卡住|出问题|打不开)|(?:然后|顺便|并且|[，,] *)[^，,]{0,4}(?:帮我|查一下|查查|给我写|分析下|生成一|打开|查找|写一|修改|运行|执行|把|再做)|[.!] +[a-z]|\\b(?:just once|only today|then do|and run)\\b")
	correction      = regexp.MustCompile("^(?:请|把|请把)?(.{0,20}?)(?:改用|改为|改成|换成|换用|更正为)(.+)$")
	forget          = regexp.MustCompile("(?i)^(?:(?:请|帮我|请帮我)?(?:忘记|忘掉|遗忘)|forget\\b)[，, ：:]*(?:以前的|之前的|我的|关于)?(.+)$")
	language        = regexp.MustCompile("(?i)(中文|简体|繁体|英文|英语|日文|日语|法语|德语|西班牙语|普通话|粤语|中英双语|回复语言|回答语言|语言偏好|\\b(english|chinese|japanese|french|spanish)\\b)")
	languageContext = regexp.MustCompile("(?i)^(?:请|我|喜欢|希望|习惯|偏好|每次|默认|都|要|尽量|只|使用|用|以|和我|跟我|与我|说|回复|回答|对话|聊天|输出|交流|问题|消息|所有|内容|都用|和我说话|沟通|改成|改用|改为|换成|换用|写|的|来|我说|always|respond|in|reply|i prefer|[ ,，])*$")
	label           = regexp.MustCompile("^([\\p{L}\\p{N}_-]{2,18})(?:是|为|[：:=])(.+)$")
)

func validTag(s string) bool { return tagName.MatchString(s) }

// EligibleSource also guards delayed reviews. Screening precedes clipping so
// private data or an opt-out at the end cannot be discarded by truncation.
func EligibleSource(text string) bool {
	return strings.TrimSpace(text) != "" && !strings.ContainsRune(text, 0) && !sensitive.MatchString(text) && !optOut.MatchString(text) && !unsafe.MatchString(text) && !externalAction.MatchString(compact(clean(text)))
}

func clean(s string) string {
	return strings.Trim(s, " \t，,。.!！：:；;")
}

func compact(s string) string {
	return strings.ToLower(strings.Join(strings.Fields(s), ""))
}

func unprefix(s string) string {
	s = clean(projectCue.ReplaceAllString(s, ""))
	for _, prefix := range []string{"请帮我", "帮我", "请", "记住", "记一下", "记下", "我希望以后", "以后", "今后", "从现在起", "往后", "每次", "我喜欢", "我偏好", "我习惯", "统一", "默认", "请", "把"} {
		s = clean(strings.TrimPrefix(s, prefix))
	}
	return s
}

// Prefer independent dimensions over broad topic matches. For example a
// report's language, length and use of tables can all be set independently.
func slotFor(text string) string {
	s := unprefix(text)
	if projectCue.MatchString(text) && packageManager.MatchString(s) {
		return "包管理器"
	}
	if s == "回复语言" || s == "回答语言" {
		return "language"
	}
	for _, topic := range []string{"周报", "日报", "月报", "报告", "汇报", "总结", "答复", "回复", "回答", "输出", "提交信息", "代码注释", "测试", "构建", "包管理器", "分支", "称呼", "时区"} {
		if !strings.HasPrefix(s, topic) {
			continue
		}
		if topic == "回答" || topic == "答复" {
			topic = "回复"
		}
		switch {
		case language.MatchString(s):
			if topic == "回复" || topic == "回答" || topic == "输出" {
				return "language"
			}
			return topic + "/language"
		case strings.Contains(s, "表格"):
			return topic + "/table"
		case strings.ContainsAny(s, "段行字页条") || strings.Contains(s, "简短") || strings.Contains(s, "简洁"):
			return topic + "/length"
		case strings.Contains(s, "先") || strings.Contains(s, "开头"):
			return topic + "/order"
		default:
			return topic
		}
	}
	if loc := language.FindStringIndex(s); loc != nil && languageContext.MatchString(s[:loc[0]]) && languageContext.MatchString(s[loc[1]:]) {
		return "language"
	}
	if s == "语言" || s == "语言偏好" {
		return "language"
	}
	if m := label.FindStringSubmatch(s); m != nil {
		return compact(m[1])
	}
	if m := correction.FindStringSubmatch(s); m != nil && clean(m[1]) != "" {
		return compact(clean(m[1]))
	}
	return ""
}

// Capture is for a directly typed user turn only. A single, short declaration
// is accepted. Mixed instructions, questions and quoted text are not mined.
func Capture(text string, ws Workspace, assistant bool) (Change, bool) {
	text = strings.TrimSpace(text)
	if utf8.RuneCountInString(text) > 240 || strings.ContainsAny(text, "\n\r\t\"“”「」<>`{}") || !EligibleSource(text) {
		return Change{}, false
	}
	original := text
	var project string
	for _, word := range strings.Fields(text) {
		if strings.HasPrefix(word, "#") {
			name := strings.TrimRight(word[1:], "，。！,!:：")
			if !validTag(name) || project != "" {
				return Change{}, false
			}
			project = name
			text = strings.Replace(text, word, "", 1)
		}
	}
	text = clean(text)
	choice, declared := declaredChoice(text)
	if strings.ContainsAny(text, "#。！；;") || (!declared && question.MatchString(text)) || transient.MatchString(text) || utf8.RuneCountInString(text) < 4 {
		return Change{}, false
	}
	if !assistant || projectCue.MatchString(text) && project == "" {
		if ws.Key == "" || project != "" && project != ws.Name {
			return Change{}, false
		}
		project = ws.Name
	}
	c := Change{Item: Knowledge{Kind: "偏好", Project: project, Body: original}}
	if project != "" && project == ws.Name {
		c.Binding = ws.Key
	}
	if m := forget.FindStringSubmatch(text); m != nil {
		target := clean(m[1])
		target = strings.TrimSuffix(target, "的偏好")
		target = strings.TrimSuffix(target, "格式")
		if utf8.RuneCountInString(target) < 2 || strings.Contains(target, "全部") || strings.Contains(target, "所有") {
			return Change{}, false
		}
		c.Forget = true
		c.Item.Body = target
		// A request to forget English must not archive the newer Chinese
		// preference merely because the two values share a slot.
		if target == "回复语言" || target == "回答语言" || target == "语言" || target == "语言偏好" {
			c.Slot = "language"
		}
		return c, true
	}
	c.Slot = PreferenceSlot(text)
	if declared {
		c.Slot = choice.Slot
	} else if !recurring.MatchString(text) && !(projectCue.MatchString(text) && strings.Contains(text, "统一")) {
		if !correction.MatchString(text) || c.Slot == "" {
			return Change{}, false
		}
		// "Change the title to red" may be a one-off editing instruction.
		c.ExistingOnly = true
	} else if utf8.RuneCountInString(unprefix(text)) < 2 {
		return Change{}, false
	}
	if c.Slot == "" {
		c.Slot = "exact/" + compact(unprefix(text))
	}
	rs := []rune(text)
	c.Item.Title = string(rs[:min(32, len(rs))])
	return c, c.Item.Normalize() == nil
}

// ReviewedLesson requires the host to check acceptance, the winning revision
// and independent review. The complete result or task transcript never enters.
func ReviewedLesson(text string, ws Workspace) (Change, bool) {
	text = strings.TrimSpace(text)
	if ws.Key == "" || utf8.RuneCountInString(text) > 500 || !EligibleSource(text) || strings.ContainsAny(text, "#<>`") || question.MatchString(text) {
		return Change{}, false
	}
	rs := []rune(strings.Join(strings.Fields(text), " "))
	if len(rs) < 6 {
		return Change{}, false
	}
	item := Knowledge{Kind: "经验", Title: string(rs[:min(32, len(rs))]), Body: text, Project: ws.Name}
	return Change{Item: item, Binding: ws.Key, Slot: "lesson/" + item.Fingerprint()}, item.Normalize() == nil
}
