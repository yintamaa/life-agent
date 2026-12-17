# TASK-074 记忆检索、审批、工作流与渠道拆包

2026-12-17 继续按可移植 package 交付四项能力，宿主保留存储、鉴权、执行与外部副作用。验证独立运行及现有宿主行为。

`pkg/memory` 接管记忆候选与召回规则，`pkg/approval` 接管工具决策，`pkg/workflow` 处理预留、确认、条件、并行汇合与重试，`pkg/channel` 统一消息模型、连接器接口与生命周期。宿主保留 SQLite 查询排序、事务、节点执行和平台适配。调用示例见[技术约束](../../docs/knowledge/tech-stack.md)。

`make test-packages` 将全部 9 包分别复制到独立模块，离线 race 通过。宿主节点、存储、工作流、API、扩展与各渠道通过竞态回归。隔离副本排除本机忽略的 `bin/smoke044_test.go`，`make test` 和主程序构建通过。未重启预览或向外部发送消息。
