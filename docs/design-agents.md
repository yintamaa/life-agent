# 设计：多 Agent 协同与工作能力

> 状态：**第一版已实现**（2026-11-19）；**团队模式已实现**（2026-11-23，见 3.5）；**小刺主会话已实现**（2026-12-04，见 3.6）。四个待决问题的结论：
> - 运行时：Claude Code + Codex；
> - 执行位置：一开始就做 node 模式；
> - 第一个入口：消息一键转任务；
> - 放权：执行但每步审批。
>
> 已在真实 CLI 上验证：Claude Code 的批准和拒绝两条路径、会话续接；Codex 两轮续接。

## 1. 目标

life-agent 是**个人工作平台**，由两块能力组成：

- **信息入口**：已有。把微信、飞书、QQ、邮件收进一个收件箱，分拣出"需要看"和"线上告警"。
- **干活的能力**：本文。把事情交给 Agent 去做。Agent 跑在你的各台机器上，带着你的 skills，进度和审批在所有设备上实时可见。

两块能力在一个闭环里串起来，这也是我们和竞品的根本区别：

```
  IM 消息 ──► 分拣 ──► 任务 ──► 派给 Agent（某台机器、某个工作目录、某套 skills）
     ▲                                  │ 实时进度 / 审批请求（手机、电脑同步）
     └──────── 起草回复，你确认后发回原会话 ◄──┘
```

几个典型场景：

| 场景 | 入口 | Agent 做什么 | 回到哪里 |
|---|---|---|---|
| 线上告警 | 告警栏里的机器人卡片 | 跑诊断 skill（如 `alarm-auto-diagnosis`、`grafana-dashboard-inspection`），产出诊断结论 | 你确认后回复到告警群 |
| 有人 @你提需求 | 「需要看」里的一条消息 | 读上下文（同一会话的历史、全文搜索的相关讨论），在对应仓库里改代码或写方案 | 起草回复，附上 MR 或文档链接 |
| 你自己发起 | 任务看板，或直接和主 Agent 对话 | 拆解成子任务，分派到不同机器上并行执行 | 看板和消息里同步 |

## 2. 设计原则

1. **不造 Agent 运行时。** 直接驱动你已经装好、登录好的 CLI：Claude Code、Codex 等。这和 Multica、botmux 的做法一致。
2. **hub 只负责编排，执行留在节点上。** 代码、凭据和 CLI 都留在执行它的机器上。公司代码只在工作电脑上跑，hub 上只有任务元数据和事件流。
3. **节点是统一概念。** 每台机器上跑同一个二进制的 `node` 模式，同时承载连接器（这台机器上的 IM，比如工作电脑上的飞书）和 Agent 运行时（这台机器上的 CLI 与代码仓库）。上一轮规划的"agent 模式"并入这里。
4. **多端同步复用 v1 的机制**：变更序号、断线补齐、操作幂等、先到者生效。Agent 会话的事件流和收件箱走同一套。
5. **默认需要你审批。** 有副作用的操作（发消息、写远程、执行危险命令）都要求批准；放权要显式配置。

## 3. 架构

```
                        ┌───────────── hub（常开 Mac）──────────────┐
  手机 / 电脑 ── Tailscale ─►  收件箱 · 任务 · 会话事件流 · 审批 · 调度  │
                        └────────────▲───────────────▲─────────────┘
                     node 主动外连 WS │               │
              ┌──────────────────────┴──┐   ┌────────┴─────────────────┐
              │ node: 工作电脑            │   │ node: 常开 Mac（与 hub 同机） │
              │ · 连接器：飞书             │   │ · 连接器：微信、邮件、QQ      │
              │ · 运行时：Claude Code、Codex│   │ · 运行时：Claude Code        │
              │ · 仓库：公司代码 (worktree) │   │ · 仓库：个人项目             │
              └─────────────────────────┘   └──────────────────────────┘
```

### 3.1 node ↔ hub 协议（借鉴 botmux 隧道和 OpenClaw 帧格式）

- **连接**：node 主动拨 hub 的 `wss://…/api/node`，用 Bearer token 认证（v1 已有 `auth.tokens`）。
  - 重连：并行拨号、30 秒心跳发现假死连接、指数退避。
  - 同一个 node 重复连上时，踢掉旧连接（WS 关闭码 4001）。
