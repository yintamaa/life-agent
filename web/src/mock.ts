import type {
  AgentPreset,
  Approval, AssistantState, Conversation, Counts, CreateTaskReq, Message, Note, NodeStatus, OutsideSession, SearchHit, Source, Task, TaskEvent, TaskEventPayload, TaskEventType, View, Template, TemplateSpec, WorkflowRun, MessageRuleSpec, MessageRule,
} from "./types";

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

export const mockSources: Source[] = [
  { id: "telegram", platform: "telegram", name: "Telegram", state: "ok", last_sync_at: ago(0.1), error: "" },
  { id: "slack", platform: "slack", name: "Slack", state: "ok", last_sync_at: ago(0.5), error: "" },
  { id: "wechat", platform: "wechat", name: "微信", state: "ok", last_sync_at: ago(0.05), error: "" },
  { id: "feishu", platform: "feishu", name: "飞书", state: "ok", last_sync_at: ago(0.15), error: "" },
  { id: "qq", platform: "qq", name: "QQ", state: "connecting", last_sync_at: ago(3), error: "" },
  { id: "mail:personal", platform: "mail", name: "个人邮箱", state: "ok", last_sync_at: ago(0.8), error: "" },
  { id: "mail:work", platform: "mail", name: "工作邮箱", state: "error", last_sync_at: ago(42), error: "IMAP 登录失败：授权码已过期，请在配置中更新 password_env" },
];

type Seed = Omit<Conversation, "id" | "can_send"> & { msgs: Array<[string, boolean, string, number, Partial<Message>?]> };

const seeds: Seed[] = [
  {
    source: "feishu", platform: "feishu", kind: "group", title: "存储产品周会", avatar: "",
    last_message_at: ago(2), last_preview: "@你 周四评审前能把计量方案的风险项补一下吗", last_sender: "孟子楠",
    unread: 3, mentions: 1, needs_attention: true, is_alert: false,
    msgs: [
      ["田树刚", false, "本周议程已更新到文档，大家会前看一下", 95],
      ["我", true, "收到，我这边 AK 轮转的进度会前同步", 80],
      ["孟子楠", false, "计量异动那块客户又问了一次，能不能给个预计时间", 12],
      ["孟子楠", false, "@你 周四评审前能把计量方案的风险项补一下吗", 2, { mentions_me: true }],
    ],
  },
  {
    source: "wechat", platform: "wechat", kind: "p2p", title: "妈妈", avatar: "",
    last_message_at: ago(6), last_preview: "周末回来吃饭吗？你爸买了鱼", last_sender: "妈妈",
    unread: 2, mentions: 0, needs_attention: true, is_alert: false,
    msgs: [
      ["妈妈", false, "降温了，记得穿厚点", 60 * 26],
      ["我", true, "知道啦", 60 * 25],
      ["妈妈", false, "[图片]", 8, { type: "image" }],
      ["妈妈", false, "周末回来吃饭吗？你爸买了鱼", 6],
    ],
  },
  {
    source: "feishu", platform: "feishu", kind: "group", title: "火山TOS-计量异动告警", avatar: "",
    last_message_at: ago(4), last_preview: "[P1] cn-beijing 计量延迟 > 15min，已持续 3 次", last_sender: "告警机器人",
    unread: 12, mentions: 0, needs_attention: false, is_alert: true,
    msgs: [
      ["告警机器人", false, "[P2] cn-shanghai 计量写入失败率 0.8%", 48, { type: "card" }],
      ["告警机器人", false, "[恢复] cn-shanghai 计量写入失败率 0.1%", 30, { type: "card" }],
      ["告警机器人", false, "[P1] cn-beijing 计量延迟 > 15min，已持续 3 次", 4, { type: "card" }],
    ],
  },
  {
    source: "mail:personal", platform: "mail", kind: "mail", title: "招商银行信用卡", avatar: "",
    last_message_at: ago(38), last_preview: "您的 11 月账单已出，本期应还 ¥3,482.16", last_sender: "招商银行",
    unread: 1, mentions: 0, needs_attention: true, is_alert: false,
    msgs: [
      ["招商银行", false, "尊敬的客户，您 11 月账单已出，本期应还 ¥3,482.16，最后还款日 12 月 5 日。", 38, { type: "mail", subject: "【账单】招商银行信用卡 11 月电子账单" }],
    ],
  },
  {
    source: "wechat", platform: "wechat", kind: "group", title: "周末徒步小分队", avatar: "",
    last_message_at: ago(55), last_preview: "周六 7:30 西二旗地铁站集合，带好雨衣", last_sender: "阿杰",
    unread: 28, mentions: 0, needs_attention: false, is_alert: false,
    msgs: [
      ["小林", false, "这周去香山还是凤凰岭？", 180],
      ["阿杰", false, "凤凰岭吧，人少一点", 170],
      ["我", true, "+1 凤凰岭", 160],
      ["阿杰", false, "周六 7:30 西二旗地铁站集合，带好雨衣", 55],
    ],
  },
  {
    source: "qq", platform: "qq", kind: "group", title: "大学同学群", avatar: "",
    last_message_at: ago(120), last_preview: "@全体成员 十周年聚会定在 12 月 20 号", last_sender: "班长",
    unread: 64, mentions: 1, needs_attention: true, is_alert: false,
    msgs: [
      ["老王", false, "今年还聚吗", 600],
      ["班长", false, "@全体成员 十周年聚会定在 12 月 20 号", 120, { mentions_me: true }],
    ],
  },
  {
    source: "feishu", platform: "feishu", kind: "p2p", title: "许志鹏", avatar: "",
    last_message_at: ago(60 * 3), last_preview: "好的，那我先按方案 B 提 MR", last_sender: "我",
    unread: 0, mentions: 0, needs_attention: false, is_alert: false,
    msgs: [
      ["许志鹏", false, "Increment 那个限流阈值你倾向哪个方案？", 60 * 3 + 20],
      ["我", true, "B 吧，回滚成本低", 60 * 3 + 10],
      ["许志鹏", false, "好的，那我先按方案 B 提 MR", 60 * 3],
    ],
  },
  {
    source: "mail:work", platform: "mail", kind: "mail", title: "GitHub", avatar: "",
    last_message_at: ago(60 * 26), last_preview: "[life-agent] New sign-in from Chrome on macOS", last_sender: "GitHub",
    unread: 0, mentions: 0, needs_attention: false, is_alert: false,
    msgs: [
      ["GitHub", false, "We noticed a new sign-in to your account from Chrome on macOS.", 60 * 26, { type: "mail", subject: "[GitHub] New sign-in to your account" }],
    ],
  },
  {
    source: "feishu", platform: "feishu", kind: "group", title: "严肃 Agent 交流群", avatar: "",
    last_message_at: ago(60 * 30), last_preview: "有人试过把 MCP server 挂到家里的 Mac mini 上吗", last_sender: "Rui",
    unread: 9, mentions: 0, needs_attention: false, is_alert: false,
    msgs: [["Rui", false, "有人试过把 MCP server 挂到家里的 Mac mini 上吗", 60 * 30]],
  },
  {
    source: "wechat", platform: "wechat", kind: "p2p", title: "顺丰速运", avatar: "",
    last_message_at: ago(60 * 50), last_preview: "您的快件已由前台代收", last_sender: "顺丰速运",
    unread: 0, mentions: 0, needs_attention: false, is_alert: false,
    msgs: [["顺丰速运", false, "您的快件已由前台代收", 60 * 50, { type: "link" }]],
  },
  {
    source: "telegram", platform: "telegram", kind: "p2p", title: "周末骑行", avatar: "",
    last_message_at: ago(5), last_preview: "周六九点在公园门口集合？", last_sender: "骑友",
    unread: 1, mentions: 0, needs_attention: true, is_alert: false,
    msgs: [["骑友", false, "周六九点在公园门口集合？", 5]],
  },
  {
    source: "slack", platform: "slack", kind: "group", title: "#design", avatar: "",
    last_message_at: ago(12), last_preview: "新版图标已更新", last_sender: "设计组",
    unread: 0, mentions: 0, needs_attention: false, is_alert: false,
    msgs: [["设计组", false, "新版图标已更新", 12]],
  },
];

