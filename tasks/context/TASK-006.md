# TASK-006 界面上看到本机自己开的 Agent 会话

## 目标

用户反馈：“对齐 Persona，我们要在界面上看到跑的 Agent。”TASK-005 只能看到 node 自己启动的任务；用户在终端、VS Code、桌面 App 里自己开的 Claude Code / Codex 看不到。目标是把这些会话也放进侧栏 Agent 列表，并能点开看实时过程。

## 已确认事实

- Persona（`601daadc10`）对“不在它窗格里的 claude”不靠 hook，靠 Claude Code 自己的会话登记（`server/internal/node/claudebg.go`）：
  - `~/.claude/sessions/<pid>.json`：`sessionId`、`cwd`、`kind`（interactive / bg）、`entrypoint`（cli / claude-desktop / sdk-…）、`status`（busy / idle / shell / waiting）、`name`、`updatedAt`。
  - 状态映射：busy → 在做，waiting → 等你（Claude 自己的对话框，比如权限确认），idle / shell → 空闲。
  - 跳过 `entrypoint` 为 `sdk-*` 的（别的程序驱动的无头会话，包括我们 node 自己起的 `claude -p`）、`parkedJobId` 非空的。
  - 内容读 `~/.claude/projects/<目录>/<sessionId>.jsonl`；标题取 `ai-title` 行。
  - 2026-12-12 更正：这是当时 life-agent 的能力，Persona 另有 peer、插件、终端和共享服务等控制路径。见 [TASK-008](TASK-008.md)。
- Codex 没有会话登记。2026-12-11 本机（Codex 0.177.1）核实：
  - 活着的会话在 `~/.codex/thread-writer-locks/<threadId>.lock` 上有锁，持有者是 app-server daemon，`lsof` 能查到；会话结束后锁文件被删。
  - 记录在 `~/.codex/sessions/YYYY/MM/DD/rollout-*-<threadId>.jsonl`，首行 `session_meta` 有 `cwd`、`originator`（codex-tui / codex_exec …）、`source`（vscode / cli …）；标题在 `~/.codex/session_index.jsonl` 的 `thread_name`。
  - 轮次：`event_msg` 的 `task_started` / `task_complete`。

## 决策

- 2026-12-11：只读发现，不装全局 hook、不改用户的 `~/.claude/settings.json`。理由：Persona 对外部会话也不靠 hook；“等你”可以从登记的 `waiting` 状态拿到。
- 2026-12-11：外部会话不进 tasks 表。node 每 5 秒扫描一次，变化时把快照推给 hub（不走持久化 outbox，hub 只存内存）；过程按需从 node 读，不落库。
- 2026-12-11：事件的 seq 用“行在文件里的字节偏移 × 16 + 行内序号”，可以像任务事件一样增量拉取。
- 2026-12-11：node 只打开扫描时发现的文件，前端传来的 id 只用于查表，不拼路径。

## 验证记录

- 2026-12-11 Go：`TestParseClaudeTranscript`、`TestParseCodexRollout`、`TestOutsideScan`（过滤无头会话、已退出的 pid、被复用的 pid、没被持有的 Codex 锁、`codex exec`）、`TestOutsideStates`、`TestOutsideEvents`（只读扫描列出的文件、增量读取、半行不读）、`TestOutsideSnapshots`（被替换的连接不能覆盖、离线清空）、`TestOutsideOverLink`（真实 WebSocket 上的快照和读记录）。`make test` 通过。
- 2026-12-11 真实 hub：列出本机 5 个 Claude Code、2 个 Codex 会话，状态、标题、当前步骤正确；截图 1440 / 1280 / 1100、深色、手机 390（iframe）。修了：Codex `exec` 工具算“其他”、预览里露出 Markdown、“VS Code”两侧缺空格、粘贴开头的提问被当成注入内容跳过、长回合拿不到开始时间（改用登记里的状态变化时间）。
- 顺带修复：飞书一个群开了“保密模式”（错误码 231203，禁止复制转发），整轮同步失败、渠道显示连不上。改为跳过这个群并记一条日志。

## 评审记录（2026-12-11，Codex）

17 条全部采纳：
- LaunchAgent 的 PATH 没有 `/usr/sbin`，找不到 `lsof` 时被当成“没有会话” → 回退到系统目录，区分“跑不起来”和“没有结果”，plist 补 PATH。
- `ReadSlice` 借用缓冲区，`session_meta` 超过 64 KB 时被覆盖，整个 Codex 会话被跳过 → 改用 `ReadBytes`。
- 摘要只看末尾 512 KB，长回合的开头滑出窗口就显示成空闲 → 改成增量摘要。
- 增量读取只读 4 MB，后面是一大段无事件的内容时游标卡死 → 改成流式读到有内容为止；首次读取取最近 400 条，增量读取返回第一页（同时修了“增量取末尾 400 条会漏”）。
- 序号：首行事件序号为 0 被过滤、一行超过 16 个事件会重号 → 改为 (偏移 + 1) × 256 + 行内序号。
- 轮询每 2 秒作废在途请求，慢节点永远加载中 → 同一会话只保留一个在途请求。
- 404 后节点重连，面板仍显示“已结束” → 列表里重新出现就恢复。
- 还没写记录的新会话点开报 502 → 返回空列表。
- 并行工具调用结果串位 → 按 `call_id` 配对（任务详情同样受益）。
- 同名节点换连接后旧快照还挂着；进程内上报会冒用远端节点名 → 快照绑定上报的连接，进程内只认 `LocalLink`。
- 重连时旧快照可能晚于新快照发出 → 发送和公开连接放进同一把锁。
- 远端快照里的会话 ID 拼进 `resume` 命令 → hub 校验格式，前端转义。
- pid 被 node / bun 进程复用时旧会话复活 → 对比 `procStart` 与实际启动时间。
- 侧栏超过 8 行时“去待办看”找不到外部会话；手机看不到空闲会话 → 侧栏原地展开，首页加“你开的会话还有 N 个空闲”。
- 节点名含冒号时面板键解析错 → 节点名做 URI 编码。
- 飞书保密模式的群被永久跳过 → 全量扫描轮次重试，成功后移除标记。

严重程度：`lsof` 路径、元数据首行、长回合三条属实且影响大；“在途请求被作废”只在节点响应超过 2 秒时出现，实际是 P2。

## 推进日志

- 2026-12-11 调研 Persona 源码与本机 Claude Code / Codex 的会话文件；登记任务。
- 2026-12-11 实现 node 扫描、hub 快照与读记录接口、侧栏 / 首页 / 面板；单测与截图验证。
- 2026-12-11 Codex 评审 17 条，逐条对照代码核实，全部成立并修复（个别严重程度偏高，见下）。
