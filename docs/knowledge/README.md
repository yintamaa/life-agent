# 知识库索引

最近整理：2026-12-21

2026-12-17 起，本机在 `~/Project/life-agent` 的 `main` 开发、构建和运行。旧预览路径是指向主目录的兼容链接。飞书登录绑定数据目录路径，保留本机 `data_dir` 的旧路径和链接，直到重新登录或完成迁移。见 [TASK-068](../../tasks/context/TASK-068.md) 和[扩展说明](../extensions.md)。

本目录沉淀跨任务复用的稳定事实。一次性排障细节、未验证猜想写入 `tasks/context/`。

## 文档清单

| 文档 | 作用 | 何时阅读 |
| --- | --- | --- |
| [ux-iteration.md](ux-iteration.md) | 设计变更历史、决策和可复用工作台 skill | 评审界面、整理设计经验或追溯交互变化 |
| [inbox-triage.md](inbox-triage.md) | 消息三档分拣、飞书 AI 开关与数据范围 | 排查需要看、知悉、噪音或分拣失败时 |
| [meego-delivery.md](meego-delivery.md) | Meego 交付、方案与合入确认、测试证据和故障恢复 | 接入业务仓库、处理发布失败时 |
| [memory-dev.md](memory-dev.md) | 贡献知识、飞书目录与 Codebase 前缀同步、归纳、复盘、研发订阅和签名推送 | 接入仓库或检查小刺记忆、自动化行为时 |
| [工作台设置](../guide.md#工作台设置) | 本机偏好、工作台规则和管理授权 | 找设置入口、核对生效时间和草稿范围时 |
| [设备配对](../pairing.md) | Android 和 iOS 扫码、电脑切换 Hub、网络与授权 | 找二维码、切回本机或排查配对、直连与中继时 |
| [../ios.md](../ios.md) | iOS 原生配对、信任、工作台和平台边界 | 构建 iPhone 端、检查消息和系统权限时 |
| [tech-stack.md](tech-stack.md) | 能力 package 边界与移植示例、后端语言、客户端形态与轻量约束 | 拆分能力、换语言、加外部服务或依赖、新增客户端前 |
| [../design-ui.md](../design-ui.md) | 网页端结构、[交互验收](../design-ui.md#交互验收)、视觉变量、小刺的心情规则与像素图、截图验证的坑 | 改 `web/` 的界面、操作流程或空状态时 |
| [../android.md](../android.md) | Android App：采集规则、各品牌设置、已知限制、接口与签名 | 改 `android/`、`internal/connector/device`、设备推送，或排查手机收不到数据 / 提醒时 |
| [../product-life.md](../product-life.md) | 产品定位、模块、数据源目录与优先级 | 规划功能、接入新数据源前 |
| [agent-coverage.md](agent-coverage.md) | Agent 全功能接入表、证据和已知缺口 | 新增或更换运行时、开发 Agent 功能、产品复核与验收时 |
| [native-harness.md](native-harness.md) | 原会话输入、Persona 实现与取舍建议 | 评估原生执行、消息来源、追加、排队或兼容路径时 |
| [../design-agents.md](../design-agents.md) | 多 Agent 协同：hub / node 架构、协议、团队模式、小刺主会话（3.6）、原会话直连、分支与历史恢复（3.7）、agy 原生 ACP（3.8）、常驻 Agent、团队与原生工作流（3.9）、消息规则和确认回复（3.10）、远程重连恢复（3.11） | 改 node、任务、审批相关代码，或排查外部会话不显示前 |
| [../extensions.md](../extensions.md) | 插件管理、飞书消息与任务工具的边界、会话发送授权与防重、进程协议、账号授权和原版插件验证 | 接入插件、变更宿主或核对支持范围时 |
| [工作流插件](../workflow-plugins.md) | 可视化编排副本、模拟流程、只读 Meego 接入、流程绑定与恢复边界 | 复用业务流程或更换平台时 |
| [../connectors.md](../connectors.md) | 各消息连接器的配置、机器人可见范围和多渠道筛选 | 接入或排查连接器时 |
| [../feishu-personal.md](../feishu-personal.md) | 飞书个人会话指令、插件与账号网关的分工 | 评估本人回复、引用和防重时（个人服务仅模拟验证） |
| [../competitive-analysis.md](../competitive-analysis.md) | 竞品调研、借鉴清单与跟踪机制 | 做产品取舍、引用竞品做法时 |

## 维护规则

- 只记录长期有效、已验证的事实；记录了但未实测的设计须注明“未实测”。
- 任务完成时，长期事实同轮写入本目录。
- 每周一次及每个版本发布后，按 project-context-curation 全量整理，并更新“最近整理”日期。
- 发现与代码、配置不一致时，同一轮修正。