const convs: Conversation[] = seeds.map((s, i) => {
  const { msgs: _m, ...rest } = s;
  void _m;
  return { ...rest, id: `${s.source}:c${i}`, can_send: ["feishu", "slack", "telegram", "discord"].includes(s.platform) };
});

const messages: Record<string, Message[]> = {};
seeds.forEach((s, i) => {
  const cid = convs[i].id;
  messages[cid] = s.msgs.map(([name, self, text, min, extra], j) => ({
    id: `${cid}:m${j}`, conversation_id: cid, sender_id: self ? "me" : name, sender_name: name,
    is_self: self, type: "text", text, subject: "", sent_at: ago(min), mentions_me: false, ...extra,
  }));
});

function match(c: Conversation, v: View): boolean {
  if (v === "alert") return c.is_alert;
  if (c.is_alert) return false;
  switch (v) {
    case "needs": return c.needs_attention;
    case "unread": return c.unread > 0;
    case "mention": return c.mentions > 0;
    case "p2p": return c.kind === "p2p";
    case "group": return c.kind === "group";
    default: return true;
  }
}

// ---------- agent orchestration mock ----------

// Sessions the user started themselves (a terminal, VS Code): read-only in the UI.
const mockOutside: OutsideSession[] = [
  {
    id: "claude:7c1e9a20-5b44-4d1a-9f0e-2d8c6f1b3a77", node: "mac-mini", runtime: "claude-code", session_id: "7c1e9a20-5b44-4d1a-9f0e-2d8c6f1b3a77",
    pid: 4821, title: "账单解析支持招行信用卡", cwd: "~/Project/life-agent", where: "终端", state: "working",
    activity: "改 bills.go", tool: "Edit", tool_input: "internal/bills/bills.go",
    last_text: "招行的账单邮件是 HTML 表格，我改成按列名取值。", started_at: ago(52), turn_at: ago(3.4), updated_at: ago(0.1),
  },
  {
    id: "codex:01a26489-37f7-7572-8274-22dcfa0e0c67", node: "mac-mini", runtime: "codex", session_id: "01a26489-37f7-7572-8274-22dcfa0e0c67",
    title: "Android 通知去重", cwd: "~/Project/life-agent/android", where: "VS Code", state: "needs",
    activity: "跑 ./gradlew testDebugUnitTest", tool: "shell", tool_input: "./gradlew testDebugUnitTest",
    started_at: ago(30), turn_at: ago(6), updated_at: ago(1.2),
  },
  {
    id: "claude:2b0d3f61-8e4c-4c38-a6b1-0f5e9d2c7a11", node: "mac-mini", runtime: "claude-code", session_id: "2b0d3f61-8e4c-4c38-a6b1-0f5e9d2c7a11",
    pid: 3310, title: "skill-hub 同步脚本", cwd: "~/project/skill-hub", where: "终端", state: "idle",
    last_text: "符号链接都重建好了，已推送到远端。", started_at: ago(240), updated_at: ago(38),
  },
  {
    id: "codex:abcd1234-1234", node: "mac-mini", runtime: "codex", session_id: "abcd1234-1234",
    title: "整理发布说明", cwd: "/tmp/example", where: "终端", state: "stopped",
    started_at: ago(320), updated_at: ago(300),
  },
  {
    id: "agy:11111111-2222-3333-4444-555555555555", node: "mac-mini", runtime: "agy",
    session_id: "11111111-2222-3333-4444-555555555555", title: "核对更新日志", cwd: "/tmp/example",
    where: "终端", state: "stopped", resume_original: true, started_at: ago(390), updated_at: ago(340),
  },
];

