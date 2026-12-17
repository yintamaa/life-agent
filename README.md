# life-agent

**[Android · 下载与安装](#android-app)** · [手机网页版](#手机上管理pwa--推送) · [部署 hub](#快速开始)

**个人生活大一统的 Agent：你生活里散落各处的信息收进一个中心，自动整理成"今天要关心什么"，再让 Agent 帮你处理。**

- **信息都在一个地方**：
  - 消息：微信、飞书、QQ、Discord、Telegram、Slack、iMessage、企业微信、钉钉、多个邮箱、短信和手机通知。支持范围见下表。
  - 生活数据：账单、快递、行程、日程、健康、智能家居，规划中。
- **自动整理**：分拣出"需要看"、@我、告警；从短信和邮件里识别快递取件码、账单、行程、订阅（规划中）；每天一份"今天"简报。
- **长期记忆与知识库**。在「记忆」手动贡献知识，或通过「挂链接」添加飞书单篇、Wiki 目录、云盘文件夹、Codebase 仓库或仓库前缀。小刺会同步、分组、去重并保留出处，可开启只读模型归纳。[支持范围与使用方式](docs/knowledge/memory-dev.md)。
- **常驻 Agent、团队和工作流**。在「Agent」页保存常用会话和定时指令，组建有固定成员的团队，或编排支持条件、并行、定时和人工确认的工作流。消息里的「交给 Agent」可以直接使用这些配置。[使用方式](docs/design-agents.md#39-常驻-agent团队与工作流)。
- **从新消息启动工作流**。在会话里点「消息规则」，按关键词或提及创建待确认记录。确认后可交给固定团队执行，最后审核草稿再发回原会话。[设置示例和权限边界](docs/design-agents.md#310-消息规则与确认回复)。
- **小刺替你调度**：你只跟小刺说需求，它把事情拆成便签，派给各台机器上的 Agent，逐条对照完成标准验收，不达标就打回，只有要你拍板的事才找你（[设计](docs/design-agents.md#36-小刺常驻主会话)）。
- **Agent 帮你处理**：任意会话一键"交给 Agent"。Agent 跑在你各台机器上，驱动 Claude Code、Codex 或 Antigravity CLI，权限策略依运行时而定，结果再回到原会话。
- **看得到你自己开的 Agent**：你在终端、VS Code、桌面 App 里开的 Claude Code / Codex 也列在侧栏，点开就能看到它正在做什么；默认允许在支持直连的会话里聊天或追加指令，沿用原进程权限。升级时省略该项也会开启。仅查看请在内置节点设置 `node.outside.control: false`，独立节点设置 `outside.control: false`。需要独立任务时，等会话空闲再点「创建分支」。电脑重启后，节点上线即可在「历史会话」搜索和回看已保存的记录，复制命令恢复原会话或「从历史继续」创建独立任务（[设计](docs/design-agents.md#37-你自己开的会话外部会话)）。
- **一个中心，多端访问**：常开的 Mac 上跑一个 hub，手机、电脑经 Tailscale 访问。打开就是“今天”：吉祥物小刺（一只像素刺猬）用表情告诉你有没有事要你管，下面列出等你批准的操作和要看的消息。界面设计见 [docs/design-ui.md](docs/design-ui.md)。

产品规划（数据源目录、生活场景、优先级）见 [docs/product-life.md](docs/product-life.md)。

## 和 OpenClaw / Persona / botmux / Multica / HappyClaw / T3 Code 有什么不同

| | 任务从哪来 | Agent 拿得到的上下文 | 存 IM 正文 | 微信 / QQ 聊天记录 | 重量 |
|---|---|---|---|---|---|
| OpenClaw | IM 私聊汇入一个 AI 助手 | 和助手的对话 | 只存 AI 对话 | ✗ | 重 |
| Persona | 和主 Agent 对话；Inbox | Inbox 分诊上下文、知识库（按天存全文，回填需审批） | 知识库存（365 天） | ✗（微信只有 iLink bot，没有 QQ） | 重 |
| botmux | 飞书话题（一个话题一个 CLI） | 当前话题 | ✗（留在飞书） | ✗ | 中 |
| Multica | issue 看板 | issue 内容 | ✗ | ✗ | 中重 |
| HappyClaw | Web 和 8 个 IM 机器人里与 Bot 对话、定时任务 | 和 Bot 的会话 | 只存 Bot 会话 | ✗（都是官方 Bot 通道） | 中重（多用户 Node 单体） |
| T3 Code | 自己开的 thread、定时任务、webhook、issue | 和 Agent 的对话、仓库 | 只存 Agent 对话 | ✗（没有任何 IM 连接器） | 重（多端原生 App + 托管中继） |
| **life-agent** | **全渠道消息**、看板、主 Agent | **完整的 IM 历史和全文搜索** | ✅ | ✅ | 轻 |

其他项目都把 IM 当作给 Agent 下指令的入口；我们把**你的生活数据**当作核心：先汇总、先整理，Agent 是帮你打理的手。工作编排只是其中一块。

- 详细的定位、多端同步对比和借鉴清单：[docs/competitive-analysis.md](docs/competitive-analysis.md)
- Agent 协同设计（草案）：[docs/design-agents.md](docs/design-agents.md)

## 架构

```
 连接器（每个账号一个，进程内 goroutine）
 ┌ feishu ┐┌ wechat ┐┌  qq   ┐┌ mail:gmail ┐┌ mail:work ┐ …
 └───┬────┘└───┬────┘└───┬───┘└─────┬──────┘└─────┬─────┘
     └─────────┴── model.Conversation / model.Message ──┘
                          │
                 Hub：SQLite + FTS5(trigram)
                 去重 · 未读 · 分拣(triage) · 告警识别 · 搜索
                          │
                 HTTP API + SSE  ──  React UI（嵌入二进制）
                          │
               Tailscale ── 手机 / 电脑 / iPad
```

- **单一 hub**：常开的 Mac 上跑一个进程，所有数据只存在这里。各设备只是访问它的窗口，不在设备之间同步数据。为什么 hub 是刚需，见竞品分析第 3 节。
- **连接器只负责搬运数据**：实现 `pkg/channel` 的 `Connector` 即可接入新渠道，UI 和分拣逻辑不用动。

## 渠道

消息页默认合并展示非告警会话。点击一个或多个渠道组合筛选，点击「全部渠道」复原。各渠道的数字是未读会话数，线上告警单列。QQ、Discord 和 Telegram 支持引用回复和图片预览。发送开关、授权和图片限制见[渠道接入说明](docs/connectors.md)。

| 渠道 | 接入方式 | 读 | 发 | 实时性 | 状态 |
|---|---|---|---|---|---|
| 飞书 | Persona 的 `larkx`（LarkAgentX） | 归档与图片已离线验证 | 只读 | 扩展事件和增量同步 | 插件的扫码登录尚未接通，旧来源仅保留历史 |
| 微信 | 读**已解密**的 4.x 本地库镜像（本项目不做解密） | ✅ | — | 轮询，默认 10s | 用伪造的解密库测过 |
| QQ | OneBot v11 正向 WS（NapCatQQ） | ✅ | ✅（`qq.send`） | 实时推送 | 模拟 OneBot 收发、引用和图片接口通过，待真机验证 |
| 邮件 | IMAP，多账号；按线程归并为会话 | ✅ | — | 轮询，默认 60s | 只测过解析部分 |
| Discord | Bot（Gateway 实时 + REST 补拉历史） | ✅ Bot 所在服务器的频道（含历史）、发给 Bot 的私信 | ✅（`discord.send`） | 实时 | 用伪造事件测过，未接真实服务器 |
| Telegram | 专用 Bot | Bot 可见的新消息 | 文字、引用 | 长轮询 | 模拟 API |
| Slack | 授权 token 和会话清单 | 指定会话主时间线 | 文字、线程回复 | 默认 1 分钟 | 模拟 API |
| iMessage | Mac 的 chat.db | 纯文本和附件占位 | — | 默认 15 秒 | 临时 SQLite |
| 企业微信 | 智能机器人 | 机器人回调 | 手动 Markdown 消息 | 长连接 | 模拟 WebSocket |
| 钉钉 | Stream 机器人 | 机器人回调 | 有效会话内手动回复 | 长连接 | 模拟 WebSocket 和 HTTP |
| 短信 / 手机通知 | Android App 读短信和所选 App 的通知，推给 hub（`device.enabled`） | ✅ 短信收件箱和已发送；支付、银行、快递等 App 的通知 | — | 实时（短信几秒内） | 在 Android 15 模拟器上端到端验证，未上真机 |

各渠道的配置步骤、风险和取舍见 [docs/connectors.md](docs/connectors.md)。

## 快速开始

依赖：Go（`make` 会通过 `GOTOOLCHAIN` 自动下载所需版本）、Node 22 和 pnpm。飞书消息走 [Persona 扩展](docs/extensions.md)，任务执行工具独立配置。

```bash
cp config.example.yaml config.yaml   # 按需启用渠道
make build                           # 前端 + 单一二进制 bin/lifeagent
./bin/lifeagent -config config.yaml  # 打开 http://127.0.0.1:7788
make test
```

- 前端开发：`make dev` 起后端，另开 `cd web && pnpm dev`（`/api` 代理到 7788）。
- 脱离后端预览：`VITE_MOCK=1 pnpm dev`，使用示例数据。
- 常开的 Mac 上常驻运行：见 `deploy/com.lifeagent.hub.plist`。

## 多端访问

hub 默认只监听 `127.0.0.1`。其它设备通过 Tailscale 访问：

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:7788
```

然后在 `config.yaml` 打开 `auth.tailscale`，只放行你自己的 Tailscale 账号。hub 会用 `tailscale whois` 反查请求来源，不会只凭请求头放行。

多端一致性：
- 已读、已处理状态存在 hub 上，所有设备共享。
- 实时更新通过 SSE 推送，断线重连后自动补发漏掉的变更。
- "标记已处理"带版本校验：处理期间来了新消息，就不会被一起清掉。
- 发送带幂等键：网络抖动重试不会重复发送。

## Agent 协同

在任意会话里点"交给 Agent"，写一句指示，选好在哪台机器、哪个工作区、选用 Claude Code、Codex 或 Antigravity CLI。Agent 会带着这个会话最近的消息开工；做完给出总结，如果需要回复原会话，会附一份草稿，你确认后才会发出去。

```
消息 ──"交给 Agent"──► 任务──► node：git worktree + Claude Code / Codex / agy
  ▲                                         │ 需要审批的操作 → 手机 / 电脑，先到者生效
  └──────── 回复草稿，你确认后发回原会话 ◄───────┘
```

### 跑 Agent 的机器（node）

- **hub 本机**：在 `config.yaml` 里设置 `node.enabled: true`，配置运行时和工作区。
- **其它机器**（比如工作电脑，公司代码只在这台机器上被读写）：

  ```bash
  cp node.example.yaml node.yaml      # 填 hub_url（tailscale serve 地址）和 token
  ./bin/lifeagent node -config node.yaml
  ```

  - node 主动外连 hub，不需要开放入站端口。
  - 事件先写进本地的 SQLite outbox，断线重连后从上次确认的位置续传，不丢也不重复。

每个任务在独立的 git worktree（分支 `life-agent/<任务ID>`）里执行，并行任务互不干扰；产物留在分支上，由你决定合不合并。

### Agent 预设

项目默认使用 Codex。预设省略 `runtime` 时使用 `codex`，新任务和未指定主助手的团队、小刺优先使用符合要求的 Codex 预设。显式配置和原有会话保留各自的运行时。

在 `config.yaml` 的 `agents:` 下写好常用的 Agent：名字、跑在哪台机器、哪个仓库、用哪个 CLI、固定指令。手机上派活只要选一个名字。界面会实时显示每个 Agent 能不能用，比如"节点 work-laptop 不在线"。也可以选"自定义"，临时指定机器和仓库。

### 手机上管理（PWA + 推送）

1. 让 hub 经 `tailscale serve` 提供 HTTPS 访问（见"多端访问"）。
2. **iPhone**：用 Safari 打开 `https://<机器名>.<tailnet>.ts.net:8443/#/settings?section=notifications`，点"分享 → 添加到主屏幕"，**从主屏幕图标打开**，再在「设置 → 通知」点"开启通知"。iOS 只允许主屏幕上的网页应用接收推送。
   **Android / 电脑**：直接在「设置 → 通知」点"开启通知"。
3. 点"测试"确认能收到推送。之后：
   - Agent 需要审批时会立即推送。通知上有"允许 / 拒绝"按钮（Android 和电脑支持；iOS 点开通知后在页面里操作），多台设备上先点的生效；
   - 任务完成或失败时推送，同一个任务的新通知会替换旧的。

推送内容端到端加密，推送服务只看得到密文。VAPID 密钥首次启动时自动生成，存在 `data_dir/vapid.json`。

### Android App

**Android 8.0 及以上**。先在电脑上[启动 hub](#快速开始)，确认手机浏览器能打开它。只用工作台可以直接用网页版。

1. 在手机浏览器打开 [GitHub Releases](https://github.com/yintamaa/life-agent/releases)。如果版本的 **Assets** 里有 `.apk`，点它下载。源码压缩包不能安装。
2. 如果没有 APK，可[用 GitHub Actions 获取试用包](docs/android.md#获取-apk)，也可以在电脑上[自行编译](docs/android.md#6-编译)。
3. 打开下载的 APK，按系统提示允许当前来源安装。打开 App，在「设置」填入手机能访问的 hub 地址，点「保存并连接」。

App 内展示同一个工作台，另外支持以下功能：

- 采集短信和所选 App 的通知，交给 hub 识别快递、动账、账单；
- 和 hub 保持长连接接收审批和任务提醒，不依赖 Google 推送服务（国产手机通常没有）；
- 审批通知上直接点「允许 / 拒绝」。

安装、授权和各品牌的后台设置见 [docs/android.md](docs/android.md)。iPhone 继续用上面的 PWA。

### 审批（默认：执行，但每一步有副作用的操作都要你批准）

| 自动放行 | 需要审批 | 直接拒绝 |
|---|---|---|
| 只读工具（Read、Grep、Glob 等）；修改**任务工作区内**的文件；不含管道或重定向的白名单命令（`git status`、`go test` 等） | 其余命令（如 `git push`、带重定向的命令）、改工作区外的文件、联网抓取、MCP 工具 | 命中禁止规则（`rm -rf /`、`git push --force`、`sudo` 等） |

- **Claude Code**：每个工具调用都经过 PreToolUse hook（`lifeagent hook`）。需要审批的会推到所有设备，先点的生效；超时自动拒绝。hook 出任何异常都按拒绝处理，绝不放行。
- **Antigravity CLI（agy）**：默认随外部会话发现显示有记录的会话。节点的 `agy.enabled` 默认关闭，启用后通过官方 CLI 派活。原会话已退出且有匹配的非 worktree 工作区时可点「继续原会话」，这会写入原 ID。详见[接入与限制](docs/design-agents.md#38-antigravity-cli)。
- **Codex**：无交互模式没有让人审批的通道，所以改用 `workspace-write` 沙箱兜底：只能写任务工作区，默认不能联网。

规则都在 `node.approval` 下可调。设计细节见 [docs/design-agents.md](docs/design-agents.md)。

> 隐私提示：从会话派任务时，最近的消息会作为上下文发给模型服务商（Anthropic / OpenAI）。公司会话请先确认是否符合公司规范。

## 分拣规则（`internal/triage`）

- **需要看**：未回复的私聊、@我、VIP 发送者。你在会话里发言即自动清除，也可以手动"标记已处理"。
- **知悉 / 噪音**：普通群聊和邮件归入知悉，普通机器人通知和规则静音会话归入噪音。可在本机「消息 → 分拣」开启[飞书 AI 分拣](docs/knowledge/inbox-triage.md)，默认关闭。开启后会向模型提供近期消息上下文。
- **线上告警**：标题命中告警关键词的会话，或机器人告警消息占多数（至少 3 条，且至少占一半）的会话。告警会话不出现在其它栏。
- **历史回填**：首次接入时回填的历史视为已读。之后的新消息，包括 hub 停机后补拉的，照常计未读。
- 规则都在 `config.yaml` 的 `triage:` 下可调。

## 路线图

- [x] 连接器框架：飞书、微信（只读）、QQ、多邮箱
- [x] 收件箱界面：需要看 / 知悉 / 噪音 / 全部 / 未读 / @我 / 私聊 / 群聊 / 线上告警，全文搜索
- [x] 多端同步 v1：Tailscale 鉴权、变更序号续传、已处理版本校验、发送幂等
- [ ] 消息推送：会话变成"需要看"时也推送（审批和任务推送已完成）
- [ ] LLM 分拣：分成"需要处理 / 知悉 / 噪音"三档
- [x] Agent 运行时适配：Claude Code（逐步审批）、Codex（沙箱）、Antigravity CLI（终端沙箱），可选 git worktree
- [x] node 模式：远程机器主动外连 hub，durable outbox 断线续传
- [x] 个人待办（`#/personal`）支持随手记、从消息加入、截止日期和手动完成。委托 Agent 后可查看关联任务进度。
- [x] 会话与审批（`#/today`）：从消息一键转任务、手机审批（先到者生效）、回复草稿确认后发回
- [x] 跨端多 Agent 管理：Agent 预设、侧栏新建会话、PWA 加推送（审批和完成通知，通知里直接审批）
- [ ] node 承载连接器：飞书跑在工作电脑上（需要先决定数据是否离开工作电脑，见设计文档）
- [ ] 规则触发任务：如告警栏里的卡片自动触发诊断 skill
- [x] 主 Agent 拆解任务，多 node 并行（团队模式）
- [x] Telegram Bot、Slack、iMessage、企业微信机器人、钉钉机器人、按应用分开的 Android 通知摘要
- [x] 常驻会话与定时指令、保存团队、顺序工作流与执行前确认
- [x] 常驻会话来源限制与上报费用阈值、远程节点重连核对、工作流定时、条件和并行汇合
- [x] Slack 近期线程轮询、消息页历史翻页
- [ ] Telegram 个人账号、WhatsApp 原生消息、日历式工作流调度

## 目录

```
cmd/lifeagent/          主程序：hub（默认）、`node`（独立节点）、`hook`（审批钩子）
internal/connector/     各平台连接器实现，含飞书、邮件与手机上报
internal/store/         SQLite 存储、视图、搜索、变更序号
internal/triage/        分拣规则
pkg/agent/              Agent CLI 适配：Claude Code、Codex、Antigravity CLI
pkg/approval/           工具审批、工作区判断与只读策略
pkg/channel/            消息模型、收发接口、连接生命周期与轮询
pkg/memory/             记忆候选、检索词、项目范围与上下文组装
pkg/workflow/           工作流快照、步骤确认、并行汇合与重试
pkg/scheduler/          FIFO 并发调度、定时节奏与上次运行结果判断
pkg/note/               便签生命周期、逐项验收与返工
pkg/goal/               目标轮次、暂停恢复与交付验收
pkg/roles/              长期角色、临时分工和复核名额
internal/node/          节点：worktree、审批策略、hook、与 hub 的链路（outbox）
internal/work/          hub 侧编排：任务、节点注册、审批、消息转任务
internal/api/           REST + SSE + 鉴权 + 静态资源
web/                    Vite + React 前端（构建产物嵌入二进制）
android/                Android App：短信与通知采集、长连接推送，界面内嵌 web/
docs/                   渠道接入说明、竞品分析、Agent 协同设计
deploy/                 launchd 常驻配置
```
