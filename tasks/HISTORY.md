# 历史提交与任务索引

2026-12-18 盘点时本地所有引用可达的 157 笔提交。主线 131 笔，其他引用 26 笔。范围不含未抓取、已不可达或未提交的内容。快照可与主线包含相同改动。任务状态见 [TASKLIST](TASKLIST.md)，不能根据本表判断上线情况。

同提交表示该提交中改过列出的任务上下文。补录按差异和已有功能归属整理。合并单列，空检查点归档到 TASK-082。用 `git show <短哈希>` 查原始差异。后续提交在提交说明中标注任务编号，运行 `python3 scripts/check-task-history.py` 复核，使用 `--list` 查看含增量的完整映射。

| 提交 | 日期 | 范围 | 证据 | 任务 | 改动 |
| --- | --- | --- | --- | --- | --- |
| `78277234d258` | 2026-11-18 | 主线 | 补录 | [TASK-082](context/TASK-082.md) | Initial commit |
| `49cd43c1db4b` | 2026-11-19 | 主线 | 补录 | [TASK-083](context/TASK-083.md) | feat: IM aggregation hub with Feishu, WeChat, QQ and multi-mailbox connectors |
| `0585b85a99e4` | 2026-11-19 | 主线 | 补录 | [TASK-083](context/TASK-083.md) | feat(sync): multi-device sync v1 — tailscale auth, change seq, versioned done, idempotent send |
| `c625d25e518e` | 2026-11-19 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs: reposition as a personal work platform (IM inbox + multi-agent orchestration) |
| `f7eff4cfa2d7` | 2026-11-19 | 主线 | 补录 | [TASK-085](context/TASK-085.md) | feat(agents): message-driven tasks on Claude Code / Codex with per-step approvals |
| `24b972347421` | 2026-11-19 | 主线 | 补录 | [TASK-085](context/TASK-085.md) | feat(node): remote nodes over an outbound WebSocket with a durable outbox |
| `879d31585acb` | 2026-11-19 | 主线 | 补录 | [TASK-085](context/TASK-085.md) | fix(agents): expire approvals when a turn ends; allow chains of allowlisted commands |
| `c2f72e8e397e` | 2026-11-19 | 主线 | 补录 | [TASK-085](context/TASK-085.md) | feat(web): 待办 tasks page, approvals and 交给 Agent; docs for agent orchestration |
| `19473bf95540` | 2026-11-21 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs: add HappyClaw to the competitive analysis |
| `a02b485b1318` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs: record the centralized-dashboard design principle |
| `f69c7c5ab711` | 2026-11-23 | 主线 | 补录 | [TASK-085](context/TASK-085.md) | fix(deploy): support Claude Code's native install location |
| `814bfa03fe09` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs: product research — centers & tunnels, company-data placement; life-agent vision |
| `9c7c6ad91643` | 2026-11-23 | 主线 | 补录 | [TASK-083](context/TASK-083.md) | feat(discord): Discord connector via a bot account |
| `ee7498061e4e` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | chore(research): competitor tracking list and script |
| `211120d9fd5a` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | chore(research): stop tracking OpenClaw; Persona is the primary competitor |
| `df862fded76d` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | fix(research): honour track=false (jq // treats false as missing) |
| `fce88f2fa0a4` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): re-review Persona at upstream nwverse/persona 9b5038a67 |
| `09b6587d8db9` | 2026-11-23 | 主线 | 补录 | [TASK-086](context/TASK-086.md) | feat(agents): agent presets and Web Push for cross-device agent management |
| `887ec1d41dc2` | 2026-11-23 | 主线 | 补录 | [TASK-086](context/TASK-086.md) | feat(web): cross-device agent management — presets, new task, PWA push |
| `145f7124bcc7` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): critique Persona from its official intro doc |
| `353824f399ad` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): evaluate herdr from a local install |
| `cd301996a58b` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): note hands-on impression of botmux vs herdr |
| `2d9eec39fd4d` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): add herdr connection model to central-node comparison |
| `29fc32907a97` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): note herdr cannot adopt already-running agents |
| `91dfb7dc4ef3` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): what code changes could make herdr see external agents |
| `f237ea802114` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): record herdr contribution policy and decision not to propose |
| `73787de2ddf2` | 2026-11-23 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): why Persona splits hub and manager |
| `d526a54e5a8e` | 2026-11-24 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): add T3 Code to competitive analysis |
| `384442ce021c` | 2026-11-24 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): quantify T3 Code's investment |
| `3b3f2175ec22` | 2026-11-24 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): T3 Code orchestration layer and why not to port it |
| `9ed3b399866a` | 2026-12-02 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): explain Persona's login and device trust model |
| `120321318620` | 2026-12-02 | 主线 | 补录 | [TASK-084](context/TASK-084.md) | docs(research): how Persona exposes its hub to the public internet |
| `411af5142498` | 2026-12-03 | 主线 | 同提交 | [TASK-082](context/TASK-082.md) | docs: init task/knowledge structure; record Go and client decisions |
| `33b0b81e1fc9` | 2026-12-03 | 主线 | 补录 | [TASK-002](context/TASK-002.md) | feat(device): accept SMS and notifications from phones; stream notices without FCM |
| `dd0f9d4ff046` | 2026-12-03 | 主线 | 补录 | [TASK-002](context/TASK-002.md) | feat(android): native collector app for SMS, notifications and approvals |
| `6694c05bcfe8` | 2026-12-03 | 主线 | 同提交 | [TASK-001](context/TASK-001.md)、[TASK-002](context/TASK-002.md) | docs: Android app guide, limits and verification; update tasks and knowledge |
| `7551262fbbeb` | 2026-12-03 | 主线 | 同提交 | [TASK-002](context/TASK-002.md) | fix(device, android): address review findings |
| `7378fd365d61` | 2026-12-03 | 主线 | 同提交 | [TASK-002](context/TASK-002.md) | fix(android): second review round |
| `ee767bf02a8f` | 2026-12-03 | 主线 | 同提交 | [TASK-002](context/TASK-002.md) | fix(android): third review round |
| `c38285cd2e42` | 2026-12-03 | 主线 | 同提交 | [TASK-002](context/TASK-002.md) | fix(android): one hub snapshot; fourth review round |
| `7319dd68dada` | 2026-12-03 | 主线 | 补录 | [TASK-001](context/TASK-001.md) | feat(team): team mode and per-node concurrency limit |
| `5041cdbfe033` | 2026-12-03 | 主线 | 合并 | [TASK-002](context/TASK-002.md) | Merge branch 'feat/android-app': Android collector app (#1) |
| `38928cf559e8` | 2026-12-03 | 主线 | 同提交 | [TASK-003](context/TASK-003.md) | feat(web): hedgehog mascot and a calmer console, after agent-dock |
| `4c0618da0e8c` | 2026-12-03 | 主线 | 补录 | [TASK-003](context/TASK-003.md) | fix(web): review round on the redesign |
| `6b6f7db021e3` | 2026-12-03 | 主线 | 同提交 | [TASK-003](context/TASK-003.md) | fix(web): second review round on the redesign |
| `8e14ec1f15d5` | 2026-12-04 | 主线 | 同提交 | [TASK-001](context/TASK-001.md)、[TASK-004](context/TASK-004.md) | feat(assistant): 小刺 as a long-lived main session that dispatches and reviews notes |
| `b889a14cdd51` | 2026-12-04 | 主线 | 同提交 | [TASK-004](context/TASK-004.md) | fix(assistant): review round — read-only gaps, turn race, review guards, recovery |
| `e50cfe0f430d` | 2026-12-04 | 主线 | 同提交 | [TASK-004](context/TASK-004.md) | fix(assistant): second review round — in-flight messages, at-most-once actions, stall recovery |
| `112fe33a6469` | 2026-12-04 | 主线 | 同提交 | [TASK-005](context/TASK-005.md) | feat(agents): see running agents everywhere, with a live session panel |
| `b8a36eb686e4` | 2026-12-05 | 主线 | 同提交 | [TASK-005](context/TASK-005.md) | fix(agents): review round on the live agent views |
| `d362fd314891` | 2026-12-11 | 主线 | 补录 | [TASK-083](context/TASK-083.md) | fix(feishu): skip chats in restricted mode instead of failing the round |
| `2605e04705b8` | 2026-12-11 | 主线 | 同提交 | [TASK-006](context/TASK-006.md) | feat(agents): list the Claude Code / Codex sessions you started yourself |
| `1337f5281137` | 2026-12-11 | 主线 | 同提交 | [TASK-006](context/TASK-006.md) | fix(agents): review round on outside sessions |
| `c59196cd05a2` | 2026-12-12 | 主线 | 同提交 | [TASK-007](context/TASK-007.md) | docs: clarify controls for managed tasks and local agent sessions |
| `df4dcdf0e6a8` | 2026-12-12 | 主线 | 同提交 | [TASK-006](context/TASK-006.md)、[TASK-008](context/TASK-008.md) | feat(agents): control live Claude and Codex sessions and delegate notes with explicit grants |
| `8b7cebf66038` | 2026-12-12 | 主线 | 同提交 | [TASK-008](context/TASK-008.md) | docs: explain local agent control and how Claude approval hooks work |
| `61a0a02629f9` | 2026-12-12 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `facbb23dbfd9` | 2026-12-12 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `363e597a846e` | 2026-12-12 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `8f8834eedddb` | 2026-12-12 | 其他引用 | 同提交 | [TASK-007](context/TASK-007.md) | 接管外部会话、IM 回复与图片 |
| `49a1d7110cc2` | 2026-12-12 | 主线 | 同提交 | [TASK-007](context/TASK-007.md) | 接管外部会话、IM 回复与图片 |
| `e3f0855e5319` | 2026-12-12 | 其他引用 | 同提交 | [TASK-007](context/TASK-007.md) | 接管外部会话、IM 回复与图片 |
| `6c3bcd4bacf4` | 2026-12-12 | 主线 | 同提交 | [TASK-007](context/TASK-007.md) | 接管外部会话、IM 回复与图片 |
| `4de3d973d1e3` | 2026-12-12 | 其他引用 | 同提交 | [TASK-007](context/TASK-007.md) | 接管外部会话、IM 回复与图片 |
| `f11face10c4c` | 2026-12-12 | 主线 | 同提交 | [TASK-007](context/TASK-007.md) | 接管外部会话、IM 回复与图片 |
| `32c0774e8c1d` | 2026-12-13 | 主线 | 同提交 | [TASK-008](context/TASK-008.md) | 外部会话重启恢复与历史回看 |
| `e02934bdc1bf` | 2026-12-13 | 主线 | 同提交 | [TASK-009](context/TASK-009.md) | Antigravity CLI 会话发现和续聊 |
| `8e82eacfa5f3` | 2026-12-13 | 主线 | 同提交 | [TASK-010](context/TASK-010.md)、[TASK-011](context/TASK-011.md)、[TASK-012](context/TASK-012.md) | IM 渠道扩展与多源消息页、常驻 Agent 和组建 AgentTeam、原生工作流 |
| `f4fc0492cc63` | 2026-12-13 | 主线 | 同提交 | [TASK-010](context/TASK-010.md)、[TASK-011](context/TASK-011.md)、[TASK-012](context/TASK-012.md)、[TASK-013](context/TASK-013.md) | IM 渠道扩展与多源消息页、常驻 Agent 和组建 AgentTeam、原生工作流、IM 消息触发工作流、团队步骤与确认回复 |
| `ff8ec8e0bc49` | 2026-12-13 | 主线 | 同提交 | [TASK-010](context/TASK-010.md)、[TASK-014](context/TASK-014.md)、[TASK-015](context/TASK-015.md)、[TASK-016](context/TASK-016.md)、[TASK-017](context/TASK-017.md)、[TASK-018](context/TASK-018.md) | IM 渠道扩展与多源消息页、工作流定时触发、工作流条件与并行汇合、远程节点断线与团队恢复、常驻 Agent 会话与用量管理、跨 IM 和 Agent 联合长时验证 |
| `333d9fbde074` | 2026-12-13 | 主线 | 同提交 | [TASK-014](context/TASK-014.md)、[TASK-016](context/TASK-016.md)、[TASK-017](context/TASK-017.md)、[TASK-018](context/TASK-018.md) | 工作流定时触发、远程节点断线与团队恢复、常驻 Agent 会话与用量管理、跨 IM 和 Agent 联合长时验证 |
| `074246c09c11` | 2026-12-13 | 主线 | 同提交 | [TASK-010](context/TASK-010.md)、[TASK-016](context/TASK-016.md)、[TASK-018](context/TASK-018.md) | IM 渠道扩展与多源消息页、远程节点断线与团队恢复、跨 IM 和 Agent 联合长时验证 |
| `cb34e2b9b565` | 2026-12-13 | 主线 | 同提交 | [TASK-014](context/TASK-014.md)、[TASK-015](context/TASK-015.md)、[TASK-016](context/TASK-016.md)、[TASK-017](context/TASK-017.md)、[TASK-018](context/TASK-018.md) | 工作流定时触发、工作流条件与并行汇合、远程节点断线与团队恢复、常驻 Agent 会话与用量管理、跨 IM 和 Agent 联合长时验证 |
| `fa07d0c15abe` | 2026-12-13 | 主线 | 同提交 | [TASK-017](context/TASK-017.md)、[TASK-018](context/TASK-018.md) | 常驻 Agent 会话与用量管理、跨 IM 和 Agent 联合长时验证 |
| `b7093c64be26` | 2026-12-14 | 主线 | 同提交 | [TASK-019](context/TASK-019.md) | fix(web): show verified channel setup and make recent sessions collapsible |
| `a1b23a5fe23b` | 2026-12-14 | 主线 | 同提交 | [TASK-020](context/TASK-020.md) | fix(feishu): play message videos, resolve archived images and check user send grants |
| `7bd712be5d42` | 2026-12-14 | 主线 | 同提交 | [TASK-020](context/TASK-020.md) | feat(feishu): support owner commands and optional Persona Messaging v1 integration |
| `425c79944a08` | 2026-12-14 | 主线 | 同提交 | [TASK-021](context/TASK-021.md) | feat(extensions): host Persona process connectors and verify upstream packages |
| `8aab71d6212e` | 2026-12-14 | 主线 | 同提交 | [TASK-022](context/TASK-022.md) | feat(connections): manage trusted Persona extensions and Feishu accounts from the inbox |
| `b5fd0d07e3b2` | 2026-12-14 | 主线 | 同提交 | [TASK-023](context/TASK-023.md) | refactor(feishu): route inbox through Persona larkx and retire the CLI connector |
| `05227e4b9674` | 2026-12-14 | 主线 | 同提交 | [TASK-024](context/TASK-024.md) | feat(extensions): verify Persona send options and test offline message delivery across restarts |
| `2f572271b208` | 2026-12-14 | 主线 | 同提交 | [TASK-025](context/TASK-025.md) | feat(extensions): render local QR login prompts and isolate read-only sign-in flows |
| `256dd4a8367f` | 2026-12-14 | 主线 | 同提交 | [TASK-026](context/TASK-026.md) | feat(agents): connect to live Codex and Claude sessions alongside explicit forks |
| `d0fdeeec2721` | 2026-12-14 | 主线 | 同提交 | [TASK-025](context/TASK-025.md) | feat(inbox): show Feishu QR sign-in directly on the local messages page |
| `8e612c30a117` | 2026-12-14 | 主线 | 同提交 | [TASK-027](context/TASK-027.md) | fix(web): keep page requests flowing across tabs and auto-connect opened live sessions |
| `92b3c5b49b81` | 2026-12-14 | 主线 | 同提交 | [TASK-028](context/TASK-028.md) | feat(inbox): show the Feishu login QR in the selected channel |
| `c78d74de454a` | 2026-12-14 | 主线 | 同提交 | [TASK-030](context/TASK-030.md) | fix(agents): allow drafting immediately and confirm live session changes without SSE |
| `94eb6ad080c7` | 2026-12-14 | 主线 | 同提交 | [TASK-029](context/TASK-029.md) | fix(inbox): distinguish configured channels from available connectors and clarify controls |
| `a9b28f5530e0` | 2026-12-14 | 主线 | 同提交 | [TASK-031](context/TASK-031.md) | feat(inbox): enable confirmed LarkAgentX web replies by default after login |
| `27171eb6e054` | 2026-12-14 | 主线 | 同提交 | [TASK-033](context/TASK-033.md) | docs(agents): evaluate Persona routes and native session fidelity |
| `788e6d12a00c` | 2026-12-14 | 主线 | 同提交 | [TASK-032](context/TASK-032.md) | fix(larkx): persist encrypted sessions and restore login across hub restarts |
| `e97f0dbb2c99` | 2026-12-15 | 主线 | 同提交 | [TASK-034](context/TASK-034.md) | fix(inbox): restore LarkAgentX stickers and add Feishu content preferences |
| `f01e89cfb0f8` | 2026-12-15 | 主线 | 同提交 | [TASK-036](context/TASK-036.md) | fix(inbox): retire the legacy Feishu archive from messaging views |
| `cc64d738a9e1` | 2026-12-15 | 主线 | 同提交 | [TASK-035](context/TASK-035.md) | feat(agents): share Codex sessions, stream native turns and add opt-in Claude owner input |
| `c2584ce36307` | 2026-12-15 | 主线 | 同提交 | [TASK-038](context/TASK-038.md) | feat(messages): reply to Feishu topics via LarkAgentX from the local composer |
| `2c48e0bd104a` | 2026-12-15 | 主线 | 同提交 | [TASK-037](context/TASK-037.md) | feat(agents): adapt Persona session routing, Codex reconnect and Claude turn abort |
| `6e59bbd0e689` | 2026-12-15 | 主线 | 同提交 | [TASK-039](context/TASK-039.md) | feat: add reviewed long-term memory, knowledge contributions and read-only developer event tracking |
| `ae0eb09b622a` | 2026-12-15 | 主线 | 同提交 | [TASK-041](context/TASK-041.md) | feat: prefer Codex for new tasks and simplify per-chat owner commands |
| `f1fcce2e448d` | 2026-12-15 | 主线 | 同提交 | [TASK-040](context/TASK-040.md) | feat: isolate Persona agy ACP and restore eligible original sessions on open |
| `3cbd967d05d5` | 2026-12-15 | 主线 | 同提交 | [TASK-042](context/TASK-042.md) | feat: sync Git and document sources into a scoped knowledge library with automatic organization |
| `1648afd1cdf2` | 2026-12-15 | 主线 | 同提交 | [TASK-043](context/TASK-043.md) | feat: pair live agy terminals, recover native sessions and expose channel capabilities |
| `64d90e0fc286` | 2026-12-15 | 主线 | 同提交 | [TASK-041](context/TASK-041.md) | fix(messages): show explicit on/off switch for owner commands |
| `19ee5f580b03` | 2026-12-15 | 主线 | 同提交 | [TASK-044](context/TASK-044.md) | feat: subscribe to Feishu document trees and Codebase repository prefixes |
| `1b86b25d1cf5` | 2026-12-15 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `191ed6632e8c` | 2026-12-15 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `d301ed9c32c5` | 2026-12-15 | 主线 | 同提交 | [TASK-045](context/TASK-045.md) | feat: deliver Meego requirements through native Codex with verified tests and guarded MR merge |
| `d62a95459eec` | 2026-12-15 | 主线 | 同提交 | [TASK-047](context/TASK-047.md) | refactor(web): simplify Life Agent navigation, today view, chat and memory review |
| `a37c9ba61152` | 2026-12-15 | 主线 | 同提交 | [TASK-048](context/TASK-048.md) | feat(messages): render inline Lark emotions and read-only reaction counts |
| `943ddd83b982` | 2026-12-15 | 主线 | 同提交 | [TASK-038](context/TASK-038.md) | fix(messages): send manual chat and topic replies without a second prompt |
| `b40d4c2bdc60` | 2026-12-15 | 主线 | 同提交 | [TASK-050](context/TASK-050.md) | feat(inbox): add three-way triage with opt-in Feishu model review and rule fallback |
| `8b96781f94d1` | 2026-12-15 | 主线 | 同提交 | [TASK-049](context/TASK-049.md) | feat: select XiaoCi model and reasoning effort per turn with native Codex discovery |
| `ca83b58999d7` | 2026-12-15 | 主线 | 同提交 | [TASK-052](context/TASK-052.md) | feat: switch XiaoCi between Codex and Claude Code with independent native sessions |
| `d5548884697e` | 2026-12-15 | 主线 | 同提交 | [TASK-051](context/TASK-051.md) | feat(messages): support Feishu reactions, emoji replies and scrollback with LarkAgentX |
| `8b19c777acd8` | 2026-12-15 | 主线 | 同提交 | [TASK-053](context/TASK-053.md) | feat(messages): add contextual chat controls and Persona attachment support |
| `2381539a1b27` | 2026-12-15 | 主线 | 同提交 | [TASK-053](context/TASK-053.md) | fix(messages): anchor Feishu actions beside the hovered bubble |
| `07779874536f` | 2026-12-15 | 主线 | 同提交 | [TASK-054](context/TASK-054.md) | feat(assistant): run native XiaoCi turns with steering, independent workers and async questions |
| `3599622b9d7b` | 2026-12-15 | 主线 | 同提交 | [TASK-055](context/TASK-055.md) | feat(android): connect the signed WebView app to the local hub over USB |
| `3752e72b501e` | 2026-12-15 | 主线 | 同提交 | [TASK-056](context/TASK-056.md) | feat(inbox): configure a separate Codex model for opt-in Feishu triage |
| `40c6f67a3fb5` | 2026-12-15 | 主线 | 同提交 | [TASK-057](context/TASK-057.md) | feat(web): open independent sessions in the main workspace and expand resizable task previews |
| `a752f4762bed` | 2026-12-15 | 主线 | 同提交 | [TASK-058](context/TASK-058.md) | Repair cached Feishu calendar placeholders from typed history without replaying events |
| `de14df2f13e6` | 2026-12-15 | 主线 | 同提交 | [TASK-059](context/TASK-059.md) | feat(messages): show outgoing Feishu messages immediately, render cards and backfill Discord threads |
| `6274c5759fb5` | 2026-12-15 | 主线 | 同提交 | [TASK-021](context/TASK-021.md) | 兼容 Persona 进程扩展（只读连接器） |
| `9ec0d8d547a3` | 2026-12-16 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `e343e5af8b83` | 2026-12-16 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `4ad1cb99df67` | 2026-12-16 | 主线 | 同提交 | [TASK-060](context/TASK-060.md) | feat(sessions): group, pin and switch agent sessions across active and historical lists |
| `a16cddd75e24` | 2026-12-16 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `e69785244261` | 2026-12-16 | 主线 | 同提交 | [TASK-061](context/TASK-061.md) | feat(sessions): group by task and Git project by default and scope search to a group |
| `90ccad223bbd` | 2026-12-16 | 主线 | 同提交 | [TASK-061](context/TASK-061.md) | fix(sessions): keep history out of recent groups and default search |
| `199da6d13a44` | 2026-12-16 | 主线 | 同提交 | [TASK-061](context/TASK-061.md) | fix(sessions): group recent activity by project and sort groups by latest update |
| `b9ff974c1482` | 2026-12-17 | 主线 | 合并 | [TASK-068](context/TASK-068.md) | Merge the current Persona and session implementation into main |
| `4f4e63b044c5` | 2026-12-17 | 主线 | 合并 | [TASK-067](context/TASK-067.md)、[TASK-068](context/TASK-068.md) | Merge origin/main and retain the Chinese display fix alongside Persona tasks |
| `11665ef956fe` | 2026-12-17 | 主线 | 同提交 | [TASK-020](context/TASK-020.md)、[TASK-061](context/TASK-061.md)、[TASK-062](context/TASK-062.md)、[TASK-064](context/TASK-064.md)、[TASK-065](context/TASK-065.md)、[TASK-066](context/TASK-066.md)、[TASK-068](context/TASK-068.md) | Integrate assistant goals and roles, Feishu read receipts, and session navigation on main |
| `bd7b1c9a9b8b` | 2026-12-17 | 主线 | 同提交 | [TASK-077](context/TASK-077.md) | Track actionable Feishu requests and commitments in a ranked home and inbox brief |
| `bcc36878ee44` | 2026-12-17 | 主线 | 同提交 | [TASK-077](context/TASK-077.md) | Keep 今日重点 visible on Today and preview assistant handoffs before sending |
| `9fcc3e9ca158` | 2026-12-18 | 主线 | 同提交 | [TASK-072](context/TASK-072.md)、[TASK-074](context/TASK-074.md) | Extract nine reusable Go packages and verify them in standalone modules |
| `df1490e32e23` | 2026-12-18 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `8b4cda6e22cf` | 2026-12-18 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `2cbddd558db9` | 2026-12-18 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `fb3499d338d4` | 2026-12-18 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `add4ec347e9c` | 2026-12-18 | 主线 | 同提交 | [TASK-078](context/TASK-078.md) | 常驻 UX 设计师与工作台主题 |
| `7778b1e59f72` | 2026-12-18 | 其他引用 | 同提交 | [TASK-078](context/TASK-078.md) | 常驻 UX 设计师与工作台主题 |
| `16618817b7ae` | 2026-12-18 | 主线 | 同提交 | [TASK-078](context/TASK-078.md) | 常驻 UX 设计师与工作台主题 |
| `88ec9393cb42` | 2026-12-18 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `a734c5bb4208` | 2026-12-18 | 主线 | 补录 | [TASK-079](context/TASK-079.md) | Keep appearance preview recoverable when browser storage fails |
| `0b2d21548521` | 2026-12-18 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `cfa3d273b600` | 2026-12-18 | 主线 | 补录 | [TASK-079](context/TASK-079.md) | Use bright theme fills for dark appearance actions after Codex and agy review |
| `c9c5a19f4284` | 2026-12-18 | 其他引用 | 同提交 | [TASK-079](context/TASK-079.md) | 常驻 UX 巡检与团队验收 |
| `41826d427a16` | 2026-12-18 | 其他引用 | 同提交 | [TASK-079](context/TASK-079.md) | 常驻 UX 巡检与团队验收 |
| `4302e21efe04` | 2026-12-18 | 其他引用 | 同提交 | [TASK-079](context/TASK-079.md) | 常驻 UX 巡检与团队验收 |
| `a97292c7bd39` | 2026-12-18 | 其他引用 | 同提交 | [TASK-079](context/TASK-079.md) | 常驻 UX 巡检与团队验收 |
| `4f8e3e385eb7` | 2026-12-18 | 主线 | 同提交 | [TASK-079](context/TASK-079.md) | Add Codex and agy UX review prompts and change-driven browser checks |
| `d49937a36388` | 2026-12-18 | 主线 | 同提交 | [TASK-079](context/TASK-079.md) | Give retry keyboard focus a distinct outline and verify button clearance |
| `814bc6b92af7` | 2026-12-18 | 其他引用 | 空检查点 | [TASK-082](context/TASK-082.md) | 无文件变化 |
| `b800d0be6c02` | 2026-12-18 | 其他引用 | 同提交 | [TASK-080](context/TASK-080.md)、[TASK-081](context/TASK-081.md) | 个人待办与 Agent 任务分离、工作台交互质感与快速评审 |
| `8decc9db7221` | 2026-12-18 | 其他引用 | 同提交 | [TASK-080](context/TASK-080.md)、[TASK-081](context/TASK-081.md) | 待办分离与工作台交互的开发快照 |
| `883f55c32dc0` | 2026-12-18 | 主线 | 同提交 | [TASK-080](context/TASK-080.md)、[TASK-081](context/TASK-081.md)、[TASK-082](context/TASK-082.md) | 待办分离、工作台交互、技能与历史补录 |
| `e430fc9ef0ec` | 2026-12-18 | 其他引用 | 补录 | [TASK-079](context/TASK-079.md) | 外观保存受阻时的预览恢复逻辑，执行分支快照 |
| `62e334bdcbab` | 2026-12-18 | 其他引用 | 补录 | [TASK-088](context/TASK-088.md) | 设置导航和分类搜索快照 |
| `92cb22ac02e5` | 2026-12-18 | 其他引用 | 补录 | [TASK-088](context/TASK-088.md) | 设置导航和分类搜索快照 |
| `58cf1b2b72c9` | 2026-12-18 | 其他引用 | 补录 | [TASK-089](context/TASK-089.md) | 巡检摘要脚本和历史索引快照 |
| `a51188c2bb98` | 2026-12-18 | 其他引用 | 补录 | [TASK-087](context/TASK-087.md)、[TASK-089](context/TASK-089.md) | 会话来源、任务页移除与巡检脚本快照 |
| `1665f6604275` | 2026-12-18 | 其他引用 | 补录 | [TASK-088](context/TASK-088.md)、[TASK-089](context/TASK-089.md) | 设置后端与自动修复验证快照 |
| `4524d144a230` | 2026-12-19 | 其他引用 | 补录 | [TASK-091](context/TASK-091.md) | 第 77 轮知识检索恢复的自动同步快照，差异摘要与原候选相同 |
| `e7541df8f11f` | 2026-12-19 | 其他引用 | 补录 | [TASK-091](context/TASK-091.md) | 原生会话发送与回执草稿自动同步快照 |
| `450e02928f4f` | 2026-12-19 | 其他引用 | 补录 | [TASK-091](context/TASK-091.md) | 会话列表与光标保持自动同步快照 |
| `42c071281b7e` | 2026-12-20 | 其他引用 | 补录 | [TASK-099](context/TASK-099.md) | 按 App、会话选择器和 ux-desk 的五文件差异确认是手机返回与触控优化中间快照 |
| `106f93f7707f` | 2026-12-20 | 本地 | 补录 | [TASK-103](context/TASK-103.md) | 按七文件差异确认是首次配置合并到主程序、测试包构建及解压启动验证的自动同步快照 |
| `69c790e5ead4` | 2026-12-20 | 本地 | 补录 | [TASK-103](context/TASK-103.md) | 按 15 文件差异确认指南、独立项目和 Mac 选择器的自动同步快照 |
| `fe0a36044145` | 2026-12-20 | 其他引用 | 补录 | [TASK-103](context/TASK-103.md) | 按 8 文件差异确认独立启动及 Mac 选择器中间快照 |
| `0e9e4c3b5f28` | 2026-12-20 | 其他引用 | 补录 | [TASK-103](context/TASK-103.md) | 按 8 文件差异确认独立启动及 Mac 选择器中间快照 |
| `d9c5c3f42a06` | 2026-12-21 | 其他引用 | 补录 | [TASK-111](context/TASK-111.md) | 根据七文件差异确认是配对页和安装包 iOS 引导的中间快照 |
| `ac77c4fc5208` | 2026-12-21 | 主线 | 补录 | [TASK-111](context/TASK-111.md) | 根据十文件差异确认是配对指引、原窗口思考等级测试和 Android 模拟器路径的自动同步提交 |

## 主线历史更新后的补录

2026-12-24 在 [TASK-131](context/TASK-131.md) 交付检查中发现，主线历史更新后，以下 49 个提交无法沿用原索引。按完整提交序列的父子关系、作者时间、标题及变更路径核对，沿用对应任务归属。只列检查缺失的新编号，保留原盘点结果。此表不表示历史功能已经重新验收。

| 提交 | 任务 |
| --- | --- |
| `8b270ce111ac` | [TASK-082](context/TASK-082.md) |
| `63e4c4d5702d` | [TASK-083](context/TASK-083.md) |
| `3f1ac5aae528` | [TASK-083](context/TASK-083.md) |
| `27afd1f9971a` | [TASK-084](context/TASK-084.md) |
| `49d62cd46b22` | [TASK-085](context/TASK-085.md) |
| `9b5b3c1a03c0` | [TASK-085](context/TASK-085.md) |
| `77b4c50b8962` | [TASK-085](context/TASK-085.md) |
| `69f63c659d4f` | [TASK-085](context/TASK-085.md) |
| `50eaf9ddbb4e` | [TASK-084](context/TASK-084.md) |
| `6860dccb8d7e` | [TASK-084](context/TASK-084.md) |
| `540e52cbf0be` | [TASK-085](context/TASK-085.md) |
| `0552797f935c` | [TASK-084](context/TASK-084.md) |
| `297ec818df2a` | [TASK-083](context/TASK-083.md) |
| `b8218376d474` | [TASK-084](context/TASK-084.md) |
| `53c0cbc540c9` | [TASK-084](context/TASK-084.md) |
| `ce91368957d2` | [TASK-084](context/TASK-084.md) |
| `7cca4f2215ee` | [TASK-084](context/TASK-084.md) |
| `255ef3a87134` | [TASK-086](context/TASK-086.md) |
| `559c4555c200` | [TASK-086](context/TASK-086.md) |
| `3fa4c1b5d0ae` | [TASK-084](context/TASK-084.md) |
| `0b8556aabea5` | [TASK-084](context/TASK-084.md) |
| `4e3f3c9d441e` | [TASK-084](context/TASK-084.md) |
| `7dd576d93af6` | [TASK-084](context/TASK-084.md) |
| `b4b165db657f` | [TASK-084](context/TASK-084.md) |
| `b0856bd04d58` | [TASK-084](context/TASK-084.md) |
| `5e24b23c2a98` | [TASK-084](context/TASK-084.md) |
| `df2a17253ccc` | [TASK-084](context/TASK-084.md) |
| `dcb8c68324f4` | [TASK-084](context/TASK-084.md) |
| `745180777aa5` | [TASK-084](context/TASK-084.md) |
| `0868b5bfedcd` | [TASK-084](context/TASK-084.md) |
| `74005eaaf25d` | [TASK-084](context/TASK-084.md) |
| `3d818b02a76f` | [TASK-084](context/TASK-084.md) |
| `d9b8c4b38be6` | [TASK-002](context/TASK-002.md) |
| `2ba27fc92aa2` | [TASK-002](context/TASK-002.md) |
| `fe4aa24bddb8` | [TASK-001](context/TASK-001.md) |
| `5ed6d4f28326` | [TASK-002](context/TASK-002.md) |
| `737759c5d42a` | [TASK-003](context/TASK-003.md) |
| `169612051984` | [TASK-083](context/TASK-083.md) |
| `513d8230a08d` | [TASK-068](context/TASK-068.md) |
| `e7652de3cfef` | [TASK-067](context/TASK-067.md)、[TASK-068](context/TASK-068.md) |
| `51ab6ce5eaa6` | [TASK-079](context/TASK-079.md) |
| `24198d386765` | [TASK-079](context/TASK-079.md) |
| `d5017d9bc95b` | [TASK-079](context/TASK-079.md) |
| `a28d07eb8948` | [TASK-091](context/TASK-091.md) |
| `5927c19c0942` | [TASK-091](context/TASK-091.md) |
| `be18f9a33a12` | [TASK-091](context/TASK-091.md) |
| `770b5a9b0f0d` | [TASK-103](context/TASK-103.md) |
| `15c42fc5c6fb` | [TASK-103](context/TASK-103.md) |
| `a709f66d6f30` | [TASK-111](context/TASK-111.md) |
