<div align="center">

# life-agent

**一个自托管的消息工作台。看今天有哪些事要处理，把任务交给你电脑上的 Agent。**

[快速开始](#快速开始) · [接入消息](docs/connectors.md) · [配置 Agent](docs/guide.md#agent-协同) · [手机访问](docs/guide.md#多端访问)

**Android 8.0+** · 暂未发布 APK，[自行编译](docs/android.md#6-编译) 后[连接 Hub](docs/android.md#3-安装和首次设置)　｜　**iPhone** · [用 Safari 添加到主屏幕](docs/guide.md#网页推送)

![新版「今天」页，左侧列出运行中的会话，右侧显示等待批准的命令和待确认的任务](docs/assets/today.png)

<sub>新版「今天」页 · 示例数据</sub>

</div>

## 从一条消息开始

> 群里有人 @你，问「周四评审前能把计量方案的风险项补一下吗？」

1. **找到它。** 打开「消息 → 需要看」，直接翻到原会话，看看大家之前讨论过什么。
2. **交给 Agent。** 选好工作区，写下「对照仓库里的方案列出风险，标明依据，拟一条群回复」。Agent 会带上最近的消息开工。
3. **确认回复。** 在「今天」查看进度、处理审批。支持发送的渠道里，你可以改好草稿再发回原会话。

也可以把消息加入「待办」，或让[小刺](docs/design-agents.md#36-小刺常驻主会话)把任务拆给多个 Agent，逐项验收。

## 快速开始

安装 Go、Node.js 22、pnpm 和 Make，在仓库根目录运行以下命令。已有的配置会保留。

```sh
cp -n config.example.yaml config.yaml
make run
```

打开 [新版「今天」页](http://127.0.0.1:7788/?ui=2#/today)。首次使用示例配置时，消息渠道和执行节点都未启用，页面里不会出现截图中的示例任务。

- **先收消息**　打开「消息 → 接入渠道」，按[渠道说明](docs/connectors.md)接入一个账号。飞书使用 [LarkAgentX 扩展](docs/extensions.md)。
- **先跑 Agent**　在 `config.yaml` 中将 `node.enabled` 设为 `true`，按[节点与预设](docs/guide.md#agent-协同)配置工作区和已安装的 Codex、Claude Code 或 Antigravity CLI，重启服务。

> **隐私与权限**　消息保存在自托管的 Hub 上。从会话派任务时，近期消息会发给模型服务商。支持直连的外部会话默认允许追加指令，沿用原进程权限。[如何改为只读](docs/guide.md#外部会话)

## 更多用法

| 想做什么 | 从这里开始 |
| --- | --- |
| 在手机上接收审批和任务提醒 | [网页推送](docs/guide.md#网页推送) · [Android App](docs/android.md) |
| 让小刺查阅文档和仓库 | [记忆与知识库](docs/knowledge/memory-dev.md) |
| 把重复任务交给固定团队 | [团队与工作流](docs/design-agents.md#39-常驻-agent团队与工作流) · [消息规则](docs/design-agents.md#310-消息规则与确认回复) |
| 了解项目或参与开发 | [产品规划](docs/product-life.md) · [同类项目对比](docs/competitive-analysis.md) · [开发指南](docs/guide.md#开发) |
