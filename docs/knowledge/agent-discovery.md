# 运行工具发现与 Orca 对照

2026-12-22 · [TASK-140](../../tasks/context/TASK-140.md) · [TASK-127](../../tasks/context/TASK-127.md) · [逐项验收](agent-coverage.md)

## 源码首次启动

从新 clone 执行 `make start` 或 `make run` 时，`lifeagent init -source` 会创建配置，同一启动器分别启动 Hub 和本机 Node。两者经本机专用连接通信，[热更新 Hub](../guide.md#更新工作台)保留 Node 和已运行的工具。在已提交的 Git 根目录上自动建立一个启用 worktree 的工作区，名称用实际目录名。首次可用 `PROJECT` 另选 Git 根目录。仅监听回环，默认显示本机原窗口与历史，允许直连有控制通道的会话，消息来源默认关闭。已有配置原样保留。解压测试包没有可信 Git 项目，使用空白初始化和单独选项目的流程。

[原窗口发现](../guide.md#外部会话)与工具初检相互独立。内置节点使用 `node.outside` 的 `disabled: false`、`live_only: false`、`control: true` 和 `local_only: true`。首次启动无需选工具或添加外部窗口所在项目。原进程必须提供控制通道。切换到其他 Hub 时不分享本机的外部会话。切回本机时复用内置节点。旧配置未写 `local_only` 时保持原来的分享范围。

命令发现与可执行状态分开。配置只保存首次发现的项目外命令的目标指纹 `local_tools`。仓库内命令、指向项目的链接、其他项目、切换后的远程 Hub 和变化的命令身份都不能继承本机默认授权。可按项目停用，再启用时重新验证。后装或更新的工具可在新建会话里按项目选用。此范围限制工作台的派发目标，实际执行权限由工具本身决定。

## Windows 查找与授权

优先核对配置中的命令，再查 PATH 和用户安装目录。支持本机 .exe、固定 npm 入口和公网 TRAE CLI 的标准启动器。发现阶段不执行任意批处理，不把用户文字交给命令解释器。项目授权核对命令及其实际入口，需要 Node.js 时同时核对解释器。替换任意入口后重新检测。查看[平台边界与原生回归](windows.md)。

## 哪些工具可以选择

节点在启动及管理者要求复查时并行验证有授权的命令，每项至多约 10 秒。先核对版本格式，再按下表检查，不运行模型，不登记 T3 项目。节点只上报版本与可操作的错误，不上报命令原文或账号信息。结果缓存到重新检测、启停工具或节点重启。通过初检仍需用首轮和续聊确认真实模型可用。

| 工具 | 版本以外的检查 |
| --- | --- |
| Codex | `codex login status` 成功 |
| Claude Code | `claude auth status --json` 成功且 `loggedIn` 为真 |
| Antigravity CLI | 同一配置目录中 `agy login --status` 成功且 `agy models` 有可识别的模型，见[命令参考](https://antigravity.google/docs/cli/reference/) |
| T3 Code | `t3 thread start --help` 有 `--wait` 和 `--json`。仅确认命令能力，无法据此确认服务在线或模型登录。[T3 CLI](https://github.com/pingdotgg/t3code/blob/main/docs/user/cli.md) 的 `status` 只描述服务配置 |
| TRAE CLI | 公网独立命令，排除已知同名程序或编辑器启动器，`traecli login status` 成功 |

「新会话 → 运行工具」「交给 Agent → 自定义」「小刺」「今天」按同一节点与工作区过滤可选项。自动生成的预设使用 `verified_only`，仅在可用时进入候选名单。已有会话保留原运行时。「设置 → AI 工具与项目」与「管理运行工具」保留未安装、未启用、检测失败等原因。登录后点「重新检查」，回到原会话继续，草稿不会自动提交。

通过普通会话初检后仍需核对每项能力。Hub 在 `GET /api/agents` 用 `can_review` 声明该预设当前能否承担只读复核，须同时满足节点支持只读回合、预设可用且运行时支持。团队名单、常驻角色选择和新分配复核职责时的保存检查使用同一个结果。

| `node` 下的工具配置 | 状态与操作 |
| --- | --- |
| 省略、`{}` 或只设路径和模型 | 已登录的工作台或有管理权限的配对手机选择「在此项目启用」即检查命令和当前项目，成功后供该项目使用。不会自动发送消息。管理端可撤销 |
| `enabled: false` | 保留禁用，包括早期模板中写死的关闭项。需在电脑配置里去掉该字段并重启，才能改用逐项目确认 |
| `enabled: true` | 沿用原来节点范围的配置。检测错误可见，修复安装后重新检测。停用需改原配置 |
| 独立节点或切换到另一 Hub | [已配对节点](session-workspace.md) 可按项目直接启用工具，各工作台分别保存。远程 Hub 不继承本机项目授权，旧节点仅展示已有上报项 |

T3 使用命令 `t3`。执行首轮才登记项目，沿用 T3 服务权限。新建普通会话时可填模型 ID，续聊沿用原线程。**按项目允许调用不提供操作系统级隔离**。TRAE 只接公网独立版 `traecli`。发现已知同名程序或 IDE 启动器时先修复安装和 PATH。命令名、版本输出和登录状态不能证明发行来源。确认来源后在执行电脑完成登录，回到原草稿重新检测。不要把登录检查当成已收到模型回复。

## 对照 Orca

依据本地官方源码归档 [stablyai/orca `fd496e6`](https://github.com/stablyai/orca/tree/fd496e64a2379bba808e2b28e904dcfed419b9b9)，包版本 `1.4.214`。本表比较该快照的声明和代码注册，未逐项运行上游产品，也没有使用率数据。

| 口径 | 证据与结论 |
| --- | --- |
| 终端启动 | [`TuiAgent`](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/shared/agent-launch/catalog/tui-agent.ts) 共 47 个标识，含别名和模式。[命令映射](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/shared/agent-launch/catalog/tui-agent-config.ts#L80) 将 TRAE 映射为 `traecli`，Gemini 与 Antigravity 分别映射为 `gemini`、`agy`。目录里没有 T3 Code 独立项 |
| 结构化对话文档 | [Native Chat](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/docs/site/content/docs/agents/native-chat.mdx#L10) 明列 20 种，含 OpenCode 2.x。其他会话可由终端承载 |
| 结构化对话代码 | [目录](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/main/runtime/agent-session/installation/structured-agent-runtime-metadata.ts#L185) 注册 Pi、Codex、Claude，加上 [22 个 ACP 启动项](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/main/acp/launch/acp-launch-registry.ts#L205)。[适配器工厂](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/main/runtime/agent-session/installation/structured-agent-runtime-registrations.ts#L275) 消费同一目录。25 项合并 `opencode2` 别名得 24 种。比文档多 Cline、Devin、CodeBuddy、Qoder CN，是否对每台机器开放仍受版本、位置和安装条件限制 |
| 本项目交集 | 核对 [命令表](../../pkg/firststart/start.go)、[节点注册](../../internal/node/node.go)、[适配器](../../pkg/agent)、[主会话筛选](../../internal/work/assistant_models.go) 和 [Web 类型](../../web/src/types.ts)。共有 Codex、Claude Code、Antigravity CLI 三种，另有 T3 和公网 TRAE。Orca 的终端预设与本项目的完整运行时验收范围不同 |

### 值得补的工具

按本机可验证性、与现有工具的区别和可复用协议排优先级。以下 21 种为结构化注册差集，尚未在本项目接入。

| 顺序 | 工具 | 判断依据 |
| --- | --- | --- |
| 首批 | OpenCode、GitHub Copilot CLI、Cursor CLI、Gemini CLI、Cline | 先用 OpenCode 验证跨工具 ACP 会话和权限。Copilot、Cursor 接入已有开发者账号和项目流程。Gemini CLI 有独立命令，本机已有 0.27.3，可先核对当前版本、账号和兼容性。Cline 见代码注册，先确认最低版本和可用入口 |
| 中文开发工具 | Kimi Code、Qwen Code、MiMo Code、DeepSeek Harness、CodeBuddy、Qoder CN | 先验证命令发现、地区与账号匹配、模型目录、权限和续聊 |
| 其余注册项 | Pi、OMP、Grok、Hermes、Kiro、Goose、Auggie、Factory Droid、Kilo Code、Devin | 按实际安装和用户需求选取。Pi 单独使用 RPC，需要独立验证 |

另外，[终端预设](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/docs/site/content/docs/agents/supported.mdx) 还有 Aider、Amp、Continue、Crush、OpenClaw 等，未在上述结构化目录找到，不计入 21 种。接入前逐个验证新建、原线程追问、取消、审批、只读隔离、模型和失败恢复，不能将启动终端视作全部通过。

## 复用与验证

- Go 标准库包用 `firststart.SourceConfig(root, find)` 生成项目配置。宿主确认 Git 根目录、排除启动目录内的命令并独占写入，节点用 `agent.Verify(ctx, runtime)` 检查已授权工具。发现与授权复用 `firststart.Tools()`、`tool.Find(path, agent.PublicTraeCandidate)` 和 `firststart.Grant`。宿主传入 CLI 判定函数、真实工作区与受控数据目录。`Grant.Key()` 绑定节点、项目名称及路径、工作树模式、命令路径、解析路径和文件元数据。文件更新后需重新确认。指纹用于核对目标，管理权限由 Hub 单独校验。
- Hub 在 `GET /api/nodes` 和 `GET /api/assistant` 上报状态。`POST /api/nodes/tools` 按项目接收节点、工作区、固定运行时、动作和确认指纹。整台本机节点复查只传 `{"node":"local","action":"refresh"}`。`enable`、`disable`、`refresh` 都不会派发消息或注册项目。授权变更位于节点数据目录的 `runtime-access/`，已绑定工具用 `.disabled` 记录本项目停用，其他工具用显式确认文件，不改 YAML。排队任务取得执行名额后重新检查。
- Web 用 `runtimeRows(target, allowed)` 合并状态，`<RuntimePicker>` 接收菜单、对话框、工具名、说明及更新回调。依赖 React、lucide-react 和局部样式，[宿主](../../web/src/components/RuntimeTools.tsx) 负责 API 和展示文案。移动端走同一组件和配对通道。
- 单包与宿主回归见 `cmd/lifeagent/init_test.go`、`pkg/agent/verify_test.go`、`web/scripts/ux-firststart.mjs`、`pkg/firststart/discovery_test.go`、`pkg/agent/trae_public_test.go`、`internal/node/tools_test.go`、`internal/api/tools_test.go` 和 `web/tests/runtimePicker.test.mjs`。真实服务、设备、登录和回复的验收范围以任务记录为准。
