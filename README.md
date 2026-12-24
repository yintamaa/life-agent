<div align="center">

# Moki · 小刺

**一个人，一支 AI 团队。**

小刺是你的自托管 AI 工作平台。把消息整理成待办，把任务交给电脑上的 Agent，在手机上看进度、处理审批。

仓库已从 `life-agent` 更名为 `moki-xiaoci`。命令仍是 `lifeagent`，已有设备无需重新配对。

[下载 App](https://yintamaa.github.io/moki-xiaoci/) · [快速开始](#快速开始) · [消息验证范围](docs/guide.md#渠道) · [配置 Agent](docs/guide.md#agent-协同) · [手机访问](docs/guide.md#多端访问)

[![下载 Android 版 APK](docs/assets/android-download.svg)](https://github.com/yintamaa/moki-xiaoci/releases/latest/download/life-agent.apk)

Android 8.0+ · [扫码下载与历史版本](https://yintamaa.github.io/moki-xiaoci/) · [检查更新](docs/android.md#检查更新) · [连接工作台](docs/android.md#3-安装和首次设置) · [iOS 原生工程](docs/ios.md) · [iPhone 网页版](docs/guide.md#网页推送)

**旧版更新**　Android 0.6.3 及更早版本如果查不到更新，请从上方下载 `life-agent.apk`，打开后选择「更新」。不要先卸载。iPhone 请按 [iOS 指南](docs/ios.md#检查更新)用原签名覆盖安装。

**连上电脑**　同一局域网的 Hub 会自动出现在手机的[可加入的 Hub](docs/pairing.md#发现可加入的-hub)里。对照电脑右上角「设备配对」中的六位标记，手机点「连接」，再在这台电脑上生成配对码，输入 12 位码。也可直接扫码。已配对的手机要在外面用，先让两端连上 Tailscale，电脑点「启用两种直连」，手机在原 Wi-Fi 下点「立即检测」。也可选「跨网连接」，中继可用后扫码或粘贴邀请。两端使用相同默认中继时也能只输 9 位。回电脑确认后即可使用。[查看局域网、Tailscale 和公网中继状态](docs/pairing.md#查看状态和换网)。

<details>
<summary>在电脑上看？展开下载二维码</summary>

<a href="https://yintamaa.github.io/moki-xiaoci/"><img src="docs/assets/android-download-qr.png" width="185" alt="用手机系统相机扫码打开下载页"></a>

<sub>用手机系统相机扫码打开下载页。安装后，请在 App 里扫电脑工作台生成的配对码。</sub>
</details>

<sub>新版「今天」页 · 示例数据</sub>

</div>

## 查看消息和会话动态

打开「消息」查看已接入的聊天、邮件和通知。飞书不见了，可在「消息 → 渠道管理」查看状态和[恢复方法](docs/extensions.md#找回飞书)。看 Agent 回复、待审批和失败提醒，请在电脑点「查找会话 → 会话动态」，手机点「会话 → 会话动态」。手机和电脑共用[会话思考等级与消息](docs/guide.md#会话思考等级与消息)。

1. **找到它。** 打开「消息 → 需要看」，直接翻到原会话，看看大家之前讨论过什么。
2. **交给 Agent。** 选好工作区，描述需要核实的问题和希望得到的结果。Agent 会带上最近的消息开工。
3. **确认回复。** 在「今天」查看进度、处理审批。支持发送的渠道里，你可以改好草稿再发回原会话。

也可以把消息加入「待办」，或让[小刺](docs/design-agents.md#36-小刺常驻主会话)把任务拆给多个 Agent，逐项验收。

## 快速开始

**已有本机测试包**　解压到可写目录，Mac 双击 `Start.command`，Linux 在终端运行 `./start.sh`。看到 listening 后打开 [今天](http://127.0.0.1:7788/#/today)。如需直接接入 Codex，在第一次启动前先在解压目录执行 `./bin/lifeagent init -agent codex -project "/可信项目根目录"`。测试包由开发者在目标系统用 `make bundle` 构建，未经公证，未公开发布。

[公开依赖与安装入口](docs/knowledge/public-dependencies.md) · [飞书项目与 GitHub 交付](docs/knowledge/meego-delivery.md)

**从源码启动**　在电脑上安装 Go 1.26+、Node.js 22、pnpm、Git 和 Make。在已克隆的仓库根目录运行

```sh
make start
```

首次启动会创建本机配置，分别启动 Hub 和本机 Node 两个子进程，自动选中当前 Git 仓库。打开[新建会话](http://127.0.0.1:7788/#/new)，选一个通过初检的工具，发送「概括这个项目的启动步骤，不要改文件」。首次接入的仓库默认在独立 Git 工作树中执行。以后用 `make start` 或 `make run` 启动，已有配置原样保留。

**更新工作台**　支持热加载的节点会自动重读已保存的会话开关、并发数、审批等待时长和工具路径、模型。运行 `make node-status` 核对实际版本。改完代码用 `make upgrade-all` 一次构建并切换执行器与 Hub，也可分别用 `make upgrade-node` 和 `make upgrade`。已接收的任务继续由原版本处理。旧节点首次迁移需空闲后完整重启一次。[更新与恢复](docs/guide.md#更新工作台)

工作台会逐项检查首次发现的本机命令，不会自动发消息。没有可用工具时，打开[设置 → AI 工具与项目](http://127.0.0.1:7788/#/settings?setup=agent)，按提示在电脑上安装或登录，再点「重新检查」。新安装或更新的工具可能需要点「在此项目启用」。同一位置也能停用工具。[各工具检查范围](docs/guide.md#发现和启用运行工具)

**添加其他项目**　在运行工作台的电脑打开「新建会话 → 工作区 → 添加工作区」，确认文件夹和执行方式，再在「管理工具」里为这个项目启用需要的工具。手机回到「工作区」刷新列表。显示「待重启」时，请先等任务、待发和审批处理完，再完整重启工作台。[切换、授权与恢复](docs/guide.md#新建会话选择工作区)

要更改首次启动的默认仓库，可在首次启动时运行 `make start PROJECT="/可信项目的根目录"`。只接入一个工具可加 `AGENT=codex`、`AGENT=claude` 或 `AGENT=agy`。工具沿用电脑上的权限。

**找回终端会话**　电脑按 ⌘K 或 Ctrl+K，手机点「会话」，按工具名或标题找本机的 Codex、Claude Code 和 agy 对话。新工作台默认显示活跃窗口和历史，打开有控制通道的窗口就能在原对话里继续。旧版配置和各工具条件见[外部会话](docs/guide.md#外部会话)。

电脑的 Node 默认接入本机 Hub。要把这台电脑的项目交给另一台工作台管理，打开 [切换 Hub](http://127.0.0.1:7788/#/settings?section=pairing&node=1)，选择目标 Hub 后输入那台电脑生成的配对码，也可以直接输码，双方核对并保存后点「连接」。[连接和切回说明](docs/pairing.md)

打开 [设置](http://127.0.0.1:7788/#/settings)，选择「AI 工具与项目」「消息渠道」或「手机安装指南」。也可以直接搜「静音」「审批」等关键词。自定义配置按[节点与预设](docs/guide.md#agent-协同)调整。

**已打开空白测试包**　在新版 Mac 包里双击 `连接项目.command`，选一个已登录的命令行工具和有提交记录的 Git 项目。也可以在安装目录执行 `./bin/lifeagent -open -agent codex -project "/项目根目录"`。项目另开在本机 7791 端口，消息、待办与原工作台分开保存。下次选相同的工具和文件夹继续。自定义配置请按上方「节点与预设」设置。

- **先跑 Agent**　点「新建会话」，核对项目和工具，试试「概括这个项目的启动步骤，不要改文件」。
- **已有消息来源**　打开「消息 → 渠道管理」查看已有连接。新渠道通过端到端验收后开放。[查看各渠道验证进度](docs/guide.md#渠道)

> **隐私与权限**　消息保存在自托管的 Hub 上。从会话派任务时，近期消息会发给模型服务商。已授权的工作台客户端也能看到本机其他目录的外部会话，并通过支持的通道操作原窗口，沿用原进程权限。只想查看或不想分享时，可[限制控制和发现](docs/guide.md#外部会话)。

## 更多用法

| 想做什么 | 从这里开始 |
| --- | --- |
| 用 T3 Code 或 TRAE CLI 做任务 | [连接项目](docs/guide.md#t3-code-和-trae-cli) · T3 新建和追问已实测，TRAE 还需登录后验证 |
| 查看以前的 T3 或 TRAE 对话 | [本机只读历史](docs/pd/history.md) · 不能接管这些旧对话 |
| 在手机上接收审批和任务提醒 | [网页推送](docs/guide.md#网页推送) · [Android App](docs/android.md) · [iOS App 前台提醒](docs/ios.md) |
| 让小刺查阅文档和仓库 | [记忆与知识库](docs/knowledge/memory-dev.md) |
| 把重复任务交给固定团队 | [团队与工作流](docs/design-agents.md#39-常驻-agent团队与工作流) · [消息规则](docs/design-agents.md#310-消息规则与确认回复) |
| 了解项目或参与开发 | [产品规划](docs/product-life.md) · [同类项目对比](docs/competitive-analysis.md) · [开发指南](docs/guide.md#开发) |
