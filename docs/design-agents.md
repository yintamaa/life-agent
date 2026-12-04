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

  不合法的动作不执行，问题带进下一轮让它改，最多连续 2 次。不走工具调用的原因和团队模式一样：主会话每派一次活就调一次命令，会让你被审批淹没；Codex 的沙箱也不能联网回调 hub。
- **只读，且不打扰你**：小刺的每一轮都带 `TurnReq.ReadOnly`。节点只放行只读工具和固定的只读命令（`node.DecideReadOnly`），其他调用直接拒绝，不发审批，拒绝原因提示它“要执行就派便签”；Codex 用 `read-only` 沙箱。2026-12-04 真机发现 haiku 会跑无意义的 `echo` 并因此卡在审批上，之后才加了这条。
- **督办**：便签任务一轮结束（完成、失败、被停、用户在待办里关掉）时，hub 把便签状态和一行督办存到小刺身上，10 秒内的变化合并成一轮交给它。小刺正在想事情时先存着，等这一轮结束再交。完成的便签把 Agent 的结果和完成标准一起交过去。
- **每一轮都带“当前便签”快照**：重启、换代之后，小刺也不会按过时的状态行事。
- **你说话时它在忙**：消息进排队（`team.inbox`），时间线上标“排队中”，它这一轮结束后和督办一起送达。
- **什么时候找你**（推送 `assistant`）：
  - 小刺判 `needs_user`；
  - 打回超过 `assistant.max_rework` 次（默认 2）；
  - 任务被停止（停了就不自动重启）；
  - 进行中的便签 `stall_minutes`（默认 20）分钟没有任何事件。

  等待审批的便签不算卡住，那本来就该你动手。小刺验收通过时推一条 `assistant_done`；小刺自己的每一轮和便签的每一轮都不再走通用的“任务完成”推送，免得刷屏。
- **你也可以直接动便签**：通过、取消、让它继续（可附一句话）。结果会作为督办告诉小刺，它不会再重复处理。
- **换代**：小刺跑满 `assistant.handoff_turns`（默认 40）轮后，界面提示换代，必须你点。新一代收到交接说明（没关的便签、上一代最后对你说的话、没回复的消息和督办），先报个到，这一轮不派新活；旧一代标 `retired` 并关闭，便签改挂到新一代。比 agent-dock 简化的地方：只按轮数提示，没有按上下文占用、压缩次数算“年龄”，也没有交接仪式的逐步回滚。
- **配置**（`config.yaml` 的 `assistant:`）：`agent`（不填用 `team.lead`，再不填用第一个可用预设）、`max_open`（默认 8）、`max_rework`、`stall_minutes`、`handoff_turns`。

真机验证（2026-12-04）：hub 自带节点，两个 Claude Code（haiku）预设，一个临时仓库。让小刺“在 README 末尾加一行并提交”：
- 小刺一轮就派出便签，写了 5 条可检查的完成标准；
- Agent 做完（中间批准了 3 条命令），便签进入待验收，10 秒后督办送达；
- 小刺逐条给出证据后验收通过，并主动指出两处和原话不一致的地方：多加了一个空行，分支名不同。

这次验证还暴露并修复了三个问题：只读限制、验收措辞和完成标准对不上、按回合推送刷屏。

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