const outsideEvents: Record<string, TaskEvent[]> = {
  "agy:11111111-2222-3333-4444-555555555555": [
    { seq: 16, type: "user", payload: { text: "检查更新日志" }, at: ago(390) },
    { seq: 32, type: "text", payload: { text: "已找到更新日志。" }, at: ago(340) },
  ],
  "codex:abcd1234-1234": [
    { seq: 16, type: "user", payload: { text: "汇总这个版本的改动" }, at: ago(320) },
    { seq: 32, type: "text", payload: { text: "我先核对提交记录。" }, at: ago(300) },
  ],
  "claude:7c1e9a20-5b44-4d1a-9f0e-2d8c6f1b3a77": [
    { seq: 16, type: "user", payload: { text: "账单解析加上招行信用卡，样例邮件在 testdata/cmb/ 下" }, at: ago(3.4) },
    { seq: 32, type: "text", payload: { text: "先看现有的解析器和样例邮件。" }, at: ago(3.3) },
    { seq: 48, type: "tool", payload: { tool: "Read", input: "internal/bills/bills.go" }, at: ago(3.2) },
    { seq: 64, type: "tool_result", payload: { text: "package bills\n…" }, at: ago(3.2) },
    { seq: 80, type: "tool", payload: { tool: "Bash", input: "ls testdata/cmb/" }, at: ago(3.0) },
    { seq: 96, type: "tool_result", payload: { text: "2026-11.eml\n2026-12.eml" }, at: ago(3.0) },
    { seq: 112, type: "text", payload: { text: "招行的账单邮件是 HTML 表格，我改成按列名取值。" }, at: ago(1.0) },
    { seq: 128, type: "tool", payload: { tool: "Edit", input: "internal/bills/bills.go" }, at: ago(0.1) },
  ],
  "codex:01a26489-37f7-7572-8274-22dcfa0e0c67": [
    { seq: 16, type: "user", payload: { text: "同一条通知会推两次，查一下去重" }, at: ago(6) },
    { seq: 32, type: "text", payload: { text: "去重键只用了包名和标题，同一秒内的两条更新被当成了两条。我加上通知 key，再跑单测。" }, at: ago(2) },
    { seq: 48, type: "tool", payload: { tool: "edit", input: '{"path":"app/src/main/java/NotificationDedup.kt"}' }, at: ago(1.6) },
    { seq: 64, type: "tool_result", payload: { text: "Success." }, at: ago(1.6) },
    { seq: 80, type: "tool", payload: { tool: "shell", input: "./gradlew testDebugUnitTest" }, at: ago(1.2) },
  ],
  "claude:2b0d3f61-8e4c-4c38-a6b1-0f5e9d2c7a11": [
    { seq: 16, type: "user", payload: { text: "重建各 agent 入口的符号链接并推送" }, at: ago(45) },
    { seq: 32, type: "tool", payload: { tool: "Bash", input: "scripts/sync-links.sh" }, at: ago(44) },
    { seq: 48, type: "tool_result", payload: { text: "linked 42 skills" }, at: ago(44) },
    { seq: 64, type: "text", payload: { text: "符号链接都重建好了，已推送到远端。" }, at: ago(38) },
  ],
};

const mockNodes: NodeStatus[] = [
  {
    name: "mac-mini", online: true, last_seen: ago(0.1),
    info: {
      name: "mac-mini",
      runtimes: [{ name: "claude-code", version: "2.1.328 (Claude Code)" }, { name: "codex", version: "codex-cli 0.170.0" }],
      workspaces: [{ name: "life-agent", path: "~/Project/life-agent", worktree: true }, { name: "skill-hub", path: "~/project/skill-hub", worktree: true }],
    },
  },
  {
    name: "work-laptop", online: true, last_seen: ago(0.3),
    info: {
      name: "work-laptop",
      runtimes: [{ name: "claude-code", version: "2.1.328 (Claude Code)" }, { name: "codex", version: "", error: "codex 不可用：未安装" }],
      workspaces: [{ name: "tos-increment", path: "~/Project/tos-increment", worktree: true }],
    },
  },
  { name: "qq-vm", online: false, last_seen: ago(180) },
];

const mockAgents: AgentPreset[] = [
  { name: "life-agent-dev", title: "life-agent 开发", node: "mac-mini", workspace: "life-agent", runtime: "claude-code", available: true,
    instructions: "保持实现精简，完成后跑 make test。" },
  { name: "tos-dev", title: "TOS 开发", node: "work-laptop", workspace: "tos-increment", runtime: "claude-code", available: false,
    reason: "节点 work-laptop 不在线" },
];

const tasksM: Task[] = [
  {
    id: "t261119-a1b2c3", title: "排查计量异动告警 · 火山TOS-计量…", agent: "tos-dev", instruction: "帮我排查这个告警，给出原因和处理建议",
    status: "waiting_approval", node: "work-laptop", workspace: "tos-increment", runtime: "claude-code", model: "",
    conversation_id: "feishu:c0", session_id: "fdaa0743-e65d-42bb-a042-bb90640d4070",
    workdir: "/Users/me/life-agent/data/node/worktrees/tos-increment/t261119-a1b2c3", result: "", error: "", cost_usd: 0.42,
    created_at: ago(9), updated_at: ago(0.5), pending_approvals: 1, turn_at: ago(9), activity: "等你批准：跑 kubectl -n tos get pods -l app=metering…",
  },
  {
    id: "t261119-d4e5f6", title: "补计量方案的风险项 · 存储产品周会", instruction: "按群里的需求补一下计量方案的风险项，并起草回复",
    status: "idle", node: "mac-mini", workspace: "life-agent", runtime: "claude-code", model: "",
    conversation_id: "feishu:c0", session_id: "2b1c…", workdir: "/Users/me/life-agent/data/node/worktrees/life-agent/t261119-d4e5f6",
    result: "已在 docs/billing-risk.md 补充 4 条风险项（数据延迟、重复计费、跨区复制计量、回滚口径），分支 life-agent/t261119-d4e5f6。\n\n```reply\n风险项已补到文档第 3 节：数据延迟、重复计费、跨区复制计量、回滚口径四类，各自给了缓解方案。周四评审前我再过一遍 👍\n```",
    error: "", cost_usd: 1.37, created_at: ago(60), updated_at: ago(22), pending_approvals: 0,
  },
  {
    id: "t261118-9f8e7d", title: "升级 skill-hub 的 eat 技能评测集", instruction: "给 eat 技能补 5 条评测用例",
    status: "failed", node: "mac-mini", workspace: "skill-hub", runtime: "codex", model: "",
    conversation_id: "", session_id: "01a1f375-99ff", workdir: "/Users/me/life-agent/data/node/worktrees/skill-hub/t261118-9f8e7d",
    result: "", error: "codex 退出：exit status 1：sandbox denied network access", cost_usd: 0, created_at: ago(60 * 20), updated_at: ago(60 * 19), pending_approvals: 0,
  },
];

