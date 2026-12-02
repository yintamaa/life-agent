# TASK-001 团队模式与 node 单机并发上限

- 状态：in_progress
- 优先级：P1
- 最近更新：2026-12-03

## 目标与范围

- 团队模式：主 Agent 拆解任务，派给多个 node 并行，再汇总结果。
- node 单机并发上限：`max_concurrent`，超出的轮次在 node 本地排队。

设计见 [design-agents.md](../../docs/design-agents.md) 3.2 节“单机并发上限”和 3.5 节“团队模式”，此处不重复。

## 已确认事实

- 2026-12-03 登记时，相关改动仍在工作区未提交：`internal/work/team.go`、`internal/work/team_test.go`、`web/src/components/TeamPanel.tsx` 为新文件，另有 `internal/node`、`internal/store`、`internal/work`、`internal/api/tasks.go`、`web/src` 等文件修改，以及 `docs/design-agents.md`、`docs/competitive-analysis.md` 中对应段落。

## 待确认与风险

- 并发上限部分的测试与真机验证结果未在本次登记时核实。
- 提交时按功能拆分提交，不要和其它任务的文档改动混在一起。
- 2026-12-03 发现：`origin/main`（`411af51`）上 `go test ./internal/work` 的 `TestPresetsAndNotices` 失败（`work_test.go:219` 下标越界），在不含本任务改动的干净检出上也能复现，原因待查。

## 验证记录

- 2026-11-23 团队模式真机验证：hub 内置 node 加一个独立 node 进程，两个临时仓库，主 Agent 拆出两个子任务并行完成并自动汇总（记录在 design-agents.md 3.5 节）。

## 推进日志

- 2026-12-03 初始化任务结构时补登记，内容来自工作区 diff，不含新的实现。
