# 小刺的记忆能跟着工作走吗？

2026-12-22 · [TASK-141](../../tasks/context/TASK-141.md) · 小刺 Moki `0f88ee1` / Multica `c7b7869` / Persona `5700f84`

> 本文是 `0f88ee1` 的改动前基线。新版已接入自动记忆、项目交接和撤销，适用范围见[当前说明](memory-dev.md)，实测进度见 [TASK-149](../../tasks/context/TASK-149.md)。

**当时还不完善。** 小刺能保管你确认过的偏好、经验和资料，在新的小刺话题里重新取用。最容易落空的是「我在项目里说过一次，下次换个会话、换个 Agent 也能照做」。普通会话没有自动接入小刺记忆，项目范围可能在复盘时丢失，已确认的旧偏好也可能和新偏好一起出现。

## 优化后复查

以下复查使用 [TASK-149](../../tasks/context/TASK-149.md) 的隔离工作台和虚构数据，面向新版。当前安装与生效情况以任务记录为准。下文的原始比较表保留改动前结论。

| 原来的问题 | 新版同类操作 | 仍有边界 |
| --- | --- | --- |
| 换会话或换人要再交代一遍 | 同一工作区的自动约定能交给普通会话、执行者和复核者。另一工作区、同名不同根和不匹配的标签均未带入 | 旧手工知识和外部资料不因此共享，已发给模型的内容不能撤回 |
| 明确说了还要等复盘、点采纳 | 「每次汇报请先放风险」直接生效。提问和拒绝记录的样例没有形成待审项。7 天内 3 个独立小刺话题重复同一答复格式，第三次记住，第 4 个话题可用 | 仅学习有限的明确习惯，复盘建议仍可选。权限和外发审批独立 |
| 旧要求和新要求同时出现 | 自动记忆可改口和撤销。两个相反的手工周报表格要求同轮命中时取较新者，原文仍在，归档后可回退 | 不推断有条件的要求、不同读者或任意自由文本之间的冲突 |
| 干扰偏好挤掉项目证据 | 32 条干扰偏好下，「回滚开关」仍列在首条，保留手填出处。每轮可看实际附带条目 | 仍有条数和字节限制，附带不代表模型一定采纳 |
| 改写问法和移除来源 | 「住宿报销上限」能带回每晚 480 元和来源。归档手工副本后，原文仍按挂接状态提供，移除来源后不再召回 | 换成「出差住酒店最多能花多少钱」仍未命中。当前依赖词面检索 |

复现入口见[识别与排除](../../pkg/memory/learn_test.go)、[问句后的格式要求](../../pkg/memory/style_test.go)、[冲突、检索与撤销](../../internal/store/learning_test.go)、[知识源生命周期](../../internal/store/library_test.go)和[工作台交接](../../internal/work/memory_test.go)。

## 旧版怎样用最可靠