- **帧格式**：JSON 文本帧，分三类：
  - `req` / `res`：hub 调用 node，比如启动会话、发送输入、取消、发 IM 消息。
  - `event`：node 上报，比如会话输出、审批请求、IM 消息入库。
  - 有副作用的请求都带幂等键。
- **上报可靠性**：node 本地维护一个 outbox（SQLite），事件按序号递增，hub 确认（ACK）后再删除。断线重连后从上次确认的位置续传，补上 botmux 缺的 seq/ack。
- **连接器复用**：现有的 `connector.Sink` 接口加一个"远程实现"，把数据经 WS 上报给 hub。连接器代码不用改。

### 3.2 运行时适配

```go
type Runtime interface {
    Name() string                           // "claude-code" | "codex" | ...
    Detect(ctx) (version string, ok bool)   // 在 PATH 里自动发现
    Start(ctx, Spec) (Session, error)       // Spec: 工作目录、prompt、skills、权限模式
}
type Session interface {
    Events() <-chan Event   // 文本增量、工具调用、审批请求、用量、结束
    Send(input string) error
    Cancel() error
}
```

- **Claude Code**：以无交互模式运行，输出为流式 JSON；审批通过 PreToolUse hook 回调 node，node 再转给 hub，推送到手机。实现前要对照官方文档，确认参数和 hook 协议。
- **Codex**：以 `codex exec` 的 JSON 输出模式运行。
- **工作区隔离**：每个任务一个 git worktree，参照你常用的 `wt-*` 目录习惯，避免并行任务互相踩踏。
- **单机并发上限**：node 配置 `max_concurrent`（0 或不填表示不限），超出的轮次在 node 本地按到达顺序排队，hub 上显示为"排队中"，取消会把它移出队列且不再启动。限制放在 node 而不是 hub：资源和订阅速率都属于那台机器，手动任务、团队子任务和续聊走同一个入口，hub 不需要额外的队列和持久化。代价是排队状态只在 node 内存里，node 重启后丢失，和正在运行的轮次一样。
- **skills**：直接复用 `~/project/skill-hub/skills/`。节点上的 CLI 本来就加载这些 skills，任务里只需要指明用哪个。

### 3.3 数据模型（hub）

| 表 | 关键字段 |
|---|---|
| `tasks` | id、title、status（todo/running/waiting_approval/done/failed）、source_conversation_id、source_message_id、node、runtime、workdir、change_seq |
| `agent_sessions` | id、task_id、node、runtime、native_session_id、status、started_at、usage |
| `session_events` | (session_id, seq) 主键、type、payload；一律先落库再推送 |
| `approvals` | id、session_id、request、status、decided_by、decided_at；先到者生效，后到者返回 `already` |
| `nodes` | id、name、capabilities（连接器和运行时清单）、last_seen、version |

`tasks` 也就是侧栏的「待办」模块。和收件箱一样带变更序号，所以多端同步机制直接复用。

### 3.4 调度的分阶段

1. **单 Agent**：一个任务由一个会话完成，你手动选机器和运行时，或者按规则自动分配。比如"仓库 X 的任务派给工作电脑"。
2. **规则触发**：消息命中规则时自动建任务，比如告警栏的某类卡片自动触发诊断 skill。默认只产出结论，不做任何写操作。
3. **主 Agent 拆解（团队模式）**：已实现（2026-11-23），见 3.5。

### 3.5 团队模式

主 Agent 读取任务，拆成子任务，派给分布在不同 node 上的预设并行执行，最后汇总结果。思路借鉴 Persona 的主 Agent 和 botmux 的 lead bot，但编排放在 hub 上，不放在 Agent 里。

```
主 Agent 一轮 ──► ```team-plan``` ──► plan_ready ──[开始 / auto_start]──► running（子任务在各自的机器上跑）
                                                                          │
done ◄── 没有新计划 ◄── summarizing ◄── 本轮子任务全部结束，结果交回主 Agent ◄──┘
               └──► 新计划 ──► plan_ready（下一轮）
```

