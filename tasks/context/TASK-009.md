# TASK-009 Antigravity CLI 会话

衔接 TASK-008，为 agy 提供历史与恢复，遵守官方支持的调用方式。仅本地检查与模拟执行，不读取登录凭据。

## 2026-12-13 实现与验证

- [Google FAQ](https://antigravity.google/docs/faq/) 明确允许通过官方接口包装未修改的 CLI，包括 ACP 和 headless。Persona 早期计划中关于个人套餐的描述与本次查到的 FAQ 不一致。接入约束和配置见[设计](../../docs/design-agents.md#38-antigravity-cli)。
- 本机 agy 1.5.30 只读验证会话发现、目录和对话解析。沿用 agy 本地持久化索引，随外部会话开关显示。执行另需开启 agy，网页明确继续已退出的原会话，校验工作区和占用，按 ID 互斥。未接入只读主会话或无交互分支。
- make build、make test、agent/node/work race、临时 DOM 交互测试通过。隔离二进制测试通过 HTTP 选择已停会话，模拟 agy 返回结果，运行中拒绝并发请求，强杀 hub 后重启，第二轮仍用原 ID。未执行真实模型调用，未部署。