1. **长期偏好**在工作台「记忆 → 贡献知识」里确认。手机网页从「更多 → 记忆」进入。普通会话的有用结果可以点「存为知识」。只在一个项目用的内容，务必填写「限定项目」，包括审核复盘建议时。
2. **再次使用**时在「小刺」或「今天」的小刺输入框中写 `#Demo 回滚约定是什么`，项目标记单独成词。切换话题或需要重新检索时再带一次。直接派给 Agent 的任务，把必要约定写进任务说明。固定岗位的长期要求可写进[常驻 Agent 的长期说明](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/web/src/components/TemplateEditor.tsx#L127-L130)。
3. **改口**时编辑原条目，或先归档旧条目。要验证新规则，请开新话题。旧线程可能保留历史输入。资料仍挂在知识库时，单独归档手工副本也不移除原资料。

## 用同一件事比较

假设团队刚改了发布流程。今天告诉助理，下周换个窗口请它准备发布，再交给另一个 Agent 执行。要分开看谁记录了新规则、谁会拿到、错误如何撤回。

| 环节 | 小刺 Moki | Multica | Persona |
| --- | --- | --- | --- |
| 让下次工作知道新规则 | 可手动记录、从消息或结果保存、挂接[文档或 Git 仓库](memory-dev.md#挂链接与全库整理)。规则复盘和可选的模型复盘只生成待审核建议 | 项目负责人维护说明和资源，团队把重复方法整理成[可挂给多个 Agent 的技能](https://multica.ai/docs/skills) | 助理有可编辑的[共享记忆目录](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/docs/assistant/assistant.md#L3572-L3596)。自动整理、从任务提炼经验分别开启 |
| 换话题、换项目 | 新话题会重新检索。已确认的全局条目即使无关也可能被带上，项目条目要有本轮标记 | [聊天选择项目](https://multica.ai/docs/chat)，项目内的工单可带入[项目说明和资源](https://github.com/multica-ai/multica/blob/c7b7869736bc484776f7004def918bed6cb29f56/server/internal/daemon/execenv/runtime_config_sections.go#L823-L849) | [按使用场景筛选](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/memoryapp/selection.go#L115-L148)。可选规则还可按空间、项目、任务、接收角色和时间限制扩展条目 |
| 交给另一个 Agent | [普通任务、团队成员和便签](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/work/work.go#L599-L659)使用任务说明、角色设定或明确附上的背景。没有自动读取主会话记忆库 | 常规任务拼入[Agent 说明、工作空间规则和项目背景](https://github.com/multica-ai/multica/blob/c7b7869736bc484776f7004def918bed6cb29f56/server/internal/daemon/execenv/runtime_config_sections.go#L1510-L1550)，具体运行时另有原生记忆策略 | [派活时筛选记忆](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/memory_handoff.go#L14-L82)。访客任务不带。扩大常驻规则范围需要[同时开启两项开关](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/memoryapp/handoff.go#L71-L100)，目录只在唯一匹配时补项目 |
| 查明这次带了什么 | 卡片有来源，已确认项进入提示时仅带分类、项目、标题、正文。未见逐轮清单 | 运行详情有[上下文回执](https://github.com/multica-ai/multica/blob/c7b7869736bc484776f7004def918bed6cb29f56/packages/views/common/task-transcript/context-receipt.tsx#L92-L144)，区分[直接传入、对应版本是否验证过文件加载、未送达](https://github.com/multica-ai/multica/blob/c7b7869736bc484776f7004def918bed6cb29f56/server/internal/daemon/context_receipt.go#L18-L59) | [扩展投递记录](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/memoryapp/delivery.go#L14-L53)按扩展记条目编号和元数据，不含正文。回放工具区分[有用、未用和错误](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/memorylab/doc.go#L1-L13) |
| 规则改了怎么办 | 支持编辑、并发更新拦截、归档、恢复、删除。分别确认两条相反偏好不会自动替代 | 项目说明和技能可集中维护。回执可核对内容指纹，无法证明模型采用了规则 | [自动整理历史](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/docs/assistant/assistant.md#L3630-L3667)显示来源和前后差异。保留最近 30 次，最长 45 天内可撤销，后续人工修改优先 |

**两个容易误读的地方**

- Multica 的优势在于把工作背景明确交给执行者。其守护进程管理的 [Codex 默认关闭原生记忆](https://github.com/multica-ai/multica/blob/c7b7869736bc484776f7004def918bed6cb29f56/server/internal/daemon/execenv/codex_memory.go#L11-L24)，可用[环境变量](https://multica.ai/docs/environment-variables)选择保留。[Hermes 使用独立任务目录时](https://github.com/multica-ai/multica/blob/c7b7869736bc484776f7004def918bed6cb29f56/server/internal/daemon/execenv/hermes_memory.go#L17-L52)可按 Agent 和配置档持久化，未使用该目录的情形另算。不能据此说所有工具都共享一套个人记忆。
- Persona 的[自动整理](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/docs/assistant/assistant.md#L3630-L3646)和[已验收任务复盘](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/task_lessons.go#L16-L49)默认关闭。后者聚焦返工、澄清等有学习价值的任务，新 Agent 只接收[近期项目经验](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/assistant/task_lessons.go#L291-L311)，[90 天未重复出现便不再传入，至多 5 条](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/server/internal/kb/project_lessons.go#L234-L240)。[enkeep-memory](https://github.com/nwverse/persona/blob/5700f84d1c7e9c09398fac3994a11e9554113e57/extensions/enkeep-memory/README.md#L1-L19) 的原文证据核对、人物卡和对错反馈属于扩展。不能把这些能力都算作开箱即用。

## 小刺复测记录

在空库里放入虚构数据，检查 SQLite 检索结果和测试运行时实际收到的文本。下表的「带入」表示内容出现在本轮输入中。这些样例可验证检索与传递，无法衡量模型最终采用率或真实命中率。

| 操作与对照 | 实际观察 | 原因与处理 |
| --- | --- | --- |
| 保存全局偏好和 `repo` 的回滚约定，同一个工作区分别用普通任务和小刺问 `#repo 回滚约定是什么` | 普通任务两条都没带。小刺带了两条。下轮不写标记，仅重新带入全局偏好。新话题重新写标记，两条都回来 | [小刺首轮](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/work/assistant.go#L421-L441)和[后续轮次](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/work/assistant.go#L164-L184)调用检索。选中工作区没有代替项目标记。换代时空输入也可带入全局记忆 |
| 在小刺说 `#repo 以后周报写两段` 并立即复盘。以 `#other 今天天气` 检查 | 待审时不带。原样确认后另一项目也带入。编辑「限定项目」为 `repo` 后不再带入 | [规则复盘写入空项目](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/store/knowledge.go#L234-L245)，[深度复盘也清空项目](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/store/digest.go#L94-L111)。正文里的标签没有写入范围字段。只有手动确认后才会生效，这里的「全局」指跨项目检索 |
| 同次复盘再试「不要记住这次临时例外」「默认分支叫什么？」「每次汇报请先放风险」 | 前两条进入待审，第三条没有。普通会话里的「记住」也没有入队 | [四个词触发](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/pkg/memory/memory.go#L41-L54)，[取材范围](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/store/knowledge.go#L178-L199)限主会话用户输入、已验收便签及重复任务。先看原文再确认 |
| 项目知识标题「发布前置步骤」，正文「回滚开关是青竹」。问 `#repo 回滚开关是什么`，逐条增加短的、不相关的全局偏好 | 23 条时有答案片段，24 条时只带回 24 条偏好。改问 `#repo 发布前置步骤` 又命中 | [排序](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/store/knowledge.go#L130-L142)让完整标题优先，其次是已确认偏好和目标，再看全文命中。另有[约 9600 字节](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/pkg/memory/memory.go#L108-L137)和 [Codex 轻量问答 1000 字](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/work/assistant_chat.go#L41-L53)的限制 |
| 外部资料「差旅规定」写有「住宿报销上限为每晚 480 元」。同一项目问「住宿报销上限是多少」和「出差住酒店最多能花多少钱」 | 第一问有正文和来源，换种问法未取到。另测手填的已确认记录，来源「会议草案第七页」没进入提示 | [按字符片段检索](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/pkg/memory/memory.go#L76-L106)，[外部资料另加出处](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/pkg/memory/memory.go#L123-L137)。可先用原文关键词缩小范围 |
| 把同一篇差旅资料手动保存后归档，保持原资料挂接，再移除测试来源 | 归档后仍能取到带出处的外部原文，移除来源后才取不到 | [手工条目与链接快照独立](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/store/library.go#L50-L63)。停止引用前要核对所有来源。暂停同步仍保留上次快照 |
| 分别确认「周报使用表格」和「周报禁用表格」，再归档旧项 | 归档前两条一起出现，归档后只剩新项 | [更新时间校验](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/store/knowledge.go#L39-L75)保护对同一条的并发编辑。两条独立记录仍需手工消歧 |
| 在 `#repo` 请小刺派发分页工作，主会话拿到私人偏好和项目分页惯例，派活指令不复述二者 | 便签执行者两条都没收到。私人偏好保留在主会话，项目约束也没有自动传递 | 项目约定应明确交接。主会话可自行复述，原生工具、项目文件和[常驻说明](https://github.com/yintamaa/moki-xiaoci/blob/0f88ee1360db0c087a9d2829be0a2a0db2489a0f/internal/work/resident.go#L13-L20)仍是独立的上下文来源 |

## 基于旧版的改进建议

1. **先防止记错范围和旧规继续生效。** 待审卡补充适用范围和冲突提示，明确项目才预填，有歧义就让用户选。排除明确要求不记录的内容。提供「替代旧条目」和撤销。用上表两个项目与两条相反偏好复测，另一项目不能收到，旧规不再随新请求发送。
2. **让项目约定跟着明确选择走。** 参考 Multica 的项目绑定和 Persona 的派活筛选。小刺、今天、普通会话、执行者和只读复核分别显示本轮用到的项目与获准传入的条目。用户可排除单条。验收时检查项目要求到达执行者、私人偏好留在主会话，换项目和同名目录不会误带。
3. **先让直接相关的资料排在前面。** 分别限制偏好与当前任务证据的篇幅，避免偏好占满 24 个名额。用直接提问、改述、无关问题、旧规则和跨项目样本分别记录该带却没带、带错、冲突和文本开销。用这组结果评估是否值得增加语义检索。

验证环境、上游独立用例和限制见[任务记录](../../tasks/context/TASK-141.md)。当前功能操作和知识源同步细节见[记忆与研发事件](memory-dev.md)。
