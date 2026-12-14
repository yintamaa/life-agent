# 让原会话执行用户的请求

2026-12-14 评估，见 [TASK-033](../../tasks/context/TASK-033.md)。本文区分现有行为和方案建议。当前操作说明见[协同设计 3.7](../design-agents.md#37-你自己开的会话外部会话)。

## 判断标准

原生 Harness 负责组织上下文、调用模型、选择和执行工具、请求审批、检查结果、管理压缩和后续轮次。Life Agent 负责把输入交给指定的会话、呈现过程、传回用户决定。衡量接入质量时，先问四个问题。

1. 谁运行下一步？应由 Codex 或 Claude Code 的原生执行循环运行。
2. 哪个会话在执行？在线直连要求原实例和原线程。退出后恢复可以保留历史，但未必保留运行中的工具、待确认请求或编辑器状态。分支使用新 ID。
3. 谁在发言？本人输入、Agent 转述、转发的群消息、工具审批要分别处理。原文中的“同意”不能代替一次具体的权限决定。
4. 何时生效？马上改变当前工作、排入下一轮、回答某项请求是三种不同操作。没有明确回执时，不能用另一条路径自动重发。

相同模型和相同历史不保证相同结果。应核对实际的模型与推理强度、协作模式、目录、项目指令、工具、技能、权限、附件和客户端附加的编辑器上下文。不能假设模型天然看得到桌面选择区、图片或尚未保存的内容。

## Life Agent 当前行为

- [Codex 控制](../../internal/node/control_codex.go)先查共享 app-server 已加载的线程，再用原 ID 加入。接入请求的 `excludeTurns` 只影响返回给客户端的历史体积。原会话发送文本时没有覆盖模型、推理强度和沙箱。空闲用 `turn/start`，运行中用包含 `expectedTurnId` 的 `turn/steer`。目前控制连接处理请求和审批，页面主要读本地记录。
- [Claude 控制](../../internal/node/control_claude.go)按原会话登记的 socket 投递跨会话消息，以新增队列或 Peer 记录核对收取情况。连接成功不保证消息会被当作本人输入。停止是优先消息，转发新的审批与问题需要原进程加载相应 Hook。
- 平台启动的任务另走 [codex exec](../../internal/agent/codex.go) 或 [claude -p](../../internal/agent/claude.go)。它们也使用原生执行循环，但可带有平台任务的沙箱、工具策略和指令。不要把这条路径用作在线直连失败后的隐式重试。

## Persona 的能力与取舍

以下基于本地核对的 Persona 提交 `adb7866e8a`。表中最后一列为建议。

| 能力 | Persona 如何处理 | Life Agent 的取舍 |
| --- | --- | --- |
| [定位线程与实例](https://github.com/nwverse/persona/blob/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/docs/integrations/codex-app-server.md) | 合并不同来源的列表，按配置目录与线程标识匹配，核对服务实际加载的线程。来源字段有时仅记录共享服务最先连接的客户端 | 先核对默认实例，来源不确定就显示 Codex。存在多套配置目录或覆盖缺口时再扩展。多个候选不能确认归属时只读 |
| [加入共享服务](https://github.com/nwverse/persona/blob/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/server/internal/node/codex_daemon.go) | 每实例共享连接，后台加入符合条件的窗格和执行中或等待中的线程，限制并发并退避。普通历史浏览不批量唤醒 | 保留打开面板自动连接。只有需要后台接审批时才为选定会话预连接 |
| [原生输入与回执](https://github.com/nwverse/persona/blob/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/server/internal/node/codex_remote.go#L1284-L1405) | 使用结构化文本、图片、技能输入。忙时普通消息先尝试原生队列，插话针对当前轮次。队列回执不明时不重复发送 | 优先支持原始输入、明确选择追加或排队。若队列不可用，保留草稿，不把“稍后执行”自动改成“现在插话” |
| [桌面 IPC 与队列](https://github.com/nwverse/persona/blob/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/docs/integrations/codex.md#sessions-in-the-codex-desktop-app-app-local-ipc) | 旧版本可经桌面进程间通信让持有窗口运行。部分版本可提交到原生队列，由原实例消费。只有队列时不能承诺即时中断 | 不优先适配私有 IPC。按能力验证队列，核对消息 ID，分别显示已入队、执行中、完成和送达未知 |
| [终端与迁移](https://github.com/nwverse/persona/blob/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/docs/integrations/codex.md#standalone-tui-takeover) | 能控制的终端窗格有输入和屏幕交互路径。独立进程迁移还要确认退出、释放写入权、恢复原线程 | 不自动敲键、不主动退出进程。无可靠通道时保留只读、回原窗口和用户主动创建分支 |
| [Claude 本人输入与 Peer](https://github.com/nwverse/persona/blob/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/integrations/claude-code-plugin/README.md) | 已加载插件且身份可信时，插件把本人输入交给原 Claude 会话。自动化和转述保留跨会话来源 | 优先在隔离会话验证本人输入插件，按会话启用。只接受已认证本人主动提交的内容。插件缺失时标明转达，不提升来源权限 |
| [实时输出与审批](https://github.com/nwverse/persona/blob/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8/server/internal/node/codex_remote.go#L1741-L1819) | 用原生事件显示进行中的内容，结合历史记录恢复，并消除已在其他客户端处理的审批 | 当前轮次和请求状态以原生事件为先，历史只补缺。按线程、轮次和条目标识合并。审批只认原请求，失效后撤掉卡片 |

## 推荐验收

在隔离目录中对比原客户端和 Life Agent。以相同模型、推理设置、项目规则和工具配置进行，记录被接收的原文、附件、调用过的工具、最终文件和测试结果。无需追求逐字相同的模型输出。

- 在原窗口约定一个约束并留下未提交的改动，网页继续时要遵守约束，原线程出现同一轮，不能另起分支。
- 执行中分别测试“现在停下”和“做完再检查”，覆盖轮次恰好切换、断线、重复提交以及原窗口先回答审批。
- 发送只有图片里才有的信息，或明确选择技能，确认原生输入包含对应项。只有文本能力时如实提示。
- 对比 Claude 本人输入与自动转述，记录实际来源和处理结果。不得用转述代替审批。

参考 [OpenAI 的 Harness 介绍](https://developers.openai.com/blog/codex-as-a-platform)、[Codex app-server 协议](https://developers.openai.com/codex/app-server/)、[Claude Code 执行循环](https://code.claude.com/docs/en/how-claude-code-works) 和 [Claude Code 跨会话消息](https://code.claude.com/docs/en/cross-session-messaging)。
