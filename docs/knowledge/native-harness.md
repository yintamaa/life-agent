# 让原会话执行用户的请求

2026-12-14 [评估](../../tasks/context/TASK-033.md)，2026-12-15 [接入验证](../../tasks/context/TASK-035.md)和 [Persona 适配](../../tasks/context/TASK-037.md)。本文区分现有行为和方案建议。当前操作说明见[协同设计 3.7](../design-agents.md#37-你自己开的会话外部会话)。

## 判断标准

原生 Harness 负责组织上下文、调用模型、选择和执行工具、请求审批、检查结果、管理压缩和后续轮次。Life Agent 负责把输入交给指定的会话、呈现过程、传回用户决定。衡量接入质量时，先问四个问题。

1. 谁运行下一步？应由 Codex、Claude Code 或 agy 的原生执行循环运行。
2. 哪个会话在执行？在线直连要求原实例和原线程。退出后恢复可以保留历史，但未必保留运行中的工具、待确认请求或编辑器状态。分支使用新 ID。
3. 谁在发言？本人输入、Agent 转述、转发的群消息、工具审批要分别处理。原文中的“同意”不能代替一次具体的权限决定。
4. 何时生效？马上改变当前工作、排入下一轮、回答某项请求是三种不同操作。没有明确回执时，不能用另一条路径自动重发。

相同模型和相同历史不保证相同结果。应核对实际的模型与推理强度、协作模式、目录、项目指令、工具、技能、权限、附件和客户端附加的编辑器上下文。不能假设模型天然看得到桌面选择区、图片或尚未保存的内容。

## Life Agent 当前行为

- [Codex 控制](../../internal/node/control_codex.go)在同一节点的默认 app-server 上共享 WebSocket，按 RPC 编号匹配回执，按线程分发事件和审批。打开面板后查已加载列表，再用原 ID 加入。两步之间仍有卸载竞态。`excludeTurns` 仅影响响应体积。断开单个线程时取消其订阅，最后一条断开时关闭连接。来源为 VS Code 但启动方是 TUI 时统一标记 Codex。
- [原生输入与事件](../../internal/node/control_native.go)保留文本，支持 JPEG、PNG 和从原工作目录的 `skills/list` 选取的已启用技能。图片使用原生 `image` 数据 URL，技能只提交选择 ID，发送前节点重新解析，网页无法直接指定节点文件路径。沿用原模型、推理强度和沙箱。
- 空闲用 `turn/start`，运行中可选带 `expectedTurnId` 的 `turn/steer` 或实验性的 `thread/queue/add`。队列要求返回非空提交 ID 且 `clientUserMessageId` 匹配。队列变化后查原生队列数量。排队不能原子绑定轮次，回执只确认入队。失败保留当前面板草稿，不自动重发。
- 轮次、当前工具、输出增量与审批直接取自原生通知。当前可见面板在执行中约每 250 ms 读一次内存快照，空闲降频。只预览当前输出项的前 64 KiB，完成后由原记录接续。记录延迟时可能短暂空白。不要按单个增量触发全节点扫描。
- [Claude 转达](../../internal/node/control_claude.go)保留跨会话来源，依据新增队列或 Peer 记录核对收取。停止为优先消息，转发新审批与问题需要单独的 Hook。
- [Claude 本人输入](../../integrations/claude-code/hooks/register.ts)可以单次加载或安装为本机自动加载插件，仅支持已有 Peer 接入、具备模块能力的 macOS 或 Linux 本机 Claude。插件轮询本机私有 socket，[节点](../../internal/node/control_owner.go)核对系统提供的对端 PID、会话 ID 和单次回执。仅向直接访问本机的同源页面开放手动提交，沿用 hub 信任本机进程的假设。代理、脚本令牌、远端节点和自动化不走该入口。插件不处理权限、斜杠命令或其他会话。原窗口在忙时可能延后接受，超时不要重复提交。
- [agy ACP](../../internal/node/control_agy.go) 复用 Persona 的 `AgyAcpClient` 和 `PromptSession`，按原 ID 使用 `session/resume`。配置见[协同设计 3.8](../design-agents.md#38-antigravity-cli)。一个连接持有一个原生子进程，发送和审批绑定连接令牌、轮次和请求 ID。发送回执代表写入 ACP，`end_turn` 也可能只返回账号验证提示。当前连接在内存保留最后一条回复，页面与历史末条去重。独立终端没有共享此 stdio 通道。原生问题和计划按上游映射，普通回答与批准操作分别校验。
- [agy 终端](../../internal/node/agyterminal/)改编自 Persona 的 `agyoutside.go` 和 `agyinput.go`。[设置交互终端](../guide.md#终端直接运行-agy)后，`agy` 默认调用 `lifeagent agy`，只连接配对的子进程。启动器为子进程创建一次性连接凭据，节点只通过当前用户的私有 Unix socket 提交限定操作，不读其他进程的环境。每次都核验 presence 持有者和数据库占用，仅访问本子进程的回环服务。使用内部接口，升级 CLI 后需重验。没有配对、目录或记录时不发送。终端请求回执不代表模型已执行完毕。
- agy 1.5.30 会把进程当前目录记入工作区。必须在原目录启动，避免临时日志目录成为第二个工作区。恢复前、恢复后、发送和批准时核对数据库与 presence 文件的持有者，和本节点的任务执行相互排斥。检查无法原子阻止外部程序随后打开同一 ID。
- 平台任务由节点管理。支持插话的本机普通 Codex 任务使用[每轮独立的 stdio app-server](../../pkg/agent/interactive.go)，其他执行路径包括 [codex exec](../../pkg/agent/codex.go) 和 [claude -p](../../pkg/agent/claude.go)。不要把平台执行路径用作在线直连失败后的隐式重试。

### agy 打开时能连，空闲后只读

[本机复现](../../tasks/context/TASK-164.md)中，agy 1.6.4 会在空闲时释放对话数据库，同时继续持有原终端的 presence 锁。旧执行器合并查询两条路径时，`lsof` 可返回已有锁的进程且退出码为 1。核对 `make hub-status` 和 `make node-status` 中实际处理原窗口的版本。只热更新 Hub 不会更换早期常驻节点。首次迁移见[工作台更新](../guide.md#node-配置热加载与代码更新)。

节点用 `localproc.FileOwners` 的同批结果判断唯一终端。登记和数据库必须是普通文件，锁持有者唯一，数据库可以无人持有或由同一进程持有。配对目录和连接须通过本机权限检查。启动器在每次操作时再独立复核，锁丢失、冲突、连接变化或已改用其他原生会话时拒绝旧输入。不会去读取已运行进程的环境来补配对。

旧节点不提供只读原因时，页面按本次打开后的连接记录区分从未连接和刚刚断开。发送中断时先核对原终端，恢复连接不重发内容。未配对的旧窗口要退出后按原编号恢复，已配对的终端在工作台升级时可保持打开。

### 能看见进度却没有「停止本轮」

「该线程不在共享 Codex 服务中」表示节点已查询共享服务的 `thread/loaded/list`，返回列表里没有这个线程。原窗口发现依据持锁进程和会话文件，能读到进度并不保证能控制该轮。独立原窗口只有连接成功且在执行或等待处理时才显示停止按钮，实际提交还要核对当前轮次。

从工作台发起的任务，电脑打开「查找会话」，手机点「会话」，选「进行中」，按工作区和节点找平台记录。点输入区发送键原位的方块「停止本轮」，或在输入框按 Esc。旧原窗口链接若能唯一匹配运行任务，点「查看任务」回到该入口，原窗口不再提供另一套停止按钮和快捷键。等待审批的任务查「等你」。独立窗口未连接时回到实际启动它的客户端操作。「断开连接」只解除 Codex 订阅。

旧版会将部分 `originator=life_agent`、`source=vscode` 的平台任务也列为「VS Code」原窗口。诊断时按节点、运行工具和原生会话 ID 对照，不能只凭标题或来源标签判断。见 [TASK-130](../../tasks/context/TASK-130.md) 和[列表去重范围](session-finding.md)。

## 复用边界和恢复行为

- [通道能力](../../internal/node/control_features.go)通过 `control.features` 发布。界面据此决定附件、技能、排队、实时预览和恢复方式。新页面对旧节点仅在缺少该字段时采用通道默认值。本人输入、轮次和审批取自实时校验，节点独立校验动作。

- [原会话协议包](../../internal/node/persona/)和 [Claude 插件](../../integrations/claude-code/)改编自 [Persona adb7866e8a](https://github.com/nwverse/persona/tree/adb7866e8abf66e5e0380132ccdaf3a3e0a098e8)。各目录保留上游 MIT 声明。复用原生协议逻辑，运行时无需安装 Persona。传输、身份核验、审批和会话选择留在 Life Agent。
- 协议包按通道、操作和忙闲状态选择一种路径。Codex 只合并同一连接上同时发起的加载列表查询，分页游标循环时终止。中途加入活跃线程时只读取最新一轮的元数据，若查询期间已收到新轮次或结束事件，优先使用事件。未取得轮次 ID 时禁止盲目追加和中断。
- [重连](../../internal/node/control_recover.go)仅针对节点运行期间意外失联的已有订阅。5 分钟内重新发现在线线程后最多并发加入 4 条。失败后从 30 秒开始指数退避并加入随机延时。Codex 要求线程仍然加载，Claude 要求会话、进程、启动时间及 Peer 路径匹配，agy ACP 要求仍是原工作区、已停止且未被占用。只恢复原通道，成功后换发连接编号。若 ACP 中途失联，页面提示核对历史。只恢复订阅，旧指令、审批和草稿都不会自动发出。手动断开、停止重连、明确关闭线程或重启节点会结束当前订阅意图。
- Claude 插件 0.2.1 观察主会话的轮次，忽略子 Agent。仅在本机页面能核实插件和轮次时提供「停止本轮」。插件再次比对会话、轮次和截止时间后调用 `$.turn.abort`。失败不会转成普通消息。没有插件轮次时「请求停止」仍是 Peer 优先消息。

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
