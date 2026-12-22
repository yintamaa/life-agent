# TASK-141 小刺记忆成熟度与 Multica、Persona 对照

2026-12-22。用户问「你看看我们的记忆能力，已经做完善了吗？你对比 multica、persona 看看呢」。交付现状评估和对照依据，沿用 TASK-039、TASK-042、TASK-074 的记忆定义。研究范围不含上线或修改用户的记忆，不发送 IM 或邮件。

## 用户路径

- 小刺记忆评估 | 用户记下偏好、项目约定或资料，之后开启新话题或派活 | 看清哪些内容会被带上、会遗漏什么、怎么纠错和停止使用
- Multica 对照 | 用户想知道工作项目和不同 Agent 如何复用经验 | 能沿上游入口定位实现、适用范围与可借鉴点
- Persona 对照 | 用户想知道个人助理怎样从日常记录持续学习 | 能区分归档、提炼、实际召回与可借鉴点

## 调研与验证

交付[小刺记忆复测和对照](../../docs/knowledge/memory-comparison.md)，并在[操作说明](../../docs/knowledge/memory-dev.md)补充项目与纠错提醒。结论适用于 2026-12-22 的快照。已确认内容可以跨话题使用，项目建议原样确认会变成全局条目，普通任务不会自动取用小刺记忆，相关资料可能被无关偏好挤掉。优先明确适用范围、冲突替代和派活交接。

- 本机运行中的 Hub 与磁盘文件标识一致，构建信息为 `0f88ee1`、无未提交源码。研究基线 `cc3521c` 与它仅差任务记录。通过正式 Hub 的记忆页、`GET /api/knowledge` 和实际打开的 SQLite 库只读核对各状态数量、最近复盘与主会话覆盖。未将用户正文或个人工作量写进仓库。没有开启模型复盘、改配置、发消息、重启或更新正式服务。
- Web 使用 Chrome 159.0.8154.113，在 1366×874 和 390×874 从侧栏和「更多」进入记忆，正式站点只允许读取。两种宽度均核对已确认、复盘设置、待审核、知识库。另用同一二进制、临时空数据目录和回环端口，桌面提交含空格的项目被拒，保留正文改正后保存、搜索、归档。重启隔离 Hub 后在窄屏编辑并恢复，删除后回到空列表。另用虚构主会话与普通会话各一条，实际点击立即复盘、审核并保存、编辑限定项目、再次复盘，只产生一条建议，未重复。临时服务已退出。
- Android 0.4.1 查 [WebView](../../android/app/src/main/java/io/github/yintamaa/lifeagent/MainActivity.kt#L31-L36) 和 [请求转发](../../android/app/src/main/java/io/github/yintamaa/lifeagent/PairedWeb.kt#L163-L170)。iOS 0.2.1 查 [WKWebView](../../ios/LifeAgent/WorkbenchSession.swift#L62-L75) 和 [请求转发](../../ios/Sources/LifeCore/Transport.swift#L137-L145)。两端复用[手机导航](../../web/src/App.tsx#L424-L439)与同一记忆页。本次只评估功能，未做原生实机配对、写入或断线恢复，窄屏 Web 不代替设备验收。
- Go 1.27.2，五个包的 21 项相关回归均通过，含 `go test ./internal/work -run TestAgentEntryParity`。以 [assistantRig](../../internal/work/assistant_test.go#L18-L49) 和 [知识库样例](../../internal/store/library_test.go#L12-L51) 为基础，在临时 Go 测试中向 `SaveKnowledge`、`ReviewMemory`、`PublishLink` 传入报告中的样本，比较 `Recall` 和 `promptsOf` 结果。使用 `go test -race -count=3` 重复六组样本，每轮 29 条观察按内容核对一致。脚本运行时只记录请求并给固定答复，未测真实模型采纳、五种工具逐项回复或整夜调度。下方命令仅复跑仓库既有回归。

```sh
go test -count=1 ./pkg/memory ./internal/knowledge ./internal/store ./internal/work ./internal/api \
  -run '^Test(ScopeAndPassages|Review|StudioKnowledgeHTTP|StudioDigestOnlyProposes|StudioRecallAndHandoff|Library.*|MainModelQueueAndHandoff|AssistantHandoff|AssistantDispatchReviewRework|AssistantFreshTopic|ChatBoundaries|ChatCannotActAndNativeContinuation|AgentEntryParity)$'
```

- 以两家官方仓库当时的 main 提交为准，按固定版本比对文档、服务端、Web 和测试。Persona 相邻仓库是分叉，核对提交和官方树后取同版文件。受本机空间及依赖限制，未跑两个上游完整包。用临时 Go 模块单独编译原函数及对应上游测试，保留函数体和断言。Multica [Codex 记忆配置](https://github.com/multica-ai/multica/blob/c7b7869736bc484776f7004def918bed6cb29f56/server/internal/daemon/execenv/codex_memory_test.go)共 12 项通过，含文件末尾的 TOML 回归，未覆盖与沙箱及多 Agent 配置联合写入。Persona [常驻派活开关与唯一项目解析](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/memoryapp/handoff_test.go#L11-L46)两项通过。其余竞品结论来自文档和源码，未登录或运行竞品产品。
- `python3 scripts/check-task-history.py` 会检查所有分支。提交前全库检查发现并行分支的 TASK-144、TASK-145 未在当前任务清单登记，两笔提交均不属于本分支。保留其他分支原状，另取当前分支单独验证。

## 主动复验

- 小刺记忆评估 | 同工作区对照普通任务、小刺前后两轮和新话题，再用带项目的建议挑战跨项目边界 | 项目标记恢复后重新带入，原样确认会扩大范围，补填限定项目后另一项目不再命中 | 另测归档副本仍能检索链接原文，移除该测试来源后不再命中 | 通过
- Multica 对照 | 从项目选择追到实际执行，核对文件写入能否证明模型使用 | 对照回执的版本证据、未送达和直接传入，再复测默认关闭与显式保留 | 继续核对 Hermes 的条件和限制，避免推断全部工具共享记忆 | 通过
- Persona 对照 | 对照普通派活和扩大规则范围所需的开关，测试多目录歧义 | 两个开关缺一不启用扩大规则，目录指向不同项目时不给出唯一项目 | 核实自动整理历史、撤销期限和项目经验时效，标记可选扩展 | 通过

## 正式验收

- 小刺记忆评估 | Hub 0f88ee1、Chrome 159、Go 1.27.2 | 工作台记忆、主会话和普通任务入口 | 正式页只读核对，隔离管理操作、检索与派活情境形成八项可复现对照 | 核对错误项目重试、重启恢复、规则归档和来源移除的实际差别 | 通过
- Multica 对照 | multica-ai/multica c7b7869 | 官方项目、聊天、技能说明及运行详情源码 | 确认项目背景、技能复用、运行回执和原生记忆边界 | 核对回执未送达分支，独立复测旧配置改写与重复执行 | 通过
- Persona 对照 | nwverse/persona 5700f84 | 官方记忆设置、派活和任务复盘源码 | 对照个人记忆、项目经验、按场景交接和来源记录 | 独立验证项目歧义与开关组合，核对人工改动后阻止撤销的文档条件 | 通过