const evs: Record<string, TaskEvent[]> = {};
const pushEv = (id: string, type: TaskEventType, payload: TaskEventPayload, min: number) => {
  const list = (evs[id] ??= []);
  list.push({ seq: list.length + 1, type, payload, at: ago(min) });
};
{
  const a = "t261119-a1b2c3";
  pushEv(a, "user", { text: "帮我排查这个告警，给出原因和处理建议" }, 9);
  pushEv(a, "state", { text: "running", input: tasksM[0].workdir }, 9);
  pushEv(a, "session", { session_id: tasksM[0].session_id }, 9);
  pushEv(a, "text", { text: "先看一下告警卡片里提到的计量任务和最近的发布记录。" }, 8.5);
  pushEv(a, "tool", { tool: "Grep", input: "metering_delay" }, 8.4);
  pushEv(a, "tool_result", { text: "internal/metering/collector.go:212: if delay > threshold {\ninternal/metering/collector.go:240: metrics.MeteringDelay.Observe(delay)" }, 8.3);
  pushEv(a, "tool", { tool: "Read", input: "internal/metering/collector.go" }, 8);
  pushEv(a, "thinking", { text: "延迟可能来自 Kafka 消费积压，需要查一下 consumer lag。" }, 7);
  pushEv(a, "tool", { tool: "Bash", input: "kubectl -n tos get pods -l app=metering-collector" }, 1);
  pushEv(a, "approval", { id: "ap-1", task_id: a, tool: "Bash", input: "kubectl -n tos get pods -l app=metering-collector", reason: "执行命令", expires_at: new Date(now + 24 * 60_000).toISOString() }, 1);

  const b = "t261119-d4e5f6";
  pushEv(b, "user", { text: tasksM[1].instruction }, 60);
  pushEv(b, "state", { text: "running", input: tasksM[1].workdir }, 60);
  pushEv(b, "text", { text: "我先读一下现有的计量方案文档。" }, 59);
  pushEv(b, "tool", { tool: "Read", input: "docs/billing.md" }, 58);
  pushEv(b, "tool", { tool: "Edit", input: "docs/billing-risk.md" }, 40);
  pushEv(b, "tool", { tool: "Bash", input: "git commit -am \"docs: billing risks\"" }, 30);
  pushEv(b, "approval", { id: "ap-0", task_id: b, tool: "Bash", input: "git commit -am \"docs: billing risks\"", reason: "执行命令", expires_at: ago(5) }, 30);
  pushEv(b, "approval_decided", { id: "ap-0", status: "allowed", by: "me@github" }, 29);
  pushEv(b, "result", { text: tasksM[1].result, cost_usd: 1.37 }, 22);
  pushEv(b, "state", { text: "idle" }, 22);

  const c = "t261118-9f8e7d";
  pushEv(c, "user", { text: tasksM[2].instruction }, 60 * 20);
  pushEv(c, "state", { text: "running", input: tasksM[2].workdir }, 60 * 20);
  pushEv(c, "log", { text: "`[features].codex_hooks` is deprecated." }, 60 * 20);
  pushEv(c, "tool", { tool: "shell", input: "curl -sL https://example.com/evals.json" }, 60 * 19.5);
  pushEv(c, "tool_result", { text: "exit 1\ncurl: (6) Could not resolve host", is_error: true }, 60 * 19.5);
  pushEv(c, "error", { text: "sandbox denied network access" }, 60 * 19);
  pushEv(c, "state", { text: "failed", input: tasksM[2].error }, 60 * 19);
}

const approvalsM: Approval[] = [
  { id: "ap-1", task_id: "t261119-a1b2c3", task_title: tasksM[0].title, tool: "Bash", input: "kubectl -n tos get pods -l app=metering-collector", reason: "执行命令", status: "pending", decided_by: "", created_at: ago(1), expires_at: new Date(now + 24 * 60_000).toISOString() },
  { id: "ap-0", task_id: "t261119-d4e5f6", task_title: tasksM[1].title, tool: "Bash", input: "git commit -am \"docs: billing risks\"", reason: "执行命令", status: "allowed", decided_by: "me@github", created_at: ago(30), expires_at: ago(5) },
];

const liveApprovals = () => approvalsM.filter((a) => a.status === "pending" && new Date(a.expires_at).getTime() > Date.now());
const refreshPending = () => tasksM.forEach((t) => { t.pending_approvals = liveApprovals().filter((a) => a.task_id === t.id).length; });

// ---------- 小刺 (main session) demo ----------
const MAIN = "t261204-xiaoci";
let mainId = MAIN;
const mainTask = (gen: number, id: string, minutes: number): Task => ({
  id, title: `小刺 · 第 ${gen} 代`, agent: "life-agent-dev", instruction: "今天帮我盯三件事", status: "idle",
  node: "mac-mini", workspace: "life-agent", runtime: "claude-code", model: "", conversation_id: "", session_id: `sess-${id}`,
  workdir: "", result: "", error: "", cost_usd: 0.86, created_at: ago(minutes), updated_at: ago(21), pending_approvals: 0,
  team: { role: "main", generation: gen, turns: gen === 1 ? 12 : 1 },
});
tasksM.unshift(mainTask(1, MAIN, 70));
// The three demo tasks are 小刺's notes.
for (const t of tasksM.slice(1)) { t.parent_id = MAIN; t.team = { role: "note" }; }

