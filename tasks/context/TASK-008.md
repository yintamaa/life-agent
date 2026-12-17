# TASK-008 外部会话重启恢复

强制重启后仍能找到 Claude Code 和 Codex 会话，回看已写入的记录并手动继续。核对 Persona 的恢复范围，验证重启、半行与活跃会话去重。

## 2026-12-13 实现与验证

- 本地 Persona `3c0d991407` 的 `server/internal/node/session_state.go` 将自管启动信息保存到 hub；`sessions_offline.go` 从本机找回已停 Claude 会话，普通工作区通常取最近 7 天；`outside_resume_test.go` 覆盖有终端引擎时续聊。`codex_appdb.go` 和 `codex_apphistory.go` 还支持桌面端数据库。
- life-agent 直接使用两种 CLI 的 JSONL。节点在自己的数据目录原子写入轻量索引，未新增依赖。历史列表依赖节点在线，默认每类扫描最近 200 个可识别会话，可用 `outside.live_only` 关闭历史。界面支持搜索、回看、命令续聊或基于历史创建分支。详见[设计](../../docs/design-agents.md#37-你自己开的会话外部会话)。
- 全量 make test、make build、node/work race、临时 DOM 模拟交互通过。新二进制以隔离配置和模拟 Codex 记录启动，HTTP 查到在做，强杀测试进程、释放锁并追加半行，重启后查到已停且仍可读完整事件。另以临时索引只读扫描本机两次，列表一致，两个 CLI 各抽查五个历史记录可读。
- 未在真实会话上发起续聊或执行物理断电，未部署。无法恢复尚未写盘的内容或只存在桌面端数据库的记录。