- **计划是主 Agent 回答里的一个 ```team-plan 代码块**，内容是 JSON：`{summary, subtasks: [{agent, title, instruction}]}`。
  - hub 在主 Agent 的提示里写明有哪些预设、各自在哪台机器、哪些当前不可用。
  - 计划不合法（agent 不存在、超过子任务上限、JSON 坏了）时，hub 把错误发回主 Agent 让它重写，最多 2 次。还不行就把错误显示在计划卡上，交给用户。
- **为什么由 hub 编排，而不是给主 Agent 一个"派任务"的工具**：
  - 不需要改 node 协议，也不需要 MCP；
  - Claude Code 和 Codex 都能当主 Agent；
  - 状态全在 hub 的 SQLite 里（`tasks.team` 和 `parent_id`），重启或节点离线后都能接上：节点重新连上时会补做没完成的状态转换。
- **先确认再执行**：默认出计划后推送"计划待确认"，用户点「开始」才分派。这对应 Persona"改代码前先出计划卡"那一档。勾选 `auto_start` 则直接分派。子任务里的每一步照常审批。
- **轮次**：同一轮内的子任务并行执行，互不依赖；有依赖的放到下一轮。本轮全部结束（完成、失败、取消或关闭都算）后，hub 把每个子任务的结果、状态、工作目录和错误交回主 Agent 的同一个会话。主 Agent 可以给出最终汇总，也可以输出下一轮计划。上限由 `team.max_rounds`（默认 3）和 `team.max_subtasks`（默认 6）控制。
- **主 Agent 忙或离线**：结果先存为 `summary_pending`，等主 Agent 这一轮结束、它的节点重新连上，或者用户点「汇总」时再交过去。
- **用户随时可以和主 Agent 对话**：在计划待确认或已完成时追问，主 Agent 的下一次回答可以修改计划；只是问个问题、没有给新计划时，原计划保留。
- **子任务看不到彼此**：每个子任务的指示必须自包含。每个子任务在自己的机器上有独立的工作目录（worktree 分支 `life-agent/<子任务 ID>`），在结果里报告实际的分支和路径。
- **取消主 Agent 会一并取消正在运行的子任务。** 节点离线、没能启动的子任务记为失败，照样计入本轮结果，主 Agent 可以在下一轮重派。

真机验证（2026-11-23）：hub 进程内的 node `mac` 加一个独立的 `lifeagent node` 进程 `laptop`（走 WS 链路），两个临时仓库，Claude Code（haiku）。主 Agent 拆出两个子任务分到两台机器，确认后并行完成提交，结果自动交回主 Agent 汇总。验证中发现主 Agent 会把自己的分支名写进子任务的指示，因此补上了上面"不要指定分支名"那条规则。

### 3.6 小刺：常驻主会话

团队模式是“一个任务一个主 Agent”，任务结束它就没了。小刺是一直在的那一个：你只跟它说需求，它把事情拆成**便签**派给各台机器上的 Agent，盯进度、逐条验收，只有要你拍板的事才找你。参考 [agent-dock](https://github.com/coding-ax/agent-dock) 的主会话小猫（`3ac4c61`，`apps/server/src/assistant/`），实现按我们的架构调整。代码在 `internal/work/assistant.go`、`internal/store/notes.go`、`internal/api/assistant.go`，界面是 `#/xiaoci`。

```
你 ─► 小刺一轮 ─► ```xiaoci``` start ─► 便签任务（某台机器上的 Agent）
                                       │ 一轮结束 / 失败 / 被停 / 卡住
       小刺一轮 ◄─ 督办（合并成一条）◄───┘
         └─► review：accepted 关闭 · rework 原会话接着改 · needs_user 交给你 · cancelled 取消
```

- **对象**：
  - 小刺本身是一个 `team.role = main` 的任务，当前那一代记在 `cursors(assistant, main)`；
  - 便签是 `notes` 表的一行，字段包括标题、指示、`done_when`（1～5 条完成标准）、Agent、状态（进行中 / 待验收 / 等用户 / 已关闭）、结果（通过 / 取消）、返工次数、最近一次逐条验收；
  - 每张便签对应一个 `team.role = note` 的普通任务（`parent_id` 指向小刺），所以过程、审批、续聊都和普通任务一样，在待办里也能看到；
  - 便签属于 hub，不属于某一代小刺。
