# life-agent 使用指南

[返回首页](../README.md) · [工作台设置](#工作台设置) · [多端访问](#多端访问) · [Agent 协同](#agent-协同) · [渠道](#渠道) · [开发](#开发)

## 工作台设置

打开[设置](http://127.0.0.1:7788/?ui=2#/settings)，可以直接搜索「二维码」「静音」「审批」。返回设置列表时会保留搜索词。

- **常用设置**里可以调整本机偏好、连接设备、检查 AI 工具和消息渠道。外观、通知和默认打开页只影响当前设备。
- **工作台规则**里可以设置消息分类、任务与审批、团队协作和小刺跟进。修改后点「保存更改」或「撤销」，只影响当前这一组。消息规则对新消息生效。标有「待重启」的选项，请等任务结束后重启工作台。切页会保留未保存的修改，刷新或关闭页面前请先保存。
- **手机上**进入「手机连接」查看管理权限。若要调整工作台规则，在电脑右上角打开「设备配对」，找到这台手机后点「允许管理」。通知和重新配对在 App 右上角的「手机设置」里。

## 多端访问

工作台默认只监听 `127.0.0.1`。Android App 和其他电脑的节点可直接[扫码或输码配对](pairing.md)。需要从另一台设备的浏览器访问时，可以使用 Tailscale。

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

- **Hub 本机**　新装工作台的 Node 默认连接本机，不自动读取项目或外部会话。用 `make start AGENT=codex` 首次启动并接入已登录的工具，或在现有配置里启用 `node.enabled`、所需运行时和工作区。
- **其他电脑**　在目标 Hub 的工作台右上角点「设备配对 → 生成配对码」，回工作电脑的「设备配对 → 切换 Hub」输入 12 位配对码。核对并保存后点「连接」。也可以按以下步骤启动独立节点。

  ```bash
  cp node.example.yaml node.yaml      # 设置节点名、工作区与运行时
  ./bin/lifeagent node -config node.yaml
  ```

  - 打开节点日志中的本机管理地址，按[配对指南](pairing.md)输入 Hub 配对码，或选择 Tailscale 直连、自建中继。已有 `hub_url` 和 `token` 配置继续生效。
  - node 主动外连 hub，不需要开放入站端口。
  - 事件先写进本地的 SQLite outbox，断线重连后从上次确认的位置续传，不丢也不重复。

启用 worktree 隔离时，任务在独立的 git worktree（分支 `life-agent/<任务ID>`）里执行，并行任务互不干扰；产物留在分支上，由你决定合不合并。

### T3 Code 和 TRAE CLI

在工作台打开「设置 → AI 工具与项目」。点选工具，核对会话设置中的项目，发第一条消息，再在同一会话追问。「已检测到」说明在线节点能找到程序。请在执行电脑完成登录。

- **T3 Code**。先启动 T3 服务，确认可用模型。Mac 测试包双击「连接项目.command」，选择 T3 Code，输入 T3 中的 Codex 模型 ID 并选择可信 Git 项目。工作台会把任务目录登记到 T3，沿用 T3 的执行权限，可能允许访问项目以外的文件。停止等待后请去 T3 检查原线程，避免重复执行。已用 v0.1.11 验证工作台新建和同线程追问。如果提示服务不提供所选模型，请在执行电脑核对 T3 提供的模型，修正节点配置中的 `t3.model` 和 `t3.provider` 后重启节点。未收到回执时先检查 T3 原线程。
- **TRAE CLI**。安装[独立命令行工具](https://docs.trae.cn/cli_get-started-with-trae-cli-2?lang=zh)，在终端运行 `traecli login`。选择 TRAE CLI 和项目。执行时使用 `workspace-write` 沙箱。0.225.0 已验证未登录提示，登录后的真实回复和续聊仍待验证。若失败且没有会话编号，核对工具后从失败页新建，系统不会自动重发。

已有自定义配置时，按 [配置示例](../config.example.yaml) 的 node 段或 [独立节点示例](../node.example.yaml) 启用所选工具，检查路径和工作区，T3 填入实际 provider 和 model，再重启对应节点。两个工具默认关闭。启用后，普通任务和同一工作区的「小刺」「今天」输入框都可选。发送时才切换小刺，当前话题会把近期对话和未完成任务交给所选工具。想隔开对话请使用新话题。在本机节点选择 TRAE 时会检查登录，未登录可保留草稿，登录后点「重新检测」。两者使用节点和原线程的模型配置，不支持轮中追加、逐步审批、只读复核、分叉及接管外部原生线程。[旧历史只读命令](pd/history.md) 单独使用。

### Agent 预设

项目默认使用 Codex。预设省略 `runtime` 时使用 `codex`，新任务和未指定主助手的团队、小刺优先使用符合要求的 Codex 预设。显式配置和原有会话保留各自的运行时。

在 `config.yaml` 的 `agents:` 下写好常用的 Agent：名字、跑在哪台机器、哪个仓库、用哪个 CLI、固定指令。手机上派活只要选一个名字。界面会实时显示每个 Agent 能不能用，比如"节点 work-laptop 不在线"。也可以选"自定义"，临时指定机器和仓库。

### 网页推送

1. 让 hub 经 `tailscale serve` 提供 HTTPS 访问（见"多端访问"）。
2. **iPhone** 用 Safari 打开 `https://<机器名>.<tailnet>.ts.net:8443/#/settings?section=notifications`，点「分享 → 添加到主屏幕」。**从主屏幕图标打开**，在「设置 → 本机偏好 → 设备通知」点「开启通知」。iOS 只允许主屏幕上的网页应用接收推送。
   **Android 和电脑浏览器** 可直接在「设置 → 本机偏好 → 设备通知」点「开启通知」。
3. 点"测试"确认能收到推送。之后：
   - Agent 需要审批时会立即推送。通知上有"允许 / 拒绝"按钮（Android 和电脑支持；iOS 点开通知后在页面里操作），多台设备上先点的生效；
   - 任务完成或失败时推送，同一个任务的新通知会替换旧的。

推送内容端到端加密，推送服务只看得到密文。VAPID 密钥首次启动时自动生成，存在 `data_dir/vapid.json`。

### Android App

[下载 Android App](https://yintamaa.github.io/life-agent/)。手机与电脑连同一 Wi-Fi，在电脑工作台右上角点「设备配对 → 生成配对码」。打开 App 扫码或输入 12 位码，回到电脑输入手机显示的 8 位数字。手机和桌面使用相同的工作台，Agent 在选中的电脑上执行。电脑可单独授予手机管理权限。

App 还支持以下原生功能。

- 按授权采集短信和所选 App 的通知并上报 hub；
- 和 hub 保持长连接接收审批和任务提醒，不依赖 Google 推送服务（国产手机通常没有）；
- 审批通知上直接点「允许 / 拒绝」。

安装、授权和各品牌的后台设置见 [android.md](android.md)。iPhone 继续用上面的 PWA。

### 外部会话

节点可以发现终端、编辑器和桌面应用里的 Claude Code 与 Codex 会话。支持直连的会话默认允许追加指令，沿用原进程权限。升级时省略控制选项也会开启。

- **只看进度**。内置节点设 `node.outside.control: false`，独立节点设 `outside.control: false`。
- **分开执行**。等会话空闲后点「创建分支」。
- **重启后恢复**。节点上线后，在「历史会话」搜索记录，复制命令恢复原会话，或选「从历史继续」创建独立任务。

详见[外部会话设计](design-agents.md#37-你自己开的会话外部会话)。

### 审批与沙箱

下表是 Claude Code 的默认工具策略。其他运行时的权限见表后说明。

| 自动放行 | 需要审批 | 直接拒绝 |
|---|---|---|
| 只读工具（Read、Grep、Glob 等）；修改**任务工作区内**的文件；不含管道或重定向的白名单命令（`git status`、`go test` 等） | 其余命令（如 `git push`、带重定向的命令）、改工作区外的文件、联网抓取、MCP 工具 | 命中禁止规则（`rm -rf /`、`git push --force`、`sudo` 等） |

- **Claude Code**：每个工具调用都经过 PreToolUse hook（`lifeagent hook`）。需要审批的会推到所有设备，先点的生效；超时自动拒绝。hook 出任何异常都按拒绝处理，绝不放行。
- **Antigravity CLI（agy）**：默认随外部会话发现显示有记录的会话。节点的 `agy.enabled` 默认关闭，启用后通过官方 CLI 派活。原会话已退出且有匹配的非 worktree 工作区时可点「继续原会话」，这会写入原 ID。详见[接入与限制](design-agents.md#38-antigravity-cli)。
- **Codex**：小刺通过 app-server 请求审批。普通任务使用 exec 和 `workspace-write` 沙箱兜底：只能写任务工作区，默认不能联网。

规则都在 `node.approval` 下可调。设计细节见 [design-agents.md](design-agents.md)。

> 隐私提示：从会话派任务时，最近的消息会作为上下文发给模型服务商（Anthropic / OpenAI）。公司会话请先确认是否符合公司规范。

## 渠道

在「消息 → 渠道管理」查看已有连接。消息页默认合并展示非告警会话，多个来源可以组合筛选，点击「全部渠道」复原。线上告警在「更多」内，收起时仍显示告警数。

下表记录适配器实现和测试边界。当前 12 类来源均缺少完整的[正式验收](connectors.md#多渠道收件箱与验证范围)，暂不推荐新接入。表中读写列描述代码能力。

| 渠道 | 接入方式 | 读 | 发 | 实时性 | 状态 |
|---|---|---|---|---|---|
| 飞书 | [LarkAgentX 扩展](extensions.md) | 归档与图片 | 确认发送文字、话题回复 | 扩展事件和增量同步 | 已验证真实登录和同步，发送仅离线验证 |
| 微信 | 读**已解密**的 4.x 本地库镜像（本项目不做解密） | 本地记录 | — | 轮询，默认 10s | 用伪造的解密库测过 |
| QQ | OneBot v11 正向 WS（NapCatQQ） | 私聊和群聊 | 文字和引用（`qq.send`） | 实时推送 | 模拟 OneBot 收发、引用和图片接口通过，待真机验证 |
| 邮件 | IMAP，多账号；按线程归并为会话 | 邮件正文 | — | 轮询，默认 60s | 只测过解析部分 |
| Discord | Bot（Gateway 实时 + REST 补拉历史） | 机器人有权查看的频道、话题和私信 | 文字和引用（`discord.send`） | 实时 | 模拟事件与接口，未接真实服务器 |
| Telegram | 专用 Bot | Bot 可见的新消息 | 文字、引用 | 长轮询 | 模拟 API |
| Slack | 授权 token 和会话清单 | 指定会话主时间线 | 文字、线程回复 | 默认 1 分钟 | 模拟 API |
| iMessage | Mac 的 chat.db | 纯文本和附件占位 | — | 默认 15 秒 | 临时 SQLite |
| 企业微信 | 智能机器人 | 机器人回调 | 手动 Markdown 消息 | 长连接 | 模拟 WebSocket |
| 钉钉 | Stream 机器人 | 机器人回调 | 有效会话内手动回复 | 长连接 | 模拟 WebSocket 和 HTTP |
| 短信 | Android 采集端 | 收件箱和已发送 | — | 设备上报 | Android 15 模拟器，缺真机短信验证 |
| 手机通知 | Android 采集端 | 已选应用的通知摘要 | — | 设备上报 | Android 15 模拟器，缺真机通知验证 |

各渠道的配置步骤、风险和取舍见 [connectors.md](connectors.md)。

## 分拣规则（`internal/triage`）

- **需要看**：未回复的私聊、@我、VIP 发送者。你在会话里发言即自动清除，也可以手动"标记已处理"。
- **知悉 / 噪音**：普通群聊和邮件归入知悉，普通机器人通知和规则静音会话归入噪音。可在本机「消息 → 分拣」开启[飞书 AI 分拣](knowledge/inbox-triage.md)，默认关闭。开启后会向模型提供近期消息上下文。
- **线上告警**：标题命中告警关键词的会话，或机器人告警消息占多数（至少 3 条，且至少占一半）的会话。告警会话不出现在其它栏。
- **历史回填**：首次接入时回填的历史视为已读。之后的新消息，包括 hub 停机后补拉的，照常计未读。
- 规则都在 `config.yaml` 的 `triage:` 下可调。

## 开发

- 前端开发：`make dev` 起后端，另开 `cd web && pnpm dev`（`/api` 代理到 7788）。
- 工作台和开发预览都使用本机服务，连接失败时显示错误。新版入口为 `http://127.0.0.1:7788/?ui=2#/today`。示例数据仅用于隔离测试。
- 常开的 Mac 上常驻运行：见 `deploy/com.lifeagent.hub.plist`。
- 测试用 `make test`，独立包验证用 `make test-packages`。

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

- **单一 hub**：常开的 Mac 上跑一个进程，集中保存消息和任务状态。各设备只是访问它的窗口，不在设备之间同步数据。为什么 hub 是刚需，见竞品分析第 3 节。
- **连接器只负责搬运数据**：实现 `pkg/channel` 的 `Connector` 即可接入新渠道，UI 和分拣逻辑不用动。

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
