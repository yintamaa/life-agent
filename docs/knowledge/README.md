# 知识库索引

最近整理：2026-12-12

本目录沉淀跨任务复用的稳定事实。一次性排障细节、未验证猜想写入 `tasks/context/`。

## 文档清单

| 文档 | 作用 | 何时阅读 |
| --- | --- | --- |
| [tech-stack.md](tech-stack.md) | 后端语言、性能判断、客户端形态与轻量约束 | 考虑换语言、加外部服务或依赖、新增客户端前 |
| [../design-ui.md](../design-ui.md) | 网页端结构、视觉变量、小刺的心情规则与像素图、截图验证的坑 | 改 `web/` 的界面、加新页面或空状态时 |
| [../android.md](../android.md) | Android App：采集规则、各品牌设置、已知限制、接口与签名 | 改 `android/`、`internal/connector/device`、设备推送，或排查手机收不到数据 / 提醒时 |
| [../product-life.md](../product-life.md) | 产品定位、模块、数据源目录与优先级 | 规划功能、接入新数据源前 |
| [在手机上管理电脑里的 Agent](../local-agent-control.md) | 用一次命令审批解释 Hook，再走一遍原会话派活与验收 | 区分查看、接管和授权，或排查手机没有审批按钮时 |
| [../design-agents.md](../design-agents.md) | 多 Agent 协同：hub / node 架构、协议、团队模式、小刺主会话（3.6）、外部会话发现、接管与派活授权（3.7） | 改 node、任务、审批相关代码，或核对外部会话的可见性与控制范围时 |
| [../connectors.md](../connectors.md) | 各消息连接器的接入方式与配置 | 接入或排查连接器时 |
| [../competitive-analysis.md](../competitive-analysis.md) | 竞品调研、借鉴清单与跟踪机制 | 做产品取舍、引用竞品做法时 |

## 维护规则

- 只记录长期有效、已验证的事实；记录了但未实测的设计须注明“未实测”。
- 任务完成时，长期事实同轮写入本目录。
- 每周一次及每个版本发布后，按 project-context-curation 全量整理，并更新“最近整理”日期。
- 发现与代码、配置不一致时，同一轮修正。