- **动作：结构化回答，不走工具调用**。小刺在回答最后输出一个 ```xiaoci 代码块（JSON 数组），hub 校验后执行：
  - `start`：派一张新便签；
  - `review`：带逐条 `checks` 的验收结论，`accepted` / `rework` / `needs_user` / `cancelled`；
  - `message`：给便签的 Agent 发话；
  - `cancel`：取消便签。

  不合法的动作不执行，问题带进下一轮让它改，最多连续 2 次。只认最后一个从行首开始的 xiaoci 块，块后面可以有文字：真实模型经常在动作块后面补一句话，“必须在回答末尾”的写法会把真动作丢掉（2026-12-04 实测）。不走工具调用的原因和团队模式一样：主会话每派一次活就调一次命令，会让你被审批淹没；Codex 的沙箱也不能联网回调 hub。
- **只读，且不打扰你**：
  - 发起小刺回合的所有入口（首轮、督办、普通续聊接口）都带 `TurnReq.ReadOnly`；
  - 节点只放行固定的只读工具（Read、Grep、Glob 等，`node.DecideReadOnly`），shell 一律拒绝（`git`、`rg` 也有能调用外部程序的参数），不发审批，拒绝原因提示它“要执行就派便签”；
  - Codex 用 `read-only` 沙箱；
  - 节点在握手信息里声明 `read_only_turns`，旧版节点会忽略只读字段，hub 拒绝把小刺放到这样的节点上。

  2026-12-04 真机发现 haiku 会跑无意义的 `echo` 并因此卡在审批上，之后才加了这条。
- **验收的硬性规则**（hub 校验，不只靠提示词）：
  - 小刺判 `accepted` 必须给出和完成标准一条对一条的 `checks`，而且全部达标，否则退回让它改。对齐时先按原文匹配，原文对不上而条数一致时按顺序对齐。
  - 转给用户的便签被锁定，小刺不能再验收、发话或取消，只有用户能动。
  - 取消正在跑的便签，要等节点确认停止后才关闭。
- **一轮的答案没处理完之前，小刺算忙**（`team.awaiting`）：防止用户恰好在一轮结束时发消息，新一轮抢先启动，上一轮的动作就丢了。
- **消息不丢、动作不重放**：
  - 送进一轮的消息和督办先移到 `inflight_inbox` / `inflight_signals`，这一轮真正答出来（有新的 `result` 事件且回到空闲）才清掉；没答出来（CLI 崩了、被中断）就退回排队，最多重试 2 次，之后丢弃并在时间线上写明；
  - 每次处理答案前先记下这条 `result` 事件的序号（`applied_result`），再执行动作。同一个答案被重复处理（重启恢复、并发触发）时直接跳过，动作最多执行一次。
- **重启恢复**（每 30 秒检查一次）：
  - 便签任务已结束但便签状态没更新的，补做结束处理；
  - 进行中的便签超过 `stall_minutes` 没有事件的，先停掉任务、标为失败，再转给你；
  - 小刺的回合运行中超过 `stall_minutes`、排队中超过 3 倍 `stall_minutes` 没有事件的，停掉并标为中断，消息按上一条退回排队；
  - 已结束但答案没处理的回合，补做处理。
- **督办**：便签任务一轮结束（完成、失败、被停、用户在待办里关掉）时，hub 把便签状态和一行督办存到小刺身上，10 秒内的变化合并成一轮交给它。小刺正在想事情时先存着，等这一轮结束再交。完成的便签把 Agent 的结果和完成标准一起交过去。
- **每一轮都带“当前便签”快照**：重启、换代之后，小刺也不会按过时的状态行事。
- **你说话时它在忙**：消息进排队（`team.inbox`），时间线上标“排队中”，它这一轮结束后和督办一起送达。
- **什么时候找你**（推送 `assistant`）：
  - 小刺判 `needs_user`；
  - 打回超过 `assistant.max_rework` 次（默认 2）；
  - 任务被停止（停了就不自动重启）；
  - 进行中的便签 `stall_minutes`（默认 20）分钟没有任何事件。

  等待审批的便签不算卡住，那本来就该你动手。小刺验收通过时推一条 `assistant_done`；小刺自己的每一轮和便签的每一轮都不再走通用的“任务完成”推送，免得刷屏。
- **你也可以直接动便签**：通过、取消、让它继续（可附一句话）。结果会作为督办告诉小刺，它不会再重复处理。在待办里直接续聊便签任务，便签也会回到“进行中”。
- **先督办，后改状态**：便签一轮结束时先把督办存到小刺身上，再改便签状态。中间出错时，下一次检查看到便签仍是“进行中”会重做，不会出现状态变了、小刺却没收到的情况。
- **换代**：小刺跑满 `assistant.handoff_turns`（默认 40）轮后，界面提示换代，必须你点。新一代收到交接说明（没关的便签、上一代最后对你说的话、没回复的消息和督办），先报个到，这一轮不派新活；旧一代标 `retired` 并关闭，便签改挂到新一代。比 agent-dock 简化的地方：只按轮数提示，没有按上下文占用、压缩次数算“年龄”，也没有交接仪式的逐步回滚。
- **能看到正在执行的 Agent**（[TASK-005](../tasks/context/TASK-005.md)）：hub 把每个任务最近一步压成一句话存进 `tasks.activity`（`work/activity.go`：工具调用 → “改 work.go”“跑测试”“提交代码”，等审批时是“等你批准：…”，Agent 输出文字或这一轮结束就清空），`tasks.turn_at` 记这一轮开始的时间。同一句话没变时不写库。小刺的 `assistant_actions` 事件带上这次派出的便签 ID（`notes`），界面据此在对话里画实时卡片。界面见 [design-ui.md](design-ui.md) 第 2 节。
- **配置**（`config.yaml` 的 `assistant:`）：`agent`（不填用 `team.lead`，再不填用第一个放在支持只读回合的节点上的预设；页面上显示选中的预设和不可用原因）、`max_open`（默认 8）、`max_rework`、`stall_minutes`、`handoff_turns`。

真机验证（2026-12-04）：hub 自带节点，两个 Claude Code（haiku）预设，一个临时仓库。让小刺“在 README 末尾加一行并提交”：
- 小刺一轮就派出便签，写了 5 条可检查的完成标准；
- Agent 做完（中间批准了 3 条命令），便签进入待验收，10 秒后督办送达；
- 小刺逐条给出证据后验收通过，并主动指出两处和原话不一致的地方：多加了一个空行，分支名不同。

这次验证还暴露并修复了三个问题：只读限制、验收措辞和完成标准对不上、按回合推送刷屏。

### 3.7 你自己开的会话（外部会话）

你在终端、VS Code、桌面 App 里自己开的 Claude Code / Codex，也出现在侧栏的 Agent 列表里，点开能看到实时过程（[TASK-006](../tasks/context/TASK-006.md)，对齐 Persona 的做法）。

- **只读发现，不装 hook**：node 每 5 秒读一次 CLI 自己的文件（`node/outside.go`），不改 `~/.claude/settings.json`，也不往会话里输入任何东西。
  - Claude Code：`~/.claude/sessions/<pid>.json` 是它自己维护的会话登记，有会话 ID、目录、状态。`busy` 显示为“在做”，`waiting`（它自己弹的权限确认或提问）显示为“等你”，`idle` / `shell` 显示为“空闲”。`entrypoint` 为 `sdk-*` 的无头会话不列出，包括我们 node 自己起的 `claude -p`。pid 已退出的登记跳过；pid 被别的程序复用的，用登记里的 `procStart`（UTC，ps 的 lstart 格式）和 `ps -o lstart` 对比识别出来，也跳过。标题取会话记录里的 `ai-title`。
  - Codex：没有会话登记。活着的会话会在 `~/.codex/thread-writer-locks/<thread>.lock` 上被 app-server 持有，用 `lsof` 只读地查。macOS 的 `lsof` 在 `/usr/sbin`，LaunchAgent 的 PATH 里常常没有，所以找不到时会回退到系统目录（`deploy/` 两份 plist 也已补上）；`lsof` 跑不起来时不列 Codex 会话并记一条警告，不会当成“没有会话”。记录在 `~/.codex/sessions/…/rollout-*-<thread>.jsonl`，`originator` 含 `exec` 的（`codex exec`，包括我们自己的）不列出；标题取 `session_index.jsonl` 的 `thread_name`，轮次看 `task_started` / `task_complete`。
  - 两种格式都是 CLI 的内部实现，随版本可能变；解析一律宽松，读不懂的行直接跳过。
- **摘要是增量的**：第一次看到一份记录时读末尾 4 MB，之后每次只读新追加的部分，所以一轮很长的回合不会因为开头滑出窗口而被当成空闲。第一次读的窗口里没有轮次边界时，Codex 会话按“文件 90 秒内还在写”判断在做。
- **重启与历史会话**（[TASK-008](../tasks/context/TASK-008.md)）：节点启动、发现进程退出时以及每分钟，扫描 Claude Code 的 `projects/*/*.jsonl` 与 Codex 的 `sessions/*/*/*/rollout-*.jsonl`。各取最近 200 个可识别会话，按文件修改时间排序。活跃 ID 优先，历史记录不占 50 个实时名额。Codex 锁探测失败时也隐藏其历史，避免把运行中的会话误判为已停。
- **索引**：节点在自己的 `data_dir/outside-index.json` 缓存路径、会话 ID、目录、来源、标题、时间和大小。临时文件权限 0600，同步后原子替换。索引缺失或损坏时从原生文件重建。只打开节点本地扫描发现的文件，正文仍由 CLI 保存。文件删除后下次扫描移出列表。未落盘的输出、末尾不完整的行、内存中的审批和执行进度无法恢复，不自动重跑。
- **上报**：快照有变化，或者距上次上报满 1 分钟时，推给 hub（帧类型 `outside`）。快照不进 outbox，hub 只存在内存里；断线重连后先重发最新的一份再接受新快照，保证顺序。hub 只列当前连接报上来的快照：同名节点换了连接、或 node 离线，旧列表随即清掉。远端快照里格式不对的会话 ID 直接丢弃，界面拼 `resume` 命令时也会转义。“正在做什么”由 hub 用 `work.Activity` 从最近一步算出，措辞和任务一致。
- **看过程**：面板按需请求 `outside_events`，第一次从会话记录末尾读最近约 1 MB、最多 400 条事件，不落库。事件序号是“(行的字节偏移 + 1) × 256 + 行内序号”，之后按序号增量读取，每次返回游标之后的第一页（最多 400 条），中间没有可展示内容的行和超过 8 MB 的行（内嵌图片）会被跳过。工具调用和结果按 `call_id` 配对，并行调用不会串。还没有记录文件的新会话返回空列表。node 只打开扫描时发现的文件，前端传来的 ID 只用来查表。
- **接管会话**：点开空闲会话，选择「接管会话」，输入下一步指令后点「接管并继续」。hub 根据 `outside_id` 和节点名查找会话，节点再次检查状态、目录和历史文件。要求节点支持 `fork_turns`，CLI 支持 `claude --resume … --fork-session` 或 `codex exec fork`。新任务沿用原会话历史，后续追问只续接新 ID。原进程仍在运行，原窗口的权限确认和中断仍需在原窗口操作。已停会话可在「历史会话」选择「从历史继续」，沿用同样的分支和工作区规则，执行前复查原生文件。要保留原 ID，可复制面板中的命令在原机器上恢复。
- **工作目录**：在节点的 `workspaces` 中为原目录配置 `worktree: false` 的工作区，路径与面板显示的目录一致。可保留已有隔离工作区，另加一个不同名称的工作区。两个会话共享目录，请避免同时改同一批文件。需要继续使用原 ID 时，先退出原进程再用面板里的手动续聊命令。
- **配置**：node 的 `outside:`。`disabled: true` 关掉（比如不想让公司电脑上的会话内容经过 hub）。`live_only: true` 只上报实时列表，停止读写历史索引，已有索引不会自动删除。默认会向 hub 上报历史元数据，查看记录需要节点在线。`claude_dir` / `codex_dir` 指定非默认目录，默认取 `$CLAUDE_CONFIG_DIR` 或 `~/.claude`、`$CODEX_HOME` 或 `~/.codex`。
- **已验证**（2026-12-11，本机 Claude Code 2.1.330、Codex 0.177.1）：5 个 Claude Code 和 2 个 Codex 会话都列了出来，状态、标题、当前步骤正确，面板能增量刷新。Codex 的“等你批准”靠 `*_approval_request` 事件判断，**未实测**。

### 3.8 Antigravity CLI

- **调用边界**：按 [Google 官方 FAQ](https://antigravity.google/docs/faq/) 和 [Headless 文档](https://antigravity.google/docs/cli/headless/)，单用户可通过官方支持的接口运行未修改的 CLI。认证由 agy 自行处理。不要提取凭据、绕过官方运行时、将其用作裸模型代理或向多人共享个人额度。
- **发现和回看**：随节点的外部会话发现启用，遵循 `outside.disabled` 和 `outside.live_only`。目录依次取 `outside.agy_dir`、`ANTIGRAVITY_CLI_CONFIG_DIR`、`~/.gemini/antigravity-cli`。使用 agy 自己的持久化索引 `conversation_summaries.db`，从最近 1000 个顶层候选中发现同时有会话数据库和可读日志的记录，最多展示 200 个已停会话。读取 `cache/conversation_metadata.json` 补标题和过滤内部记录，以 `presence/*.lock` 是否被持有判断是否打开。只展示 `brain/<id>/.system_generated/logs/transcript.jsonl` 中用户明确输入和可见回复，跳过系统消息、思考字段和附加元数据。运行状态根据日志推断。这些本地格式在 1.5.30 上核对过，可能随版本变化。
- **执行**：内置节点在 `node.agy` 下设置 `enabled: true` 和可执行文件 `path`，独立节点使用顶层 `agy`。默认不执行。使用官方 `--print`、`--output-format stream-json`、`--sandbox`、`--disable-slash-commands`。沿用本机权限设置，无逐步审批转发，不使用跳过权限的参数，不支持小刺只读主会话。
- **续聊**：可在终端用 `agy --conversation <ID>`。网页直接写入原会话，要求用户明确选择「继续原会话」、原窗口已关闭、单个本地工作目录与节点配置的 `worktree: false` 工作区匹配。节点按会话 ID 互斥，执行前重新检查目录与占用。不要同时在终端打开同一会话。未验证真实模型调用。

## 4. 和竞品的关系（Agent 这一侧）

| | Persona | botmux | Multica | life-agent |
|---|---|---|---|---|
| 任务从哪来 | 和主 Agent 对话 | 飞书消息（一个话题一个 CLI 会话） | issue 看板 | **全渠道消息**、看板、主 Agent |
| Agent 拿得到的上下文 | Inbox 摘要、连接器 | 当前话题 | issue 内容 | **完整的 IM 历史和全文搜索** |
| 结果回到哪 | Persona 客户端 | 飞书卡片 | issue | **原会话**（起草后你确认）+ 看板 |
| 重量 | 重 | 中 | 中重（Postgres，多端） | 轻（单一二进制 + SQLite） |

我们的切入点是**消息驱动的工作**：任务带着完整的消息上下文进来，做完再回到消息里去。

## 5. 实现要点与已知限制

- **hook 不能放行失败的调用。** Claude Code 的 PreToolUse hook 超时或异常退出时，默认不阻止工具调用。所以 `lifeagent hook` 的任何错误路径都输出明确的拒绝并以 0 退出，并且在 Claude 自己的 hook 超时之前给出答复。
- **Codex 没有逐步审批。** `codex exec` 没有让人审批的通道，只能靠 `workspace-write` 沙箱兜底。以后可以接实验性的 app-server，把审批请求也转到手机上。
- **用户自己的 hooks 照样生效。** 每次运行通过 `--settings` 临时注册 hook，它会和 `~/.claude/settings.json` 里的 hooks 合并，而不是覆盖。
- **每一轮都重新传入设置。** 用 `--resume` 续接时，`--settings` 和 `--permission-mode` 不会被恢复，每一轮都要重新传。
- **花费是累计值。** Claude 续接后报告的 `total_cost_usd` 是整个会话的累计花费。

## 6. 下一步的待决问题

1. **node 承载连接器时，飞书数据是否离开工作电脑？**
   - A：工作电脑上的 node 跑飞书连接器，把消息推到 hub 统一存储（实现简单；但数据会到常开 Mac 上）。
   - B：node 本地存正文，只把元数据推给 hub（谁、哪个群、是否 @你、是否告警）；打开会话或搜索时，hub 再向 node 实时取正文（数据不离开工作电脑；实现复杂，搜索要联邦）。
2. **规则触发任务的第一批规则**：比如告警栏里的某类卡片自动触发 `alarm-auto-diagnosis`，只读、只产出结论。