const noteBase = { main_id: MAIN, outcome: undefined, round: 0, reason: "", checks: [], closed_at: undefined };
const notesM: Note[] = [
  { ...noteBase, id: "n1204-a1", task_id: "t261119-a1b2c3", title: "排查计量异动告警", agent: "tos-dev", agent_title: "TOS 开发", node: "work-laptop",
    instruction: "排查火山 TOS 计量异动告警的原因", done_when: ["定位到延迟的根因并给出证据", "给出处理建议，标明是否需要发布"],
    state: "running", task_status: "waiting_approval", pending_approvals: 1, created_at: ago(69), updated_at: ago(1) },
  { ...noteBase, id: "n1204-b2", task_id: "t261119-d4e5f6", title: "补计量方案的风险项", agent: "life-agent-dev", agent_title: "life-agent 开发", node: "mac-mini",
    instruction: "把周会提到的风险项补进计量方案", done_when: ["文档列出风险项并各有缓解方案", "起草给群里的回复"],
    state: "closed", outcome: "accepted", checks: [
      { criterion: "文档列出风险项并各有缓解方案", met: true, evidence: "docs/billing-risk.md 第 3 节，4 类风险" },
      { criterion: "起草给群里的回复", met: true, evidence: "结果里的 reply 代码块" }],
    task_status: "done", pending_approvals: 0, created_at: ago(69), updated_at: ago(21), closed_at: ago(21) },
  { ...noteBase, id: "n1204-c3", task_id: "t261118-9f8e7d", title: "补 eat 技能评测集", agent: "life-agent-dev", agent_title: "life-agent 开发", node: "mac-mini",
    instruction: "给 skill-hub 的 eat 技能补 5 条评测用例", done_when: ["新增 5 条评测用例", "评测脚本跑通"],
    state: "needs_user", round: 1, reason: "Codex 的沙箱不让联网，拉不到线上样本。要换成 Claude Code 跑，还是给 Codex 放开网络？",
    task_status: "failed", pending_approvals: 0, created_at: ago(69), updated_at: ago(21) },
  { ...noteBase, id: "n1203-d4", task_id: "", title: "整理周会纪要", agent: "life-agent-dev", agent_title: "life-agent 开发", node: "mac-mini",
    instruction: "把周会录音转写整理成纪要", done_when: ["纪要按议题分节", "列出待办和负责人"],
    state: "closed", outcome: "accepted", task_status: "", pending_approvals: 0, created_at: ago(60 * 26), updated_at: ago(60 * 25), closed_at: ago(60 * 25) },
];
{
  const m = MAIN;
  pushEv(m, "user", { text: "今天帮我盯三件事：计量告警查一下原因；周会要的风险项补到方案里；skill-hub 的 eat 评测集补 5 条用例。" }, 70);
  pushEv(m, "result", { text: "好，拆成三张便签：告警交给 TOS 开发（要在工作电脑上跑 kubectl，可能会找你批准），风险项和评测集交给 life-agent 开发。做完我逐条验收，有需要你定的再找你。\n```xiaoci\n[]\n```" }, 69);
  pushEv(m, "assistant_actions", { applied: ["派出便签「排查计量异动告警」（n1204-a1）给 tos-dev", "派出便签「补计量方案的风险项」（n1204-b2）给 life-agent-dev", "派出便签「补 eat 技能评测集」（n1204-c3）给 life-agent-dev"], errors: [], notes: ["n1204-a1", "n1204-b2", "n1204-c3"] }, 69);
  pushEv(m, "supervision", { lines: ["- `n1204-b2`「补计量方案的风险项」做完一轮，待你验收。", "- `n1204-c3`「补 eat 技能评测集」失败了：codex 退出：sandbox denied network access。"] }, 22);
  pushEv(m, "result", { text: "风险项那张验收通过：四类风险和缓解方案都在 docs/billing-risk.md，给群里的回复也起草好了，你在待办里点发送就行。\n\n评测集那张失败了：Codex 的沙箱不让联网，拉不到线上样本。这个得你定：换成 Claude Code 跑，还是给 Codex 放开网络？" }, 21);
  pushEv(m, "assistant_actions", { applied: ["小刺验收通过「补计量方案的风险项」", "「补 eat 技能评测集」转给用户：要换运行时还是放开网络"], errors: [] }, 21);
}
const findTask = (id: string) => tasksM.find((t) => t.id === id);
// Two agents at work right now, so the live views have something to show.
const liveTask = (id: string, title: string, agent: string, node: string, workspace: string, runtime: "claude-code" | "codex", startedMin: number): Task => ({
  id, title, agent, instruction: title, status: "running", node, workspace, runtime, model: "", conversation_id: "", session_id: `sess-${id}`,
  workdir: `/Users/me/life-agent/data/node/worktrees/${workspace}/${id}`, result: "", error: "", cost_usd: 0,
  created_at: ago(startedMin), updated_at: ago(0.1), pending_approvals: 0, parent_id: MAIN, team: { role: "note" },
  turn_at: ago(startedMin), activity: "", activity_at: ago(0.1),
});
const LIVE_STEPS: Record<string, Array<[string, string, string]>> = {
  "t261204-e7a1": [
    ["Read", "web/src/components/TasksPage.tsx", "读 TasksPage.tsx"], ["Grep", "ListTasks", "搜索 ListTasks"],
    ["Read", "internal/store/tasks.go", "读 tasks.go"], ["Edit", "internal/store/tasks.go", "改 tasks.go"],
    ["Edit", "internal/api/tasks.go", "改 tasks.go"], ["Bash", "go test ./internal/store ./internal/api", "跑测试"],
    ["Edit", "web/src/components/TasksPage.tsx", "改 TasksPage.tsx"], ["Bash", "npx tsc -b", "构建"],
  ],
  "t261204-f8b2": [
    ["shell", "bash -lc 'rg -n reconnect android/'", "搜索代码"], ["shell", "bash -lc 'sed -n 1,120p android/app/src/main/java/la/HubSocket.kt'", "读 HubSocket.kt"],
    ["edit", '[{"path":"android/app/src/main/java/la/HubSocket.kt"}]', "改 HubSocket.kt"], ["shell", "bash -lc './gradlew test'", "跑测试"],
  ],
};
tasksM.push(
  liveTask("t261204-e7a1", "任务列表加分页", "life-agent-dev", "mac-mini", "life-agent", "claude-code", 3.2),
  liveTask("t261204-f8b2", "查 Android 推送断线重连", "life-agent-dev", "mac-mini", "life-agent", "codex", 1.1),
);
notesM.unshift(
  { ...noteBase, id: "n1204-e5", task_id: "t261204-e7a1", title: "任务列表加分页", agent: "life-agent-dev", agent_title: "life-agent 开发", node: "mac-mini",
    instruction: "待办列表加分页，前后端一起改", done_when: ["接口支持 cursor 分页并有测试", "页面滚到底自动加载下一页", "go test 与前端构建通过"],
    state: "running", task_status: "running", pending_approvals: 0, created_at: ago(3.5), updated_at: ago(0.1) },
  { ...noteBase, id: "n1204-f6", task_id: "t261204-f8b2", title: "查 Android 推送断线重连", agent: "life-agent-dev", agent_title: "life-agent 开发", node: "mac-mini",
    instruction: "排查 Android 端长连接断开后不重连的问题", done_when: ["复现并说明断线原因", "修复后重连有单测覆盖"],
    state: "running", task_status: "running", pending_approvals: 0, created_at: ago(1.5), updated_at: ago(0.1) },
);
{
  const m = MAIN;
  pushEv(m, "user", { text: "再帮我做两件：待办列表加个分页；Android 推送断线后不重连，查一下。" }, 3.6);
  pushEv(m, "result", { text: "好，两张便签都交给 life-agent 开发：分页那张前后端一起改，断线那张先复现再修。做完我逐条验收。\n```xiaoci\n[]\n```" }, 3.5);
  pushEv(m, "assistant_actions", { applied: ["派出便签「任务列表加分页」（n1204-e5）给 life-agent-dev", "派出便签「查 Android 推送断线重连」（n1204-f6）给 life-agent-dev"], errors: [], notes: ["n1204-e5", "n1204-f6"] }, 3.5);
  for (const [id, steps] of Object.entries(LIVE_STEPS)) {
    const t = findTask(id)!;
    pushEv(id, "user", { text: t.instruction }, 3.2);
    pushEv(id, "state", { text: "running", input: t.workdir }, 3.2);
    pushEv(id, "text", { text: "先看一下现有实现。" }, 3.1);
    // The first half of the steps already happened; the rest play out live.
    const done = Math.ceil(steps.length / 2);
    steps.slice(0, done).forEach(([tool, input], i) => { pushEv(id, "tool", { tool, input }, 3 - i * 0.3); pushEv(id, "tool_result", { text: "…" }, 3 - i * 0.3); });
    t.activity = steps[done - 1][2];
    let i = done;
    setInterval(() => {
      const [tool, input, act] = steps[i % steps.length];
      pushEv(id, "tool", { tool, input }, 0);
      t.activity = act; t.activity_at = new Date().toISOString(); t.updated_at = t.activity_at;
      i++;
    }, id.endsWith("a1") ? 4000 : 6500);
  }
}

