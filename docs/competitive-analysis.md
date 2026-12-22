# 竞品分析：多端 IM 协同与个人 hub

有关记忆的后续专项核对见 [2026-12-22 小刺、Multica 与 Persona 对照](knowledge/memory-comparison.md)。下文保留早期调研的版本和范围。

> 调研时间：2026-11-18，HappyClaw 于 2026-11-21 补充。调研方式：拉取源码只读分析，关键结论都附了出处文件。没有运行任何竞品代码。
>
> | 项目 | 分析版本 |
> |---|---|
> | [OpenClaw](https://github.com/openclaw/openclaw) | `6b5bc83ae` |
> | [Persona](https://github.com/nwverse/persona) | `9b5038a67`（2026-11-23 复核；此前误用停更镜像 daidr/persona 的 `4aaef55`，见第 7 节） |
> | [botmux](https://github.com/deepcoldy/botmux) | `697de2f` |
> | [botmux-platform](https://github.com/botmux-ai/botmux-platform) | `bd7faf3`（v0.1.0） |
> | [HappyClaw](https://github.com/riba2534/happyclaw) | `d90e9d9`（2026-11-20） |
> | [Multica](https://github.com/multica-ai/multica) | 仅作界面参考 |
| [herdr](https://github.com/herdrdev/herdr) | `e8d7d97`（v0.9.5，2026-11-23 本机安装实测；本文中唯一实际运行过的项目） |
| [T3 Code](https://github.com/pingdotgg/t3code) | `c9e22e5ff4`（2026-11-24，只读源码和文档，未运行） |

## 1. 定位：大家在解决不同的问题

这几个项目常被放在一起讨论，因为它们都有"hub""多端""接飞书 / 微信"这些关键词。但如果问**"消息"在系统里扮演什么角色**，它们的差别就很清楚了。

### OpenClaw：IM 是 AI 助手的"嘴和耳朵"（2026-11-23 起不再跟踪，内容为历史参考）

- **要解决的问题**：让一个 AI 助手同时出现在你的 WhatsApp、Telegram、iMessage、Discord 等渠道里，任何渠道发来的私聊都汇入同一个主会话，助手在原渠道回复。
- **消息的角色**：消息是**和 AI 对话的输入输出**。Gateway 存的是"人与助手"的对话记录（每个 agent 一个 SQLite，事件按序号存储），而不是你和朋友之间的聊天记录。
- **多端**：手机、Mac、网页都是 Gateway 的客户端；手机还能作为 node，向助手提供拍照、定位、录屏等能力。
- **一句话**：**个人 AI 助手的网关**。

### Persona：面向所有人的 SuperAgent，正在补齐"生活"

> 2026-11-23 按最新上游 `9b5038a67` 重写。11-09 以来又有 5,500 多个提交，期间往"生活"方向大幅扩展。

- **要解决的问题**：标语仍是 "One SuperAgent for everything you do"。
  - 主 Agent 拉取上下文、拆解任务，派给各台电脑上的 Claude Code、Codex、opencode 等，手机上看进度、做审批。
  - 新增超级规则 0「Everyone-first」，从开发者工具转向**普通人**。
  - 新增北极星指标：**每天打扰你几次**（越少越好），以及主会话的可用率。
- **消息的角色**：
  - **Inbox**：收集需要你处理的事，由小模型分成"需要你处理 / 知悉 / 噪音"三档。条目只存分诊上下文，即最近 20 条消息或邮件的前 3000 字。来源是飞书、IMAP 多账号、GitHub、iMessage、Telegram、X（仅 @提及）。
    - **新增 iOS 快捷指令「Handle Notification」**：任意通知或短信都能推进来。
    - **源端已处理就自动归档**：依据是邮件 `\Answered`、你本人回复、或待办完成。
  - **知识库存全文（纠正此前的结论）**：
    - 聊天按天写成 `chats/<id>/messages/YYYY-MM-DD.md`，保留 365 天；
    - 来源包括飞书网关、邮件、iMessage、Telegram、Discord；
    - 回填历史需要你审批，有持久化搜索索引；
    - 设计思路是"文件为主、数据库只做索引"。
  - **飞书**：
    - lark-cli 以本人身份读取 @我、私聊、你参与的话题，进入 Inbox，但**不进知识库**；
    - 主仓库文档记录独立网关扩展。公开市场还有 [larkx](feishu-personal.md#persona-公开的飞书个人账号扩展)，能以本人身份接入消息、收件箱和归档。
  - **微信**：仍然只是 iLink bot 通道，改成了公开扩展，**读不到你的微信聊天记录**。
  - **没有**：QQ、WhatsApp、Slack。短信只能在 Mac 上读 `chat.db`。
- **生活能力（新增大量内容）**：
  - **健康**：读手机里的步数、能量、营养、心率、睡眠、体重，最多 90 天，还有体能训练。iOS 运动后自动出报告。体检 PDF 逐项做跨年对比，有独立的 Health 空间。
  - **位置**：只做按需定位、附近地点、路线；按地点提醒交给系统围栏。**不保存轨迹，没有足迹。**
  - **日历、通讯录**：可读可写，写操作逐条在手机确认。提醒能导入为待办。
  - **智能家居**：HomeKit；另有 Home Assistant 扩展。
  - **简报与回顾**：工作日 09:00 早报（待办、日程、待回消息、提醒）。Watch 全天录音、手机本地转写，晚上生成每日回顾。
  - **没有**：消费、账单、快递、出行、天气、生活订阅。
  - **敏感信息分类**：health、finance、relationships、emotion、legal_id 按场景限制外发。
- **多端**：
  - 客户端：iOS、iPad、Watch、Android、HarmonyOS、CarPlay、Web、Electron 桌面（原生 Mac 冻结）。
  - 推送：APNs 中继（HPKE 加密），新增 VoIP"紧急来电"和 Web Push。
  - 实现（2026-12-02 读 `601daadc10`）：iOS 系用 Swift 6 + SwiftUI（XcodeGen，最低 iOS 18.6），含手表、小组件、实时活动、分享和通知扩展、CarPlay、Siri、Vision Pro，用到 HealthKit、HomeKit 权限，经 TestFlight 公开测试版分发；Android 用 Kotlin + Jetpack Compose（最低 Android 11），靠前台服务、忽略电池优化、开机自启和长连接保持在线，不依赖推送账号，**不读短信和其他 App 的通知**（清单里没有 `READ_SMS` 和通知读取服务）。源码直接统计（含测试）：apple 约 77 万行、android 约 66 万行、harmony 约 13 万行、web 约 83 万行。我们的取舍见 [tech-stack.md](knowledge/tech-stack.md) 第 2 节。
  - 同步：断线续传窗口不变；新增多 hub 分组和 Rust 共享同步核心。
- **审批与编排**：PreToolUse 先答者胜；审批卡加"有疑问"按钮；常驻授权按目录、Git 身份和动作（merge、push、deploy、send、spend）限定范围；同一答案出现 3 次就建议生成规则；leader 会话、A2A。
- **代价**：极重（多端原生、Postgres、hub 与 manager 双进程），迭代极快（每天 300～470 个提交）。
- **一句话**：**面向普通人的多端 SuperAgent，工作收件箱加正在补齐的生活能力（健康、日历、家居、回顾）**。

#### 评价：读官方介绍文档后（2026-11-23）

> 来源：飞书文档《Persona：一个 SuperAgent，搞定你的所有事》（revision 16）。

文档里新增的技术细节：
- **主聊天就是一个 headless Claude Code**：跑在 hub 机器上，stream-json 常驻；空闲 20 分钟回收，下一条消息用 `--resume` 恢复，新聊天直接用预热好的备用进程。可以换成 codex app-server 或 Agent SDK。
- **按成本分三档**：即时操作直接调工具；只读任务自动开始；要改代码或第一次进某个项目时，先出计划卡等用户点 Start。主聊天可以代答 Agent 的普通提问，权限请求和计划审批不代批。向用户的提问最多挂 2 小时。
- **herdr**：能识别 Agent 的终端复用器。node 通过它的 socket API 读屏、发键，不改 Agent 本身；Agent 停下等人时 0～0.35 秒推到手机。你在电脑前看到的就是手机上那个会话。
- **hub 和 manager 为什么分开**（2026-11-23 读 `6c2583d` 的 `docs/server/architecture.md`、`server.md`、`assistant/managers.md`）：
  - **hub 只管通信**：对 App 的 API、配对鉴权、长连接、推送和转发。它不调模型，代码里不允许出现模型 API 地址。
  - **manager 管业务**：主聊天、Inbox、待办、知识库、邮件、扩展，以及经 SSH 拉起各台电脑上的 node。
  - **主要原因是一个 hub 能挂多个平级的 manager。** 每个 manager 都是完整的助手，有自己的 Postgres、电脑、数据源和知识库，hub 从不碰它们的库。manager 可以跑在另一台电脑或容器里。hub 按数据归属转发请求，列表接口由它合并，每一项都标明来自哪个 manager。
  - **其次是公网入口要小而稳。** hub 和 manager 的程序互不链接对方的代码；hub 能响应的路由和能有的数据表都写在白名单里，超出就让测试失败；设备凭据只留在 hub。两个进程各自重启。
  - **这是一步步演进来的**：早期 manager 是 hub 的子进程，老安装至今如此；业务路由先标上"正在迁往 manager"再逐条搬走；新安装才默认是两个服务。
  - **对我们**：现在不拆。单用户、单 hub、不对公网，拆了只会多一套总线协议和两个数据库。可借鉴的是"按数据归属转发"，见第 6 节。
- **知识库不用向量库**：靠 rg 做多关键词逐行匹配，42 万行、25 MB 搜一次约 150 ms，代价是没有语义召回。身份线索先做 HMAC 再存。
- **扩展**：约 26 个扩展点，清单里有未知字段就拒装；Linux 用 bwrap + systemd-run 做沙箱（默认 1 GB 内存、1 个核，看不到 home），macOS 用 sandbox-exec；扩展拿不到模型 key，由 manager 代调；官方目录用 ed25519 签名。
- **工程**：约 58% 的提交带 Claude 共同作者署名；三端读同一批 JSON 夹具，保证行为一致。

判断：
1. **"面向普通人"和真实门槛对不上。** 用起来要一台常开的机器、Docker、`curl | sh`、iOS 26 TestFlight，外加 Claude Code 订阅。文档里"一天里怎么用"的五个场景全是程序员的一天（兼容旧接口、审 PR、dev server、批计划）。普通人的故事在文档里一个也没有。实际用户是手上有多台机器的重度开发者。
2. **铺得太宽。** 从手机到 Agent 要经过 hub、manager、node、herdr 四层，客户端覆盖 Vision Pro、CarPlay 和 Watch，扩展点 26 个。这么大的面主要靠 Agent 每天几百个提交撑着，深度和稳定性存疑。文档没给任何可靠性数据，也没提北极星指标"打扰次数"的实测值。
3. **"共享上下文"说得比做到的多。** 飞书走 lark-cli 不进知识库，另有网关扩展和通过第三方 Web 客户端接入的公开 larkx 扩展可归档消息。在公司环境下，这等于把公司数据落到个人 NAS 上，是合规风险。微信聊天记录、QQ 都没有，对中文用户来说"搞定你的所有事"缺了最大的一块。
4. **秘书模式有两个隐患。** 一是秘书和 N 个 Agent 共用同一份订阅额度。二是代答技术问题容易把错误自信地传下去，"普通提问"和"需要拍板"的边界又是模型自己判断的。
5. **做得对、值得抄的地方**：hub 只管通信、业务全放 manager；知识库文件为主，用 rg 检索；Inbox 拿不准就算需要处理，模型不可用时有规则兜底；对外动作必须确认；扩展拿不到 key；跨端共享夹具。

对我们的意义：差异点不变，仍然是微信/QQ 全文、短信和邮件里的生活事务、单二进制。可以直接借鉴的有：三档成本、"提问 2 小时超时，用户一开口就撤回"、扩展拿不到 key。

和我们的关系：Persona 是**最主要的竞品**，"生活"方向开始正面重合。我们仍然明显不同的地方：

1. **微信全文**（解密本地库）和 **QQ**（NapCat）：Persona 完全没有。
2. **飞书以本人身份全量同步并可搜索**：Persona 的 lark-cli 路径不归档，另有网关和公开 larkx 扩展可归档。
3. **从短信和邮件识别快递取件码、银行动账、账单、行程、订阅**：Persona 没有。
4. **轻**：单一二进制加 SQLite，对比它的多端原生加 Postgres。

### botmux / botmux-platform：IM 是"远程终端"

- **身份与发送（2026-12-14 补充）**：[按触发人鉴权](https://github.com/deepcoldy/botmux/blob/a660149fa93691a0a975d6264f64dd9ce5079a1a/docs-site/docs/zh/bots-json.md#L556-L575)决定本轮工具使用谁已有的授权。普通回复用机器人。[真人发送](https://github.com/deepcoldy/botmux/blob/a660149fa93691a0a975d6264f64dd9ce5079a1a/docs/plugin-im-user-bridge.md)由独立插件实现，[Open Lark 插件](https://www.npmjs.com/package/@botmux-ai/plugin-open-lark)要求已有获授权的服务。仅安装 botmux 无法获得飞书本人发送权限。

- **要解决的问题**：把飞书变成编码 CLI 的遥控器。每个私聊、群或话题对应一个 Claude Code / Codex 会话，终端输出实时渲染成飞书卡片，手机上也能接着写代码。
- **消息的角色**：
  - 飞书消息是**给 CLI 的指令**。
  - 消息的权威数据就在飞书本身，会话状态存在各机器本地的 SQLite。
- **多端**：
  - 单机模式：飞书卡片、网页终端、本地 tmux 三端看到的是同一个进程。
  - 多机模式：platform 让每台机器主动外连，形成反向隧道，再用飞书登录统一入口。
  - platform 本身**只存元数据，不存消息**。
- **一句话**：**飞书遥控编码 Agent，platform 是多机入口**。
- **上手体验**（2026-11-23，用户亲自试用）：感觉"重"，dashboard 太复杂。对比同一天试的 herdr：一个二进制、一个终端界面，状态一眼能看清。我们的 Web 端要引以为戒：首页只回答"哪些要我处理、哪个 Agent 在等我"，其余功能收到二级页面里。

### HappyClaw：IM 是 Claude Code 工作台的"前门"

- **要解决的问题**：把 Claude Code 运行时包装成一个自托管、常驻在线的**多用户**服务。你可以从网页（PWA）或 8 种 IM 机器人使用同一套智能体、工作区、Skills 和定时任务。它默认面向多人，内置计费和兑换码，也有单人模式。
- **消息的角色**：消息是**发给智能体的指令**。8 个渠道全部以 **Bot 身份**接入，未绑定的会话保持静默：
  - 微信走官方 iLink Bot，只能和 Bot 一对一私聊，没有群聊；
  - QQ 走官方 QQ Bot API，只收私聊 Bot 和群里 @Bot 的消息；
  - 飞书用自建应用的租户 token；
  - WhatsApp 虽然扫码登录个人号，但代码主动丢弃了历史同步消息和未配对的会话。

  它存的是**已绑定会话里你和智能体的对话全文**，聊天消息没有全文搜索（FTS 只建在 Workspace Memory 上）。
- **Agent 侧**：
  - 运行时是 Claude Agent SDK，`permissionMode: bypassPermissions`，**没有逐次工具审批**。唯一的人工审批是团队模式里把 work item 从只读放开为可写。
  - 执行环境：宿主机，或 Docker 沙箱（普通成员强制使用 Docker）；宿主机工作区是 git 仓库时，每个会话一个 git worktree。
  - 团队模式下，一个 router 会话负责路由，每个任务开一个 worker 会话。
  - **没有远程节点**，只能单机执行。
  - Codex 不是运行时，而是一个把 ChatGPT 订阅转成 Anthropic 接口的网关。
- **代价**：TypeScript / Node 单体，约 2100 个文件、非测试代码约 37 万行，迭代极快（两个月约 180 个 PR）。多用户、ACL、计费这一整套能力，对个人用户来说用不上。
- **一句话**：**多用户的 Claude Code 工作台，Web 和 8 个 IM 机器人都是它的前门**。

它和我们的重合度是几个项目里最高的：都接了微信、QQ、飞书，都把 Claude Code 当执行引擎，都有任务和 worktree。但两边对消息的立场正好相反：

- **HappyClaw**：别人 @你的 Bot，Bot 帮你干活；
- **life-agent**：你和别人的全部聊天本身就是数据，从里面挑出要干的活，派给 Agent。

### Multica：任务看板，不涉及 IM 聚合

把编码 Agent 当队友，分配 issue、跟踪进度。我们只借鉴它 Linear 风格的界面，不借鉴产品定位。

### herdr：编码 Agent 的终端运行时（不是竞品，是可选的底座）

> 2026-11-23 用官方安装脚本装到 `~/.local/bin`（macOS 14 上 Homebrew 已不提供 bottle，源码编译又报错），在独立的 `probe` session 里无头实测，测完已删除。

- **要解决的问题**：在一个终端里同时管很多个编码 Agent。
  - 布局和 tmux 类似，分 workspace、tab、pane 三层；server 常驻后台，关掉客户端或断开 SSH，Agent 照样在跑。
  - 可以把多台 SSH 机器放进同一个窗口。
  - Rust 单二进制，22 MB，Apache-2.0 许可。
- **核心能力**：认出 pane 里跑的是哪种 Agent（支持 24 种），并标出 working / blocked / idle / done。Agent 停下来等人时，马上能看到是哪一个。
- **实现方式是读屏。**
  - 每种 Agent 一份 TOML 规则，匹配 OSC 标题、底部几行的正则和提示框区域。
  - 规则从 `herdr.dev/agent-detection/` 单独下发，带版本号。Agent 的 UI 改版时只更新规则，不用发新版本程序。
  - `agent explain` 会给出命中的是哪条规则，以及作为证据的屏幕文本。
- **实测结果**：
  - Claude Code 启动时弹出目录信任框，`agent start` 立刻返回 `agent_not_ready`，状态为 `blocked`，判断正确。
  - `agent prompt --wait` 先观察到 working，再等到 idle 才返回，一次往返约 11 秒；`agent read` 能读回回复内容。
  - 停掉 server 再启动：workspace、pane 和 cwd 都恢复了，Claude 进程没有恢复，会话也没续上。要续会话，得先运行 `herdr integration install claude`，往 `~/.claude/settings.json` 装一个上报 session id 的 hook，恢复时再由 herdr 在 pane 里敲 `claude --resume <id>`。这一步要改全局配置，本次没装。
  - 程序对外只连两处：更新清单 `herdr.dev/latest.json` 和识别规则清单。源码里没有遥测。
- **只管自己开的 pane，接管不了已经在跑的 Agent**（用户实测发现，源码 `e8d7d97` 核实）：
  - 识别的三路信号都绑在 herdr 自己分配的 PTY 上：pane 子进程的前台进程组（`src/pane.rs` 的 `probe_foreground_process`）、这个 PTY 的屏幕缓冲区（`src/detect/`）、以及 hook 上报。herdr 不扫描本机进程，也没有 adopt、attach 外部进程之类的命令。
  - 装了 integration 也没用：Claude 的 hook 脚本开头就检查 `HERDR_ENV=1`、`HERDR_SOCKET_PATH`、`HERDR_PANE_ID`，缺一个就 `exit 0`（`src/integration/assets/claude/herdr-agent-state.sh`）。这些变量只有 herdr 在 pane 里起进程时才注入，所以在 iTerm 或 VS Code 里启动的 `claude` 发出的上报会被直接丢掉。
  - 想纳管，只能在 herdr 的 pane 里重新起：先退出原来的进程，再在 pane 里 `claude --resume <id>`，会话可以续上。正在跑的那一轮没法无损迁移，因为 PTY 的控制端换不了（reptyr 一类工具在 macOS 上不可用）。
  - 对我们的启发：想覆盖"用户自己在终端里开的 Agent"，靠接管 PTY 走不通，要换别的信号源。
- **改代码能做到哪一步**（2026-11-23 本机核实，macOS 14，SIP 开启，Claude Code 2.1.330）：
  - **发现和粗状态，现成就有。** Claude Code 自己维护一份本机会话登记：每个交互式进程写一份 `~/.claude/sessions/<pid>.json`，里面有 `sessionId`、`cwd`、`status`（实测见到 `busy` 和 `idle`）、`updatedAt`，还有一个 `messagingSocketPath`（`/tmp/cc-socks/<pid>.sock`）。不管在哪个终端里启动都会写，pid 还活着就说明会话还在。这是未公开的内部格式，随版本可能变，读的时候要容错。
  - **"在等我审批"要靠 hook。** 登记里没看到 blocked 这种状态，得在全局 `~/.claude/settings.json` 里装 `Notification`、`PreToolUse` hook，按 session id 上报，并且不能像 herdr 那样要求 `HERDR_PANE_ID`。
  - **往里发消息**：
    - Claude Code 跨会话互发消息（SendMessage）走的就是那个 socket，协议没公开，第三方去逆向容易被版本升级打断。
    - 退一步可以用终端自己的接口：tmux `send-keys`、iTerm2 的 API 或 AppleScript、Terminal.app 的 AppleScript。VS Code 内置终端没有这类接口。
    - 直接往 `/dev/ttysNNN` 写只会显示在屏幕上，不会变成输入。`TIOCSTI` 注入按键要求那个 tty 是调用方的控制终端，否则得有 root。
  - **原样接管做不到。** Linux 上 reptyr 靠 ptrace 往目标进程里注入系统调用来换 PTY，macOS 开着 SIP 时拿不到别的进程的 task port，这条路不通。
  - **可行的"一键接管"**：等登记里的 `status` 变成 `idle`，取出 `sessionId` 和 `cwd`，结束原进程，在 herdr 的 pane 里 `cd <cwd> && claude --resume <sessionId>`。herdr 的 `src/agent_resume.rs` 已经有生成 resume 命令的逻辑，改动量不大。代价是原来那个终端窗口里的进程会退出，而且只能在 idle 时做。
  - **贡献渠道**：herdr 不接受名单外的人主动提 PR，会被自动关闭（见仓库 `CONTRIBUTING.md` 和 `.github/APPROVED_CONTRIBUTORS`）。功能想法只能发 Discussion，要短，只讲问题，不附实现。2026-11-23 评估后决定不提：完整的"看见外部会话"不符合 herdr"每个 pane 都有自己的 PTY"的模型；"停掉再续上"手动一条命令就能完成，收益太小。
  - **改 herdr 的难点**：herdr 的数据模型假设每个 pane 都有自己的 PTY（`src/pane.rs` 的 `PaneRuntimeIo`），要显示"不归它管、只读"的外部会话，就得加一种新实体，牵扯 UI、socket API 和持久化。上游提交非常频繁，fork 维护成本高。这件事放在我们自己的 node 里做（读登记目录加全局 hook）更合适。
- **和我们的关系**：
  - 我们的 node 用 `claude -p --output-format stream-json` 和 `codex exec --json` 无头驱动 Agent，状态来自结构化事件，比读屏可靠，也不受 UI 改版影响。代价是人没法中途接手，想接着聊只能 `--resume` 另开一轮。
  - herdr 正好反过来：Agent 跑在真终端里，人随时可以 attach 进去接手，状态则靠读屏推断。
  - Persona 在 node 下面用的就是 herdr 这一层（见上文）。
- **一句话**：**靠读屏识别 Agent 状态的终端复用器**。适合人和 Agent 轮流使用同一个会话，不适合当无人值守的执行引擎。

### T3 Code：编码 Agent 的控制面（Agent 这一半最强的对手，也可能当底座）

> 2026-11-24 拉取源码 `c9e22e5ff4` 只读分析，没有安装运行。仓库 2026-02-08 创建，9 个半月 7.6 万星、1.25 万 fork；最近一周约 1,340 个提交（每天约 190 个），约 3.3 万个文件。代码 MIT 许可，但名称和图标受商标保护，fork 必须换品牌。

- **要解决的问题**：标语是 "The open-source control plane for coding agents"。在你自己的机器上运行你已经登录的编码 Agent（Claude Code、Codex、Cursor、OpenCode 等十余种，外加任意 ACP Agent），给它们一个统一的快界面："在桌前开一个 thread，在手机上批准下一步"。明确不转售 token。
- **和我们像在哪**：Agent 这一半几乎是同一个立意。
  - 驱动现成的 CLI、用你自己的订阅，不造运行时；
  - server 跑在执行机器上，桌面、网页、iOS / Android 看到的是同一批 thread；
  - 远程靠局域网、Tailscale 或它自己托管的 T3 Connect；
  - 逐步审批；每个 thread 可以用独立的 worktree；看完 diff 一键提交、推送、开 PR；
  - 定时任务、webhook、GitHub / Linear issue 都能触发任务；还有持久化的 workflow（Labs 功能），中途可以用 `ask()` 停下来等你回答。
- **不像在哪：完全没有"消息"和"生活"。** 源码里没有任何 IM、邮件、短信连接器，也没有收件箱和分拣。任务只来自你手打的 thread、定时任务、webhook、issue / PR 事件，以及外部 Agent 经 MCP 发起的 thread。消息在它那里只是"你和 Agent 的对话"。
- **架构：没有中心 hub，每台机器是一个 environment**（`docs/internals/01_architecture.md`、`05_remote.md`）：
  - environment 指一台机器上的 server，拥有 provider 进程、终端、Git、checkpoint 和持久状态（SQLite `statev2.sqlite`）。
  - 客户端各自直连多台 environment，在客户端里汇总（`packages/client-runtime`），这一点和 herdr 一样。托管网页版也只在浏览器里存连接列表，不代理流量。
  - T3 Connect 是它的云：负责账号、设备授权、分配托管隧道和转发 webhook，数据流量走隧道直达 environment，不经过中继（`06_t3-connect.md`）。**手机后台推送必须开 T3 Connect**，只用直连或 Tailscale 收不到（`docs/user/mobile-notifications.md`）。免费账号最多挂 3 台机器，付费 T3 Chat 提到 10 台或 100 台。
  - 机器之间用 peer link：一台机器上的 Agent 以 OAuth 客户端身份登录另一台的 `/mcp`。权限只能往下收窄（`T3-Mode-Limit` 头）；低于完全访问的链接派出的 thread 会打上不可修改的 `linkOrigin` 标记，只能动同一来源的 thread。
- **状态机**：orchestrator 串行处理命令，决策时不做 I/O；事件、投影、命令回执和待执行的副作用（outbox）在同一个数据库事务里提交，事务之后由 effect worker 执行副作用，结果再作为命令喂回去。所以"命令已确认"只表示意图已落库。checkpoint 存成隐藏的 git ref，不往用户分支上加提交。
- **审批**：
  - Claude 通过 Claude Agent SDK 的 `query()` 加 `canUseTool` 回调（`ClaudeAdapterV2.ts`）；Codex 通过 app-server（`packages/effect-codex-app-server`）。所以 **Codex 也能逐步审批**，而我们用 `codex exec` 做不到（见 [design-agents.md](design-agents.md) 第 5 节）。
  - 权限分四档：Supervised（命令和改文件都要批）、Auto-accept edits（改文件自动过）、Auto（交给 provider 自带的自动审查，只把拿不准的问你）、Full access。**新 thread 默认是 Full access**，项目可以覆盖。
- **能导入你在终端里开过的会话**：`apps/server/src/project/AgentSessionScanner.ts` 扫描 `~/.claude/projects/*.jsonl` 和 Codex 的 `session_index.jsonl`，导入成 thread 后在 T3 里续接。这是"导入历史再续上"，不是接管正在跑的进程，和 herdr 那一节的结论一致。
- **对外开放**：每个 environment 都是一个带 OAuth 的 MCP server（`/mcp`）。终端里的 Claude Code / Codex、ChatGPT 或任何支持 OAuth 的 MCP 客户端，都能启动、跟进、读取 thread（`t3_thread_launch`、`t3_thread_wait`、`t3_thread_read`），也能订阅 MCP Events，比如"一轮结束""Agent 在等人"。在 environment 所在的机器上，`t3 thread start . "…" --wait --json` 不用登录就能调，Agent 等你回答时以退出码 2 返回（`docs/user/outside-agents.md`）。
- **投入有多大**（2026-11-24 按 git 历史统计）：
  - 背后是公司 T3 Tools, Inc.（Theo Browne 的 T3 团队）。T3 Code 本身免费，靠 T3 Connect 的机器数上限把用户导向付费的 T3 Chat。
  - 近 30 天 763 个作者、约 5,800 个合入的 PR；提交量从 8 月的每月约 700 个涨到 11 月的约 4,700 个。核心维护者一人 30 天提交 2,326 次，其中大量带 `Co-authored-by: Claude`，**主力是"小核心团队 + 大量 AI 写代码 + 社区 PR"**，不是几百人的工程团队。
  - 非测试代码约 130 万行：server 34 万、web 36 万、mobile 20 万、共享包 28 万、托管中继 2 万；测试文件约 6,500 个；14 个 provider 包、11 个代码托管平台包。我们是约 7.8k 行 Go 加 2.9k 行前端。
  - 行数多不等于质量高，但它覆盖的面（原生 App、推送、十几种 Agent 的协议差异、性能回归检查）确实是一个人兼职做不完的。
- **调度层长什么样，能不能直接拿来用**（2026-11-24 核实）：
  - 调度全部在单台机器的 server 里，即 `apps/server/src/orchestration-v2/`。非测试代码约 9.5 万行，其中 `Orchestrator.ts` 1.8 万行、`ClaudeAdapterV2.ts` 1.6 万行，用 TypeScript 加 Effect 框架写成。它管的是一台机器上"thread → run → provider 会话"的排队、续接、重启恢复和 checkpoint。**没有跨机器的派发者**：派到哪台机器由人来选，或者由一台机器上的 Agent 通过 peer link 去调另一台的 `/mcp`。
  - 对应到我们，它相当于 node 内部的运行时管理。我们 hub 做的跨机器汇总、统一审批和团队编排，它都没有对应的部分。
  - 外部调用者经 MCP **批不了权限请求**：`t3_pending_request` 只能回答 Agent 的提问，工具描述里写明 "cannot approve a permission request"（`apps/server/src/mcp/toolkits/thread/tools.ts`）。
  - 结论：代码是 MIT 许可，法律上可以抄。但语言和框架都不同，移植等于重写 9.5 万行，之后还要自己跟上它每天的改动。所以只移植设计思路（借鉴清单 #27～#29、#32）；要用整套执行层，就直接调用它，不 fork。
- **一句话**：**多机、多端的编码 Agent 控制面**。它把我们"Agent 帮你处理"那一半做到了极致，但对"你的生活数据"一无所知。

和我们的关系：

- **Agent 执行这一层，不和它比深度。** 原生手机 App、推送、十几种 provider、checkpoint 回滚、模拟器面板，每天近 200 个提交，我们追不上，也不该追。我们的差异仍是第 1 节那句话：任务从全渠道消息里来，带着完整的消息历史，做完回到原会话。
- **可以当可选的执行底座**，和 herdr 的定位类似（借鉴清单 #26）：node 发现本机装了 `t3`，就多一个运行时适配器，用 `t3 thread start` / `send --wait --json` 发起和续接任务。好处是 Codex 逐步审批、更多 provider、手机上完整的对话界面都现成；代价是审批会落在 T3 自己的界面里，不经过我们的 hub，"统一审批"要打折扣。
- **它没有中心，恰好印证了第 5.3 节。** 跨机器"谁在等我"靠客户端临时拼出来，手机推送只能交给它自己的云。"一个数字告诉你有几件事要处理"这件事，只有理解业务的 hub 做得到。

### life-agent（本项目）：消息是数据，也是工作的起点

> 2026-11-23 再次修订：定位为**个人生活大一统的 Agent**，见 [product-life.md](product-life.md)。和 Persona 相比，更重要的差异是"生活"能力：数据源要多要全（消息、短信、账单、快递、行程、健康、智能家居），并且自动整理出生活场景。工作编排是其中一块，不是全部。
>
> 2026-11-19 修订：定位从"个人消息数据层"扩展为**个人工作平台**，即 IM 信息入口加上多 Agent 协同。Agent 这一侧的设计见 [design-agents.md](design-agents.md)。
>
> 这样一来，Persona、botmux、Multica、HappyClaw 在 Agent 这部分就成了直接竞品。我们和它们的区别不在"要不要 Agent"，而在**任务从哪来、Agent 能拿到什么上下文**：
> - 它们的任务来自对话、话题或 issue；
> - 我们的任务来自全渠道消息，并且带着完整的消息历史和全文搜索作为上下文。

- **要解决的问题（信息入口部分）**：你的消息散落在微信、飞书、QQ 和多个邮箱里。我们把它们**原样收进一个地方**，回答三个问题：
  - 现在哪些消息需要我处理？
  - 线上告警有哪些？
  - 某件事当时在哪个群、谁说的？
- **消息的角色**：消息是**一等数据**。hub 存全部正文，统一去重、计未读、分拣、全文搜索。
- **多端**：一个 hub 作为唯一的数据中心，各设备都只是访问它的窗口，跨设备用 Tailscale。
- **一句话**：**消息驱动的个人工作平台**。信息入口是全渠道收件箱、分拣和搜索；干活靠多 Agent 协同，驱动现成的 CLI，跑在各台机器的 node 上。

### 定位坐标

```
                      存 IM 正文（消息是数据）
                              ▲
                              │   ● life-agent
                              │
  面向人与人的消息 ◄───────────┼───────────► 面向人与 AI 的对话
                              │
           ● botmux（正文留在飞书）    ● OpenClaw（存的是 AI 对话）
                              │      ● HappyClaw（存 Bot 会话全文）
                              │      ● Persona（知识库按天存全文，Inbox 只存摘要）
                              ▼
                     不存 IM 正文（消息是指令或信号）
```

## 2. 能力对比

### 2.1 渠道覆盖：能不能读到你的聊天记录

| 渠道 | OpenClaw | Persona | botmux | HappyClaw | life-agent |
|---|---|---|---|---|---|
| 微信聊天记录 | ✗ | ✗（iLink bot 通道，已改为公开扩展） | ✗ | ✗（iLink Bot，只有和 Bot 的一对一私聊） | ✅ 读解密后的本地库（只读） |
| QQ | ✗ | ✗ | ✗ | ✗（官方 QQ Bot：只有私聊 Bot 和群里 @Bot 的消息） | ✅ NapCat / OneBot v11 |
| 飞书（本人身份） | ✗ | lark-cli 以本人身份读 @我、私聊、参与的话题（不归档）；网关或公开 larkx 扩展可归档 | 机器人身份 | 机器人身份（租户 token，可按需拉 Bot 所在群的历史） | ✅ lark-cli 以用户身份同步 |
| 邮件 | — | ✅ IMAP，每 3 分钟 | ✗ | ✗ | ✅ IMAP，多账号，按线程归并 |
| iMessage / 短信 | ✅ 经 SSH 调用 Mac 上的 imsg | ✅ Mac node 读 chat.db；iOS 用快捷指令把通知和短信推进来 | ✗ | ✗ | 计划中 |
| WhatsApp / Telegram / Discord | ✅ | Telegram ✅；Discord 进知识库（未进 Inbox） | ✗ | ✅ 都是 Bot 入口（另有钉钉、企业微信） | 计划中（Telegram） |
| 聊天消息全文搜索 | — | ✅ 知识库索引（按天 Markdown，保留 365 天） | — | ✗（FTS 只建在 Memory 上） | ✅ FTS5 trigram |

### 2.2 多端同步

| 能力 | OpenClaw | Persona | botmux / platform | HappyClaw | life-agent（v1 后） |
|---|---|---|---|---|---|
| 谁连谁 | 设备主动连 Gateway WS（18789） | 设备连 hub；电脑主动外连 WSS | 机器主动外连 platform；每个数据流单独一条 WS | 浏览器 REST + 单条 WS `/ws`，30 秒心跳；IM 走各家 Bot SDK | 设备经 Tailscale Serve 连 hub |
| 实时推送 | 推内容本身（先落库，再回读推送） | 多数只推"有变化"提示，客户端再拉 | 飞书卡片按 1.5～2s 节流刷新 | WS 推 `new_message`，带上和 REST 分页同一个 `ingest_sequence` | 只推"有变化"提示，客户端再拉 |
| 断线后补齐 | 三层：连接级序号、会话级增量游标（追不上就重置）、在线状态版本号 | 事件序号可续传，但日志只在内存保留 15 分钟 | **没有**，只靠快照覆盖 | `afterSequence` 增量拉取；重连时服务端推运行快照 | 全局变更序号 + SSE `Last-Event-ID` 自动续传 |
| 重复提交 | 幂等键持久化 | 操作 ID 回执保留 30 天 | 飞书事件双层去重 | Web 发送按 `clientMessageId` 幂等；飞书 inbox 唯一键持久化去重；其它渠道只有内存 LRU | 消息按 ID 去重；发送带幂等键 |
| 两端同时操作 | 每个会话同一时刻只跑一轮，FIFO 排队 | 先到者生效，后到者返回 `already` | 审批先点者赢；终端输入无锁 | 多渠道共享会话，但按来源分批执行，回复回到各自来源 | 已处理带版本校验：有新消息就不清除 |
| 已读 / 已处理 | 存服务端，用 CAS 写入 | 存服务端，不回写源平台 | — | 未找到 | 存服务端，不回写源平台 |
| 客户端离线缓存 | IndexedDB；iOS SQLite + 离线发件箱 | iOS 缓存两轮；Android SQLite | 无 | 未找到 | 计划中 |
| 手机推送 | APNs 中继只推唤醒信号；不推给正在看的设备 | APNs 中继 + HPKE 加密；VoIP 紧急来电；Web Push；Android 离线补发 30 分钟 / 50 条 | 飞书本身 | Web Push，只推网页发起的轮次，正在看的不推；IM 来源由 IM 自己通知 | 计划中（Web Push，只在变成"需要看"时推） |
| 多 hub | 不支持联邦 | 多 hub 分组；组网后只有主 hub 接受 App 凭据 | platform 多副本靠 Redis 路由 | 单机 | 单一 hub；远程机器以 node 身份主动外连（Agent 已实现，连接器计划中） |

### 2.3 重量

| | OpenClaw | Persona | botmux + platform | HappyClaw | life-agent |
|---|---|---|---|---|---|
| 规模 | 约 6.5 万文件 | 约 1.2 万文件 | 约 6.6k + 270 文件 | 约 2100 文件，非测试代码约 37 万行 | 约 7.9k 行 Go + 2.5k 行前端 |
| 依赖 | Node，SQLite / Postgres | Go，Postgres，五端原生客户端 | Node；platform 需要 MongoDB、泛域名和 TLS | Node 22 + Hono + better-sqlite3 + React 19，外加每个渠道的 SDK；可选 Docker | 单一 Go 二进制 + SQLite |
| 部署 | 一个 Gateway 进程 | hub + manager + 各电脑上的 node | 每台机器一个 daemon，外加 platform | 一个 Node 服务，可选 Docker 沙箱 | 常开 Mac 上一个 hub，其它机器各一个 node |
| 许可 | MIT | MIT | MIT | MIT | — |

### 2.4 Agent 协同

| | Persona | botmux | Multica | HappyClaw | T3 Code | life-agent |
|---|---|---|---|---|---|---|
| 运行时 | 驱动各电脑上的 Claude Code / Codex（herdr、Orca、Paseo） | 30+ 种编码 CLI，一个话题一个会话 | 驱动 26 种 Agent CLI | Claude Agent SDK；Codex 只作为模型网关 | 十余种 CLI + ACP；Claude 用 Agent SDK，Codex 用 app-server | Claude Code + Codex，各一个适配器 |
| 任务从哪来 | 和主 Agent 对话 | 飞书消息 | issue 看板 | Web / IM 里和 Bot 对话；定时任务；团队模式由 router 分派 | 手动开 thread；定时任务、webhook、issue / PR 事件；workflow；外部 Agent 经 MCP | **全渠道消息**一键转任务（带最近的消息作为上下文） |
| 逐次工具审批 | ✅ PreToolUse hook，先答者胜；常驻授权按目录、Git 身份和动作限定；同一答案出现 3 次建议成规则 | 审批卡先点者赢 | — | ✗（bypassPermissions；只有 work item 只读→可写的粗粒度审批） | ✅ 四档权限，Codex 也能逐步审批；**默认 Full access** | ✅ PreToolUse hook，推到所有设备，先到者生效，hook 失败一律拒绝 |
| 执行隔离 | 各电脑本地 | 各机器本地，tmux | 各机器 daemon | 宿主机，或 Docker 沙箱；每个会话一个 git worktree | 可选 worktree；checkpoint 存隐藏 git ref，可回滚 | 每个任务一个 git worktree；Codex 用 workspace-write 沙箱 |
| 跨机器执行 | ✅ 电脑主动外连 hub | ✅ platform 反向隧道 | ✅ daemon | ✗ 单机 | ✅ 每台机器一个 environment，客户端直连各台；机器间 peer link 走 MCP | ✅ node 主动外连，持久 outbox |
| 多用户 | 单人 | 团队（飞书登录） | 团队 | **多用户**（ACL、TOTP/Passkey、计费） | 单人为主（guest link 可让别人旁观、提问） | 单人 |

### 2.5 生活能力

| 能力 | Persona（2026-11-23） | life-agent |
|---|---|---|
| 健康 | ✅ 读手机健康数据（最多 90 天），运动后自动报告，体检 PDF 跨年对比 | 规划（Apple Health 导出 / 推送） |
| 位置 / 足迹 | 按需定位、地点提醒；**不存轨迹** | 规划（足迹时间线） |
| 日历 / 通讯录 | ✅ 读写，写操作逐条确认 | 规划（CalDAV、macOS 日历、飞书日历） |
| 智能家居 | ✅ HomeKit；Home Assistant 扩展 | 规划（Home Assistant，告警进告警栏） |
| 每日简报 / 回顾 | ✅ 工作日早报；Watch 全天录音生成晚间回顾 | 规划（"今天"简报、日记草稿） |
| 快递取件码 | ✗ | 规划（短信抽取，优先） |
| 账单 / 记账 / 还款提醒 | ✗ | 规划（信用卡账单邮件、动账短信、支付账单导入） |
| 出行（航班、火车） | ✗ | 规划（短信、邮件抽取 → 日程） |
| 生活订阅续费 | ✗ | 规划（邮件收据） |
| 报销 | ✗ | 规划（发票邮件） |
| 投资 | 自选股、价格提醒（Markets 扩展） | 规划（复用 Longbridge / 行情 skills） |
| 敏感数据分级 | ✅ health / finance / relationships / emotion / legal_id 按场景限制外发 | 规划（验证码不落库；公司数据只存元数据） |

小结：Persona 的生活能力集中在**手机自带的数据**（健康、日历、通讯录、HomeKit），由原生 App 读取；我们的机会在**散落在短信和邮件里的生活事务**（快递、账单、行程、订阅、报销），以及微信和 QQ 里的生活社交。

## 3. 决策

1. **自建，不基于 Persona、OpenClaw、Multica 或 HappyClaw。**
   - 我们也要做 Agent 协同，但它们都缺我们的核心：完整的全渠道消息数据，尤其是微信和 QQ 的聊天记录。HappyClaw 虽然也接了微信和 QQ，但都是官方 Bot 通道，只能收发发给 Bot 的消息。
   - 它们的 Agent 侧也都比我们需要的重：
     - Persona 是多端原生客户端加 Postgres，每天几百个提交，跟随成本极高；
     - Multica 是 Postgres 加多端，而且是 source-available 许可，不能直接复用代码；
     - HappyClaw 是多用户的 Node 单体，我们用不上它的 ACL 和计费，而且它没有逐次审批，也不能跨机器执行。
   - 以扩展形式寄生在它们上面，要背上全部的重量和迭代节奏。
   - Agent 运行时只做轻量适配，驱动现成的 CLI，不造运行时。
2. **hub 模式是刚需**：微信、QQ、邮件、飞书的连接器都必须 7×24 跑在固定位置；已读和已处理状态只能有一份；推送需要一个常驻的判断者。
   - 2026-11-23 确认：**中心化 dashboard 是核心设计原则。** hub 必须理解业务（消息、任务、审批），不能只做 botmux-platform 那样的透明转发。原因是"跨机器、跨 IM 的汇总、计数、提醒、搜索、统一审批"都要求有一个地方看得懂内容。botmux 不需要这样做，是因为它让飞书充当了这个汇总界面，而我们的数据来自多个 IM，没有现成的 App 能替我们汇总。
   - 各台机器（node）只负责执行和接入，并且总是主动外连 hub。
3. **借鉴设计，不引入框架。** 采纳的做法见下一节。

## 4. 借鉴清单

| # | 做法 | 来源 | 状态 |
|---|---|---|---|
| 1 | "已处理"带版本校验：客户端看过之后又来了新消息，就不清除"需要看" | Persona bulk 的 version / as_of；OpenClaw 已读写入的 CAS | ✅ v1 |
| 2 | 全局变更序号，作为 SSE 事件 ID；重连自动补发，差太多就整体重拉 | OpenClaw 增量游标；Persona 事件序号 | ✅ v1 |
| 3 | 发送带幂等键，用回执表重放第一次的结果 | Persona `X-Persona-Op-Id`；OpenClaw 持久化幂等键 | ✅ v1（发送、建任务） |
| 4 | 默认只监听本机，跨设备用 Tailscale Serve；身份头先用 `tailscale whois` 反查验证 | OpenClaw | ✅ v1 |
| 5 | 慢客户端宁可断开，也不静默丢事件 | OpenClaw / Persona | ✅ v1（SSE 队列满时断开） |
| 6 | 推送只在变成"需要看"时发；正在看的设备不推 | OpenClaw Web Push | 计划中 |
| 7 | node 模式：远程机器主动外连，心跳发现假死，指数退避，重复连接踢掉旧的（4001）；补上 seq/ack 和持久化 outbox | botmux 隧道客户端 | ✅ 已实现 |
| 10 | 驱动现成的 Agent CLI，每个 CLI 一个适配器，自动发现 | Multica daemon、botmux | ✅ Claude Code、Codex（只参考思路，不复用代码：Multica 有附加许可条件） |
| 11 | 审批：Claude Code 的 PreToolUse hook 阻塞等人回答，多端先到者生效 | Persona、botmux | ✅ 已实现；超时改为自动拒绝（无人值守时更安全） |
| 12 | 主 Agent 拆解任务，派给多个 node 并行，再汇总结果 | Persona 主 Agent、botmux lead bot | ✅ 已实现（hub 编排：team-plan → 确认 → 并行 → 汇总，多轮） |
| 17 | iOS 快捷指令把通知和短信推进 hub：按 app + 标题 + 正文 + 分钟算哈希去重，带离线队列 | Persona「Handle Notification」 | 计划中（仅 iPhone 用户；Android 改由原生采集端直接读短信和通知，去重与离线队列思路沿用，见 [tech-stack.md](knowledge/tech-stack.md) 第 2 节） |
| 18 | 知识库"文件为主、数据库只做索引"：按天 Markdown、可配保留期、扩大回填范围要重新审批 | Persona 知识库 | 待评估（我们现在是 SQLite 为主） |
| 19 | 敏感信息分类（健康、财务、关系、情绪、证件）＋分场景外发策略：推送不带正文、发给别人逐条确认 | Persona | 计划中（生活数据接入前要先有） |
| 20 | 源端已处理自动归档：邮件 `\Answered`、本人回复、待办完成 | Persona Inbox | 部分已有（本人回复会清除"需要看"）；邮件 `\Answered` 待加 |
| 21 | 北极星"每天打扰几次"：统计推送和"需要看"的数量，越少越好 | Persona | 计划中（推送上线时一起做） |
| 22 | 常驻授权：按目录、Git 身份和动作（push、deploy、send）限定范围；同一答案出现 3 次建议成规则 | Persona | 计划中（减少逐步审批的打扰） |
| 23 | 按地点提醒交给系统围栏，不保存轨迹 | Persona | 参考（足迹功能要给"只提醒、不存轨迹"的选项） |
| 8 | 收件箱分三档：需要你处理 / 知悉 / 噪音；规则优先级为 sender > chat | Persona Inbox | 计划中（LLM 分拣） |
| 9 | 客户端本地快照：先显示缓存，再刷新 | OpenClaw Web IndexedDB | 计划中 |
| 13 | 入站可靠链：按 `(平台, 账号, 消息 ID)` 唯一键落库去重，加上按会话游标、有额度上限的断线补拉 | HappyClaw 飞书 inbox | 部分已有（消息 ID 去重 + 每会话游标）；补拉的额度上限待加 |
| 14 | 从消息生成任务的分级：发送者在不在名单 × 是否 @我，分成明确 / 推断 / 忽略三档；配 observe（只建议）/ auto（自动派）两档 | HappyClaw 团队模式准入表 | 计划中（规则触发任务时采用） |
| 15 | 粗粒度审批：任务先只读运行，审批通过后才放开写权限 | HappyClaw work item | 计划中（作为"告警诊断"这类自动任务的默认档） |
| 16 | QQ 被动回复额度（带入站 msg_id、5 分钟内、最多 4 次）与微信 `context_token` 的生命周期处理 | HappyClaw | 仅供参考：我们走 NapCat，不受官方 Bot 额度限制 |
| 24 | 可选的"交互式"任务：Agent 跑在 herdr 的 pane 里，node 通过 socket API 发 prompt、读状态；手机上看进度，回到电脑前直接 attach 接手 | herdr（Persona 的用法） | 待评估（和现有无头模式并存，不替换） |
| 26 | 可选的 T3 Code 运行时：node 发现本机装了 `t3`，就用 `t3 thread start` / `send --wait --json` 发起和续接任务（退出码 2 表示等人回答） | T3 Code | 待评估（和无头模式、herdr 交互式并存。审批经 MCP 批不了，只能在 T3 自己的界面里批，或者把 thread 设成 Auto） |
| 27 | 权限分档：逐步审批 / 自动接受改文件 / 交给 provider 自带的自动审查 / 完全访问；项目可覆盖默认档；外部调用者的权限只能往下收窄 | T3 Code | 计划中（和 #22 常驻授权一起做；我们的默认档仍是逐步审批） |
| 28 | Codex 走 app-server，补上逐步审批 | T3 Code `effect-codex-app-server` | 计划中（补 design-agents 第 5 节的缺口） |
| 29 | 交接上下文"按预算挑原文，不让模型写摘要"：保留原始请求和最近的问答，原文、顺序、角色都不变；省略的部分留引用，Agent 可以用工具回读 | T3 Code portable handoff | 计划中（"交给 Agent"带消息上下文时采用） |
| 30 | 会话生命周期：置顶 / 稍后 / 收起（完成后自动收起，有新动静再回到活跃区） | T3 Code 侧栏 | 参考（收件箱的"已处理 / 稍后"可以对齐这套语义） |
| 31 | 导入用户在终端里开过的 Claude / Codex 会话，再在自己这里续接 | T3 Code `AgentSessionScanner` | 参考（读 `~/.claude/projects`，不接管进程，和 herdr 那节的结论一致） |
| 32 | 状态机写法：命令先做不带 I/O 的决策，事件、投影、命令回执和待执行副作用在同一个事务里提交，事务之后再执行副作用、把结果作为命令喂回；适配器只声明真正支持的能力，不靠自动回答审批来模拟缺失的权限模式；完成、停止、出错、进程退出等所有终止路径都要收尾未结束的工具调用和审批 | T3 Code `orchestration-v2`、`docs/internals/03_providers.md` | 计划中（拿来对照检查 hub 的任务状态机和 node 的适配器） |
| 25 | 识别规则与程序分开发版：Agent 的 UI 改版时只更新规则文件；每次判定都能说出命中的规则和证据 | herdr agent-detection | 仅供参考：我们用结构化输出，不读屏；做交互式任务时再用 |

明确**不采纳**的：
- Persona 只在内存保留 15 分钟的事件日志：我们的数据本来就落库，用游标更可靠。
- botmux 每个流单独建一条隧道连接。
- 设备签名配对：在单用户 + Tailscale 访问控制下，收益小于成本。
- T3 Code 新 thread 默认 Full access：我们坚持默认逐步审批。
- T3 Code 手机推送依赖它自己的云：我们的推送由 hub 直接发。

## 5. 中心节点与连接方式

### 5.1 谁有中心

几家都有中心，区别在**中心存什么、机器怎么连上来**。botmux 是例外：单机时它没有自己的中心，飞书本身充当了中心。

| | 有没有中心 | 中心存什么 | 机器 / 设备怎么连中心 | 中心挂了会怎样 |
|---|---|---|---|---|
| OpenClaw | 有：Gateway，一台主机一个 | 会话、消息路由、所有 IM 渠道连接 | 设备主动连 Gateway 的 WS（默认只监听本机 18789，跨设备走 Tailscale 或 SSH） | 全部不可用；不支持多个 Gateway 互联 |
| Persona | 有：hub（可多 hub 分组） | 设备、收件箱、Agent 会话元数据（Postgres）；知识库和 Agent 正文在节点的文件里 | 设备连 hub；电脑默认主动连 hub（也支持 hub 去连电脑，或走 SSH） | 手机端不可用；电脑上的 Agent 照常跑 |
| Multica | 有：服务端（Go + Postgres，可自托管，也可用官方云） | issue、任务、Agent 配置、运行记录 | 机器上的 daemon 登记本机有哪些 CLI，然后每 3 秒轮询领任务 | 派不了新任务 |
| botmux | 单机没有，飞书就是中心；多台机器时可加 platform | platform 只存机器、用户、团队元数据，不存消息 | daemon 通过反向隧道主动连 platform | 单机照常运行，只是失去远程入口 |
| HappyClaw | 有：Node 服务本身 | 会话、工作区、用户 | 没有远程机器，只能单机执行 | 全部不可用 |
| life-agent | 有：hub | 全部 IM 正文、任务、审批 | 设备经 Tailscale 访问；其它机器的 node 主动连 hub，事件写本地 outbox，断线后续传 | 手机端不可用；node 上的任务继续跑，事件留在本地等 hub 恢复 |
| herdr | 没有；由你面前的客户端把各台机器汇总起来 | 不存；每台机器的 herdr server 各管各的 pane 和 `session.json` | **反过来，客户端经 SSH 主动连进每台机器**，并把桥接进程接到对方 server 的 socket 上。只有选中的机器推送画面，其余只推 Agent 状态和通知 | 没有中心可挂；断掉的机器灰显并自动重连，其它机器不受影响 |
| T3 Code | 没有；每台机器一个 environment，客户端汇总。T3 Connect 是托管的账号和隧道服务 | 不存业务数据；T3 Connect 只管账号、设备授权、隧道分配和 webhook 转发 | 客户端直连各 environment（LAN、Tailscale、SSH），或走 T3 Connect 托管隧道；environment 之间用 peer link 调对方的 `/mcp` | 没有中心可挂；T3 Connect 挂了只影响远程访问和手机推送 |

规律是：**中心调度、存状态，执行放在各台机器上，并且总是机器主动连中心。** 原因是执行机器（公司电脑、家里的 Mac）都在 NAT 或防火墙后面，中心连不进去。

herdr 是例外：它面向能 SSH 登录的开发机，所以敢让客户端主动连过去。这样就不需要中心、账号或中转，鉴权全部交给 OpenSSH。代价是客户端必须能直连每台机器，而且汇总只在开着的客户端里存在。客户端一关，没有任何地方在盯着"谁在等我"，也就没法推送到手机。

### 5.2 "反向"不特殊，特殊的是连接里传什么

Persona、Multica、botmux 和我们的 node，都是执行机器主动连中心，所以"反向"并不是 botmux 独有的。真正的区别在于连接里传的是什么：

- **Persona / Multica / life-agent：传业务指令，中心听得懂。** 例如"在 client 仓库跑任务 t123""t123 要执行 git push，请审批"。中心知道有哪些任务、跑到哪一步，于是能在一个界面里汇总所有机器的任务。
- **botmux-platform：传原始网络流量，只管转发。** 相当于自建的 ngrok 或 Cloudflare Tunnel，外加飞书登录：
  - 每台机器自带网页 Dashboard（`localhost:7891`），platform 负责让你在外面也能打开它；
  - 每台机器一个子域名，`m-<id>` 是 Dashboard，`t-<id>` 是终端；
  - 打开时，platform 通过控制连接通知 daemon，daemon 再连一条数据连接，浏览器的请求按字节原样转发过去。

```
① 启动时：   机器 A 的 daemon ──主动连──► platform（控制连接，一直保持）
② 你打开 m-机器A.platform.com → platform 飞书登录校验 → 通过控制连接通知 A
③           机器 A ──再连一条数据连接──► platform
④ 浏览器请求 ⇄ platform 原样转发 ⇄ 数据连接 ⇄ 机器 A 的 localhost:7891
```

### 5.3 为什么我们的中心必须理解业务

设想晚上 11 点你躺在床上，用手机想知道三件事：一共几条要处理？有没有 Agent 在等审批？上周谁说过"bucket 限流"？

| | 只做转发的中心 | 理解业务的中心 |
|---|---|---|
| 一共几条要处理 | ✗ 要逐台打开各机器的页面，自己加起来 | ✅ 一个数字 |
| 有 Agent 在等审批 | ✗ 要逐台去看；管子不知道里面是审批，**没法推送提醒** | ✅ 审批一出现就推到手机 |
| 跨机器搜索 | ✗ 每台机器各搜一遍 | ✅ 一次搜完 |
| 某台机器休眠了 | ✗ 它的数据完全看不到 | ✅ 已同步的照样能看 |

"汇总、计数、提醒、搜索、统一审批"都要求有一个地方看得懂内容。botmux 不需要，是因为飞书替它做了汇总；而我们的数据来自多个 IM 和生活数据源，没有现成的 App 能替我们汇总。这就是第 3 节记录的"中心化 dashboard"原则。

### 5.4 登录与设备信任：Persona 为什么复杂

> 2026-12-02 读 Persona `601daadc10` 的 `docs/protocol/protocol.md`（Authentication、Temporary pairing、客户端密码登录）、`docs/assistant/onboarding.md`（4.2、5.3）、`docs/operations/admin.md`，并对照 `server/internal/hub/pairing.go`、`browser_login.go`、`internal/passwordpake/`。

**根本原因：没有账号系统，信任由 hub 自己从零建立。** hub 自托管，可以直接暴露在公网，证书常是自签名的，又要同时服务手机、手表、浏览器、电脑和其它 hub。没有云账号可以依托，每一步都要自己回答"你是谁"和"这台 hub 是不是真的那台"。

**"暴露在公网"的具体做法**（`docs/operations/network.md`）：hub 另开 TLS 端口（`public.tls_listen`，例如 `:18662`，默认自签名证书），HTTP `18660` 只留给局域网。外网可达由用户自己负责，主要靠家庭宽带的公网 IPv6：在光猫和路由器的 IPv6 防火墙放行"hub 地址 + TLS 端口"，前缀变化后用 DDNS 更新 AAAA 记录；IPv4 只能手动配置端口映射，hub 不做 NAT 穿透，也不验证外网是否真的可达。直连不通时的后备是反向代理（含 Cloudflare Access）、App 内 SSH 隧道或扩展提供的 App 内隧道。下面的整套凭据设计，很大一部分就是为这种场景准备的。

**三层凭据**

| 凭据 | 形态 | 怎么来 | 能做什么 |
|---|---|---|---|
| 主令牌 | `hub.json` 里的 `token` | 安装时生成 | 全部权限；只认本机回环和局域网来源，公网来源即使走 TLS 也返回 `403 master_token_local_only` |
| 一次性配对码 | `jp_` + 32 字节随机数，库里只存哈希 | `personad hub pair`（本机 + 主令牌），或已登录的 `full` 设备生成 | 10 分钟内有效，只能兑换一次设备令牌；兑换后再宽限 2 分钟失效 |
| 设备令牌 | `jd_`，库里只存哈希，可单独撤销 | 用配对码或其它登录方式兑换 | 按角色限权：手机、浏览器为 `full`；手表为 `answer`（白名单）；电脑为 `link`（只能开 link 通道）；其它 hub 为 `peer`；第三方集成为 `scoped`；扩展为 `pext_` |

**配对二维码为什么这么长**：`persona://pair?url&token&hub&fp&tls&alt&via`。除临时码外，还带 hub ID、TLS 端口、最多两个 HTTPS 候选地址（IPv6 优先，另留一个 IPv4），以及证书公钥指纹 `fp`（SPKI 的 SHA-256）。自签名证书没有 CA 可验，App 靠扫码拿到的指纹钉住证书。"用户亲眼扫到的二维码"就是整个信任链的起点，所以设计原则是二维码、链接、日志里只放一次性码，从不放长期凭据。

**同一个终点（一枚 `jd_` 设备令牌），五个入口**

1. 扫码配对：终端 `hub pair`，或已登录设备的"连接新设备"出码，新设备扫码；iPhone 扫到后还要再确认"连接到 <host>？"。
2. 浏览器扫码登录：网页出码，已登录手机扫码允许，手机再显示两位数字，用户输入到浏览器，只能试一次。防的是"别人发一个码骗主人扫"。
3. 网页登录链接：`<web>#token=jp_…`，fragment 不会发往服务器。
4. 客户端密码登录：管理员单独设置的连接密码，用 OPAQUE（RFC 9807）认证，服务器既不见明文，也不存可直接登录的哈希；移动端走系统浏览器 + PKCE 回跳，与 OAuth 授权码流程同形。只适用于有正规证书的 HTTPS 部署，自签名部署仍走扫码。
5. 主令牌直填：高级选项，带警告。

**另外两套独立鉴权**

- 管理端 `/admin`：管理员密码 + 会话 cookie，不接受 App 令牌。首次设密码需要日志里打印的一次性 setup code，防止公网上的人赶在主人之前抢设密码。
- 电脑接入：生成 `persona://link` 配对码，电脑兑换 `link` 凭据后处于 pending，必须在 App 里点"这是我的电脑"才转为 confirmed，24 小时未确认自动删除。原因是 Persona 托管的模型 key 会推给每台在线电脑，被转发或截图的链接不能让别人的电脑拿到 key。

**对我们**：life-agent 把信任起点外包给 Tailscale。hub 只监听 127.0.0.1，前面挂 `tailscale serve`；请求经回环带 `X-Forwarded-For` 进来，hub 用 `tailscale whois` 反查 tailnet 登录名，命中 `allowed_logins` 才放行；本机直连放行；脚本和 node 用配置里的 Bearer token（`internal/api/auth.go`）。设备加入 tailnet 时已经完成身份认证、密钥交换和证书签发，所以不需要配对码、证书钉扎和多入口登录。代价：

- 每台设备都要安装并登录 Tailscale，不能像 Persona 那样把 hub 放到公网给任意浏览器使用；
- 没有按设备分级的权限，撤销设备靠在 Tailscale 后台移除（单用户场景够用）；
- 配置里的 token 是静态的，没有过期，泄露后需要手改配置。

结论：维持现状。将来如果要支持不装 Tailscale 的设备，借鉴"一次性码 → 每设备哈希令牌 → 可单独撤销"这一层即可，不照搬 OPAQUE 和自签名证书钉扎。

## 6. 公司数据存在哪：各家怎么做

背景：hub 放在个人的常开 Mac 上，公司飞书的聊天正文要不要存到 hub？

| | 消息全文存在哪 | 中心存什么 | 更接近 |
|---|---|---|---|
| OpenClaw | Gateway 所在机器 | 你和 AI 助手的对话（每个 Agent 一个 SQLite）；iMessage 由 Gateway 经 SSH 到 Mac 上读取后汇总 | A，但只存和 AI 的对话 |
| Persona | 节点上的知识库文件（按天 Markdown，保留 365 天） | hub 的收件箱条目只存分诊上下文；**知识库存全文**，来源包括飞书网关、邮件、iMessage、Telegram、Discord，回填历史需要审批；lark-cli 路径不归档 | 收件箱是 B，知识库是 A（带审批） |
| botmux | 飞书本身 | 本机只存会话状态，platform 只存元数据；从不复制消息 | 比 B 更彻底：不复制，直接用飞书当界面 |
| Multica | 服务端 | issue、任务、运行记录；飞书和 Slack 只发通知 | 不涉及 |
| HappyClaw | 它自己的服务端 | 已绑定会话里你和 Bot 的对话全文；WhatsApp 个人号的历史被主动丢弃 | A，但只存和 Bot 的对话 |

观察：

1. **OpenClaw、HappyClaw 存的全文都是你主动发给 AI 的内容**，不碰你和别人之间的聊天。
2. **Persona 是分层做的**（2026-11-23 纠正）：
   - 收件箱只存分诊上下文，这层是 B；
   - 知识库按天存全文，这层是 A，但**回填历史要你审批**，扩大范围要重新审批；
   - 用 lark-cli 读飞书时只进收件箱、不归档；消息归档还可通过网关或公开 larkx 扩展接入。
   - 它对敏感信息还有分类和外发限制。
3. **botmux 合规上最干净**：数据不搬家，代价是只能围绕飞书来做。
4. **"把你和别人的全部聊天汇总到个人中心"只有 Persona 的知识库做过一部分，而且是"需要审批的归档"。** 这一点值得直接借鉴：公司数据的全量归档默认关闭，开启时显式确认并说明范围。

我们的两个方案：

| | 方案 A：全文存 hub | 方案 B：全文留工作电脑，hub 只存元数据（可选摘要） |
|---|---|---|
| dashboard 能看到"需要看"、@我、告警 | ✅ | ✅ |
| 工作电脑关机时能看飞书正文 | ✅ | ✗ |
| 搜飞书消息 | ✅ 随时 | 要等工作电脑在线，由 node 在本地搜 |
| 合规风险 | 较高 | 低 |
| 实现 | 简单 | 复杂 |

当前倾向是**按数据来源分级**（待最终确认）：
- 微信、QQ、个人邮件、Discord 等个人数据走 A，全量汇总；
- 公司飞书走 B，加可选摘要。摘要要把正文发给模型，做成开关。

这样 dashboard 依然是中心，只是公司正文不落在个人设备上。

方案 B 的现成参考是 Persona 的多 manager：在公司电脑上跑一个"工作助手" manager，公司数据只存进它自己的库；个人的 hub 只负责转发和合并列表，不落库。它把分界线画在"整个助手"这一层，比我们只把"消息正文"留在工作电脑更彻底。真要做方案 B 时，可以按这个思路把 node 扩展成"带数据的 node"：公司正文的存储和搜索都在 node 本地完成，hub 只存元数据，并转发搜索请求。

## 7. 跟踪机制

几个竞品迭代极快：Persona 每天 300～470 个提交，OpenClaw 每天约 280 个。只分析一次快照，很快就会过时。

> 教训（2026-11-23）：最初分析的 `daidr/persona` 其实是一个 11-09 起就停更的镜像，真正的上游是 `nwverse/persona`。两周后复查时，已经落后 5,515 个提交，期间 Persona 大举进入了健康、位置、日历等"生活"领域。

- **清单**：`docs/research/competitors.json`，记录每个竞品**真正的上游**、上次复核的提交和日期。
- **检查**：`scripts/track-competitors.sh [名字]`。它只拉提交历史，不检出、也不运行竞品代码，然后报告：
  - 落后多少个提交、每天多少个；
  - 和我们相关方向的提交（Inbox、各 IM、生活数据、推送、同步、节点、审批）；
  - 落后超过 200 个提交时提示重新复核。
- **复核**：按本文的维度重新分析，更新对应章节，把清单里的 `reviewed_commit` / `reviewed_at` 改成当时分析的版本，一起提交。
- **节奏**：建议每周跑一次。
- **范围**（2026-11-23 起）：
  - **重点只跟踪 Persona**：它和我们的方向，即工作收件箱加上生活能力，重合度最高，迭代也最快。
  - **OpenClaw 不再跟踪**：方向已过时，文档里的分析保留作历史参考。
  - botmux、HappyClaw 落后较多时再看。
  - T3 Code（2026-11-24 加入）：不碰消息和生活数据，只跟踪 Agent 执行侧（provider、审批、MCP、远程），每天约 190 个提交，按月复核即可。

## 8. 参考资料

- OpenClaw 文档：[Architecture](https://docs.openclaw.ai/concepts/architecture)、[Remote access](https://docs.openclaw.ai/gateway/remote)、[Tailscale](https://docs.openclaw.ai/gateway/tailscale)
- Persona：[README](https://github.com/nwverse/persona)（真正的上游）；`docs/feature-map.md`、`docs/assistant/inbox.md`、`docs/assistant/knowledge.md`、`docs/assistant/health.md`、`docs/apple/phone-tools.md`、`docs/extensions/lark-migration.md`、`docs/assistant/unified-entry.md`；源码中的 `docs/server/architecture.md`、`docs/protocol/protocol.md`、`docs/assistant/inbox.md`、`docs/operations/network.md`
- botmux：[文档站](https://deepcoldy.github.io/botmux/)；platform 的 [v0.1.0 release](https://github.com/botmux-ai/botmux-platform/releases/tag/v0.1.0)
- HappyClaw：[README](https://github.com/riba2534/happyclaw)；源码中的 `docs/RUNTIME-ARCHITECTURE.md`、`docs/ACL-MATRIX.md`、`src/wechat.ts`、`src/qq.ts`、`src/feishu.ts`、`container/agent-runner/src/index.ts`
- herdr：[README](https://github.com/herdrdev/herdr)、[socket API](https://herdr.dev/docs/socket-api/)、`herdr --skill` 输出的 Agent 使用说明；源码中的 `src/agent_resume.rs`、`src/integration/`；本机规则文件 `~/.local/state/herdr/agent-detection/remote/claude.toml`
- T3 Code：[README](https://github.com/pingdotgg/t3code)；源码中的 `docs/internals/01_architecture.md`、`05_remote.md`、`06_t3-connect.md`，`docs/user/outside-agents.md`、`remote-access.md`、`permission-modes.md`、`workflows.md`、`portable-handoffs.md`、`mobile-notifications.md`，`apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`、`apps/server/src/project/AgentSessionScanner.ts`
- 微信接入现状：`sjzar/chatlog` 已于 2025-10 收到官方函件后删除代码，详见 [docs/connectors.md](connectors.md)
