# TASK-033 原生 Harness 方案评估

2026-12-14 用户要求分项解释 Persona 的会话能力，按保留原生 Agent 执行能力、实现简单和可靠性选型。本轮为设计讨论，不改变运行行为。

## 2026-12-14 核对结果

- 结论和源码入口见[原生 Harness 评估](../../docs/knowledge/native-harness.md)。基准为预览分支 a9b28f5 和本机 Persona 远端跟踪提交 adb7866e8a。区分已实现、上游行为及本项目建议。
- 本机只读核对 Codex CLI 0.177.4 和 Claude Code 2.1.330。发现测试列出 20 个会话，其中 16 个 Codex 均在共享服务加载列表中，另有 4 个 Claude 消息接口。加载列表共 19 条，包含扫描范围外的线程。只证明检查时的可见性，不代表每个线程均实测可写。
- 对照本机默认与实验协议 schema。两者均有 `turn/start` 和 `turn/steer`，后者要求 `expectedTurnId`。仅实验 schema 有 `thread/queue/add`，要求 `clientUserMessageId`。CLI 支持 `codex queue`，帮助明确注明入队成功后恢复仍可能失败。未向工作会话发消息，未安装插件，未进行模型质量对比，未修改运行行为。