const templatesM: Template[] = [];
let rulesM: MessageRule[] = [];
const runsM: WorkflowRun[] = [];

function awaitingReview(r: WorkflowRun) {
  return ["waiting", "draft", "uncertain"].includes(r.state) || (r.state === "running" &&
    tasksM.find((t) => t.id === r.steps[r.current]?.task_id)?.team?.phase === "plan_ready");
}

export const mock = {
  workflowInbox: () => {
    const counts: Record<string, number> = {};
    for (const r of runsM.filter(awaitingReview)) {
      if (r.conversation_id) counts[r.conversation_id] = (counts[r.conversation_id] ?? 0) + 1;
    }
    return counts;
  },
  messageRules: () => [...rulesM],
  addMessageRule: (spec: MessageRuleSpec): MessageRule => {
    const { title, source } = mock.conversation(spec.conversation_id);
    const rule = { ...spec, title, source, paused: false, triggered: 0, cooled: 0, overflow: 0, id: Math.random().toString(36).slice(2) };
    rulesM.push(rule);
    return rule;
  },
  pauseMessageRule: (id: string, paused: boolean) => {
    const rule = rulesM.find((r) => r.id === id)!;
    rule.paused = paused;
    return rule;
  },
  deleteMessageRule: (id: string) => { rulesM = rulesM.filter((rule) => rule.id !== id); },
  workflowReply: (r: WorkflowRun, text: string): WorkflowRun => {
    if (r.state !== "draft" || !r.conversation_id) throw new Error("没有待发送的回复");
    mock.send(r.conversation_id, text);
    r.state = "sent"; r.reply = text; r.revision++;
    return r;
  },
  templates: () => [...templatesM],
  saveTemplate: (spec: TemplateSpec, id?: string): Template => {
    const i = templatesM.findIndex((t) => t.id === id);
    const next: Template = { ...templatesM[i], ...spec, interval_minutes: spec.interval_minutes, prompt: spec.prompt, id: id ?? Math.random().toString(36).slice(2) };
    if (!spec.interval_minutes) next.paused = false;
    next.next_at = spec.interval_minutes && !next.paused ? ago(-spec.interval_minutes) : undefined;
    if (i < 0) templatesM.push(next); else templatesM[i] = next;
    return next;
  },
  deleteTemplate: (id: string) => { rulesM = rulesM.filter((rule) => rule.template_id !== id); const i = templatesM.findIndex((t) => t.id === id); if (i >= 0) templatesM.splice(i, 1); },
  resetResident: (id: string, task_id: string): Template => {
    const t = templatesM.find((t) => t.id === id && t.task_id === task_id && t.kind === "resident");
    if (!t) throw new Error("会话已变更，请刷新后再操作");
    t.task_id = t.bound_conversation_id = t.usage = t.next_at = t.last_error = undefined;
    t.paused = !!t.interval_minutes;
    return t;
  },
  schedule: (id: string, paused: boolean): Template => {
    const t = templatesM.find((t) => t.id === id)!;
    t.paused = paused;
    t.next_at = !paused && t.interval_minutes ? ago(-t.interval_minutes) : undefined;
    return t;
  },
  workflowRuns: () => [...runsM],
  startWorkflow: (id: string, instruction: string, conversation_id?: string): WorkflowRun => {
    const t = templatesM.find((x) => x.id === id)!;
    const r: WorkflowRun = { id: Math.random().toString(36).slice(2), template_id: id, name: t.name, instruction,
      conversation_id, draft_reply: !!(t.draft_reply && conversation_id),
      current: 0, revision: 0, steps: t.steps!.map((s) => ({ ...s, roster: templatesM.find((x) => x.id === s.team_id) })), state: "running", created_at: ago(0), updated_at: ago(0) };
    runsM.unshift(r);
    return mock.workflowAction(r, "start");
  },
  workflowAction: (r: WorkflowRun, action: string): WorkflowRun => {
    r.revision++;
    if (action === "cancel") { r.state = "cancelled"; return r; }
    if (action === "discard") { r.state = "done"; return r; }
    for (; r.current < r.steps.length; r.current++) {
      const step = r.steps[r.current];
      if (step.when) {
        const { from, op, value } = step.when;
        const source = r.steps[from - 1];
        const raw = source?.branches ? source.branches.map((b) => b.output?.trim()).join("\n") : source?.output;
        const text = raw?.trim().toLowerCase();
        const term = value.trim().toLowerCase();
        if (!text || source.skipped || source.truncated || source.branches?.some((b) => !b.done || !b.output?.trim() || b.truncated) || !{
          contains: text.includes(term), not_contains: !text.includes(term),
          equals: text === term, not_equals: text !== term,
        }[op]) {
          step.skipped = `第 ${from} 步的结果不满足条件`;
          continue;
        }
      }
      if (step.confirm && action !== "confirm") { r.state = "waiting"; return r; }
      action = "next";
      if (step.parallel) {
        step.branches = step.parallel.map((b) => {
          const t = mock.createTask({ agent: b.agent, instruction: b.instruction, title: r.name });
          t.status = "idle"; t.result = "（示例数据）分支已完成";
          return { task_id: t.id, output: t.result, done: true };
        });
        step.output = step.branches.map((b, i) => `### 分支 ${i + 1} · ${step.parallel![i].agent}\n${b.output}\n`).join("");
        continue;
      }
      const t = mock.createTask({ agent: step.agent, team_id: step.team_id, instruction: step.instruction, title: r.name });
      if (t.team) { step.task_id = t.id; r.state = "running"; return r; }
      t.status = "idle";
      t.result = step.output = "（示例数据）本步已完成";
      step.task_id = t.id;
    }
    r.state = r.draft_reply && !r.steps[r.steps.length - 1].skipped ? "draft" : "done";
    if (r.state === "draft") r.reply = "（示例数据）已核实，感谢反馈。";
    return r;
  },
  sources: (): Source[] => mockSources.map((s) => ({
    ...s, can_send: convs.some((c) => c.source === s.id && c.can_send),
    counts: Object.fromEntries((["needs", "all", "unread", "mention", "p2p", "group", "alert"] as View[])
      .map((v) => [v, convs.filter((c) => c.source === s.id && match(c, v)).length])) as Counts,
  })),
  counts: (): Counts => {
    const views: View[] = ["needs", "all", "unread", "mention", "p2p", "group", "alert"];
    const c = Object.fromEntries(views.map((v) => [v, convs.filter((c) => match(c, v)).length])) as Counts;
    c.workflow_waiting = runsM.filter(awaitingReview).length;
    c.tasks_active = tasksM.filter((t) => t.status !== "done" && t.status !== "cancelled").length;
    c.approvals = liveApprovals().length;
    c.notes_needs = notesM.filter((n) => n.state === "needs_user").length;
    c.notes_open = notesM.filter((n) => n.state !== "closed").length;
    return c;
  },
  conversation: (id: string): Conversation => {
    const c = convs.find((x) => x.id === id);
    if (!c) throw new Error("找不到会话");
    return c;
  },
  conversations: (view: View, sources: string[], before?: Conversation): Conversation[] => {
    const rows = convs.filter((c) => match(c, view) && (!sources.length || sources.includes(c.source)))
      .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
    const start = before ? rows.findIndex((c) => c.id === before.id) + 1 : 0;
    return rows.slice(start, start + 50);
  },
  messages: (id: string, before?: string): Message[] => {
    const rows = messages[id] ?? [];
    const end = before ? Math.max(0, rows.findIndex((m) => m.id === before)) : rows.length;
    return rows.slice(Math.max(0, end - 50), end);
  },
  read: (id: string) => { const c = convs.find((x) => x.id === id); if (c) { c.unread = 0; c.mentions = 0; } },
  done: (id: string) => { const c = convs.find((x) => x.id === id); if (c) c.needs_attention = false; },
  send: (id: string, text: string) => {
    const c = convs.find((x) => x.id === id);
    if (!c) return;
    const m: Message = { id: `${id}:m${Date.now()}`, conversation_id: id, sender_id: "me", sender_name: "我", is_self: true, type: "text", text, subject: "", sent_at: new Date().toISOString(), mentions_me: false };
    (messages[id] ??= []).push(m);
    c.last_message_at = m.sent_at; c.last_preview = text; c.last_sender = "我"; c.needs_attention = false;
  },
  search: (q: string): SearchHit[] => {
    const out: SearchHit[] = [];
    for (const c of convs) for (const m of messages[c.id] ?? []) {
      if (m.text.includes(q) || m.subject.includes(q) || c.title.includes(q)) out.push({ ...m, conversation_title: c.title, platform: c.platform });
    }
    return out.slice(0, 50);
  },

  nodes: (): NodeStatus[] => mockNodes,
  outside: (): OutsideSession[] => mockOutside,
  outsideEvents: (node: string, id: string, after: number): TaskEvent[] => {
    if (!mockOutside.some((o) => o.node === node && o.id === id)) throw new Error("会话已结束");
    return (outsideEvents[id] ?? []).filter((e) => e.seq > after);
  },
  agents: (): AgentPreset[] => mockAgents,
  tasks: (status: string): Task[] => {
    refreshPending();
    return tasksM.filter((t) => {
      if (status === "active") return t.status !== "done" && t.status !== "cancelled";
      if (!status) return true;
      return t.status === status;
    }).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },
  task: (id: string): Task => {
    refreshPending();
    const t = tasksM.find((x) => x.id === id);
    if (!t) throw new Error("not found");
    return t;
  },
  assistant: (): AssistantState => {
    const main = findTask(mainId) ?? null;
    return {
      main, busy: main?.status === "running" || main?.status === "queued", queued: 0,
      suggest_handoff: (main?.team?.turns ?? 0) >= 40, agent: "life-agent-dev", agent_ready: true,
      notes: notesM.map((n) => {
        const t = findTask(n.task_id);
        return t ? { ...n, activity: t.activity, activity_at: t.activity_at, turn_at: t.turn_at } : n;
      }),
    };
  },
  ask: (text: string): Task => {
    const main = findTask(mainId)!;
    pushEv(mainId, "user", { text }, 0);
    main.status = "running";
    setTimeout(() => {
      pushEv(mainId, "result", { text: `收到：「${text}」。我先看一下情况，需要派活的话会写成便签，做完逐条验收。` }, 0);
      main.status = "idle";
      main.team = { ...main.team!, turns: (main.team?.turns ?? 0) + 1 };
    }, 1500);
    return main;
  },
  handoff: (): Task => {
    const old = findTask(mainId)!;
    const gen = (old.team?.generation ?? 1) + 1;
    old.status = "done"; old.team = { ...old.team!, retired: true };
    const id = `t261204-xiaoci${gen}`;
    const next = mainTask(gen, id, 0);
    next.instruction = `接手第 ${gen - 1} 代小刺的工作`;
    tasksM.unshift(next);
    mainId = id;
    for (const n of notesM) if (n.state !== "closed") n.main_id = id;
    pushEv(id, "user", { text: next.instruction }, 0);
    pushEv(id, "result", { text: `我是第 ${gen} 代小刺，接手了 ${notesM.filter((n) => n.state !== "closed").length} 张没关的便签：告警排查还在等你批准一条 kubectl 命令，评测集那张等你定运行时。` }, 0);
    return next;
  },
  noteAction: (id: string, action: "accept" | "cancel" | "resume", text?: string) => {
    const n = notesM.find((x) => x.id === id);
    if (!n) throw new Error("not found");
    if (action === "accept") Object.assign(n, { state: "closed", outcome: "accepted", closed_at: new Date().toISOString() });
    if (action === "cancel") Object.assign(n, { state: "closed", outcome: "cancelled", closed_at: new Date().toISOString() });
    if (action === "resume") Object.assign(n, { state: "running", reason: "", task_status: "running" });
    n.updated_at = new Date().toISOString();
    pushEv(mainId, "supervision", { lines: [`- \`${n.id}\`「${n.title}」用户${action === "accept" ? "亲自验收通过了" : action === "cancel" ? "取消了" : `让它继续了：${text || "继续"}`}`] }, 0);
  },
  taskEvents: (id: string, after: number): TaskEvent[] => (evs[id] ?? []).filter((e) => e.seq > after),
  createTask: (b: CreateTaskReq): Task => {
    const id = `t261119-${Math.random().toString(16).slice(2, 8)}`;
    const saved = templatesM.find((x) => x.id === (b.team_id || b.resident_id));
    if (saved?.kind === "resident") {
      const prev = tasksM.find((x) => x.id === saved.task_id && x.status !== "done");
      if (!prev) saved.bound_conversation_id = undefined;
      if (saved.single_conversation && b.conversation_id) {
        if (saved.bound_conversation_id && saved.bound_conversation_id !== b.conversation_id) throw new Error("已绑定其他会话");
        saved.bound_conversation_id = b.conversation_id;
      }
      if (prev) { prev.conversation_id = b.conversation_id || ""; prev.result = ""; mock.taskInput(prev.id, b.instruction); return prev; }
      saved.task_id = id;
    }
    if (saved) b = { ...b, agent: saved.agent, team: saved.kind === "team", title: saved.name };
    const original = mockOutside.find((o) => o.id === b.outside_id && o.node === b.node);
    const p = b.agent ? mockAgents.find((a) => a.name === b.agent) : undefined;
    const t: Task = {
      id, title: b.title || b.instruction.slice(0, 28), agent: b.agent ?? "", instruction: b.instruction, status: "running",
      node: p?.node ?? b.node ?? "", workspace: original?.cwd ?? p?.workspace ?? b.workspace ?? "",
      runtime: original?.runtime ?? p?.runtime ?? b.runtime ?? "claude-code", model: b.model ?? "", conversation_id: b.conversation_id ?? "", session_id: b.resume_original ? original?.session_id ?? "" : "", workdir: original?.cwd ?? `/tmp/worktrees/${p?.workspace ?? b.workspace}/${id}`,
      result: "", error: "", cost_usd: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), pending_approvals: 0,
    };
    if (b.team) {
      const avail = mockAgents.filter((a) => a.available && (!saved || saved.members?.includes(a.name)));
      t.team = { name: saved?.name, members: saved?.members, role: "lead", phase: "plan_ready", round: 0, max_rounds: 3, plan: {
        summary: "（示例数据）按机器拆成两个并行子任务",
        subtasks: avail.slice(0, 2).map((a, i) => ({ agent: a.name, title: `子任务 ${i + 1}`, instruction: `${b.instruction}（${a.title} 负责的部分）` })),
      } };
      t.status = "idle";
    }
    tasksM.unshift(t);
    pushEv(id, "user", { text: b.instruction }, 0);
    pushEv(id, "state", { text: "running", input: t.workdir }, 0);
    pushEv(id, "text", { text: "（示例数据）收到，开始处理…" }, 0);
    return t;
  },
  taskInput: (id: string, text: string) => {
    const t = tasksM.find((x) => x.id === id);
    if (!t) return;
    pushEv(id, "user", { text }, 0);
    pushEv(id, "state", { text: "running", input: t.workdir }, 0);
    t.status = "running"; t.updated_at = new Date().toISOString();
  },
  taskCancel: (id: string) => {
    const t = tasksM.find((x) => x.id === id);
    if (!t) return;
    pushEv(id, "state", { text: "cancelled" }, 0);
    t.status = "cancelled"; t.updated_at = new Date().toISOString();
  },
  taskClose: (id: string) => { const t = tasksM.find((x) => x.id === id); if (t) t.status = "done"; },
  children: (id: string): Task[] => tasksM.filter((t) => t.parent_id === id),
  teamStart: (id: string) => {
    const lead = tasksM.find((x) => x.id === id);
    const plan = lead?.team?.plan;
    if (!lead?.team || !plan) throw new Error("没有待开始的计划");
    const round = (lead.team.round ?? 0) + 1;
    lead.team = { ...lead.team, phase: "running", round, plan: undefined };
    pushEv(id, "team_round", { round, summary: plan.summary, subtasks: plan.subtasks }, 0);
    for (const s of plan.subtasks) {
      const t = mock.createTask({ agent: s.agent, title: s.title, instruction: s.instruction });
      t.parent_id = id; t.team = { role: "sub", round };
    }
    const run = runsM.find((r) => r.state === "running" && r.steps[r.current]?.task_id === id);
    if (run) {
      lead.team.phase = "done";
      for (const kid of mock.children(id)) kid.status = "idle";
      lead.result = run.steps[run.current++].output = "（示例数据）团队已汇总结果";
      mock.workflowAction(run, "next");
    }
  },
  approvals: (pendingOnly: boolean, taskId?: string): Approval[] =>
    (pendingOnly ? liveApprovals() : approvalsM).filter((a) => !taskId || a.task_id === taskId),
  decide: (id: string, allow: boolean): { approval: Approval; conflict?: "already" | "expired" } => {
    const a = approvalsM.find((x) => x.id === id);
    if (!a) throw new Error("not found");
    if (a.status !== "pending") return { approval: a, conflict: "already" };
    a.status = allow ? "allowed" : "denied"; a.decided_by = "local";
    pushEv(a.task_id, "approval_decided", { id, status: a.status, by: "local" }, 0);
    const t = tasksM.find((x) => x.id === a.task_id);
    if (t && t.status === "waiting_approval") t.status = "running";
    refreshPending();
    return { approval: a };
  },
};
