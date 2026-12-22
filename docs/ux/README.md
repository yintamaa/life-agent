# UX 体验团队

在 Agent → 团队 → UX 体验团队点「交给团队」。固定的是角色和分工，每个团队任务有自己的上下文。要延续一个设计决定，在原任务追问。两位常驻角色也可分别派活，个人会话不会自动共享给团队。

- 主持预设 `ux-gemini` 通过 agy 使用 `gemini-4-neon-high`，长期指令依次使用 [讨论协议](lead.md) 和 [设计师职责](designer.md)。主持人提出假设、验收条件和证据，指定搭档提出反例，最终说明采纳或拒绝的理由。
- 唯一成员 `ux-codex` 使用 Codex 和 [搭档职责](partner.md)。它是讨论成员，沿用 Codex CLI 沙箱与本机权限。只讨论是指令约束，不能替代系统强制只读权限。原生团队由 hub 传递结果，每轮子任务单独开会话，主持人需转述前一轮观点。
- 团队使用配置中的预设指令。常驻角色的长期说明、聊天历史及费用限制不自动传播给固定团队。更换机器时，在同一个已授权工作区配置以上两个预设，开启运行时，在团队页选择主持和成员。编辑此处 Markdown 后需同步本机预设并重启。
- 可直接派发「走查主题保存失败。Gemini 先提出判断，Codex 找反例。按 390px 触控和桌面键盘分别验收，明确分歧、决定和未验证项。」需要实现时写明改动范围。自动实施由 Gemini 完成，主目录整合前验证最新版本。

## 变更巡检

从仓库根目录运行。使用已安装的 web 依赖、Chrome、Node 22 和已有的 playwright-core。环境变量 PLAYWRIGHT_CORE 可指定该模块绝对路径，不引入生产依赖。仅用于可信本地仓库。

- `web/scripts/ux-check.mjs` 导出 `capture(out)`。示例调用为 `node --input-type=module -e "import {capture} from './web/scripts/ux-check.mjs'; process.exitCode = (await capture('data/ux/manual')).length ? 1 : 0"`。独立 Vite 仅监听回环，无业务代理。Playwright 仅在隔离浏览器内注入测试响应并拦截其余业务请求和外站访问。应用本身没有演示开关。覆盖桌面浅色、手机深色、今天页、主题预览与存储失败、常驻列表、团队派活、慢网重复提交和焦点返回。另由 ux-pages.mjs 遍历主导航、标签和独立会话，检查来源切换、便签墙、待办增改与完成恢复、渠道深链和原会话发送。真实登录、外发、审批、配置写入和系统输入法需单独验证。
- `web/scripts/ux-review.mjs` 使用 UX_TEAM_ID 指定固定团队。本机 launchd 每分钟检查状态并收集完成的候选。距上次派发至少一小时且前轮已结束，才允许从 main 导出快照、走查并派发。新提交和中断重试也遵守相同间隔。工作区有改动、团队离线或模型不匹配时推迟。团队会消耗模型额度，生成工作树和本地截图。
- 自动固定团队仅给 Gemini 主持预设开启 `implement_lead: true` 和 `single_review: true`，每次派发限一轮一个 Codex 子任务。先读通用 [ux-design](../../.agents/skills/ux-design/SKILL.md)，再用 [workbench-ux](../../.agents/skills/workbench-ux/SKILL.md) 补充产品语境。移植时可单独复制 ux-design 整个目录，无需脚本或仓库。
- 从根目录用 `node web/scripts/ux-review.mjs --preview-plan` 预演下轮任务。假定巡检通过，跳过时间和模型可用性检查，不收尾、不派发。实际自动任务读取 [ux-policy.mjs](../../web/scripts/ux-policy.mjs)，不需要更新常驻预设。先处理走查失败，再复核紧邻的新候选。旧提案积压时距上次设计满三轮优先新设计，其余时间处理最早的候选。没有积压时可连续设计。
- 每次设计聚焦一个任务。结构轮提出两种不同组织方式，至少做通一个可操作的候选与现版对照，局部轮直接复验。新设计用单行 UX_DESIGN= 加 JSON 记录现状、改法、双尺寸结果、代价与反例，结构轮另需备选和复现路径。字段见 [派发说明](../../web/scripts/ux-brief.mjs)。缺记录、类型失败或无搭档反馈进入 held。程序检查记录格式，评审者核查真实性。后续轮可查 history.json 中的原任务、证据和评审反馈。旧候选沿用原协议。
- 独立包 [ux-planning](../../web/scripts/packages/ux-planning/index.mjs) 无外部依赖。调用 `schedule(policy, {cycle, failures, pending, designs})`，传入正整数间隔与非空任务列表、轮次、失败列表、新到旧候选和已结束设计轮号。宿主负责采样、派发、用 `evidence(result, kind)` 提取记录并用 `requiresHold(candidate)` 拦截缺项。复制包后运行 `node --test index.test.mjs`。
- 由 RSI 自主决定采用哪个方向或保留现状，不向用户索取设计确认。对有完整记录的新设计，若主线已变，宿主先在临时 Git 索引校验补丁能否应用。冲突时调用 `adaptConflict(plan)`，生成一次独立适配任务，沿用胜出方向，保护当前功能，重做对照与搭档评审。原候选标记 adaptedAt 后退出队列，新摘要另行投票。适配中断不冒充已完成，适配产物不递归重做。业务授权、真实审批和外发规则保持不变。
- 整合轮双方只读核对同一个完整补丁，分别给出 `UX_REVIEW=accept 完整摘要`、decline 或 hold。格式不符、意见不一致、无法验证和回归失败都保留待查。两人均拒绝才记为不采纳。用 `node web/scripts/ux-history.mjs` 查看 pending、held、declined 和 integrated。held 保留在原目录，下次设计可吸收意见后另出新版。Git 中 UX-Candidate 和 UX-Declined 的完整摘要优先。
- 双方明确接受后 ux-integration.mjs 核对摘要与实际路径，在隔离副本用已有依赖运行编译、测试、构建、ux-desk.mjs 五宽度工作台回归和双尺寸全站走查。此过程使用可信本机代码和团队，临时目录不能隔离恶意程序。验收检查任务覆盖、行为断言、溢出、无名控件、小目标和异常。步骤与控件数变化写入 after/journey.json。选择器失效时保留候选，迁移用例核对同一意图后再评估。通过且主线干净才提交并更新预览。通过回归不能证明审美提升。旧 ux-repair.mjs 的严格尺寸判据仅用于兼容旧样式提案。
- 纯函数包 `web/scripts/packages/ux-evaluation/index.mjs` 无运行时依赖。调用 `evaluateJourney(before, after)`，输入同设备同数据的 flows 与 inventory（格式见 ux-pages.mjs），返回 issue 或 changes。宿主提供采样、设备配对、行为断言和发布策略。
- 本机预览启动时可设置 LIFEAGENT_UX_PREVIEW 指向 data/ux/published 的绝对路径。已验证资源先写带内容哈希的文件再原子替换 index.html，刷新页面生效，运行中的会话不需要重启服务。未设置时使用嵌入文件。回退先暂停巡检，移走该目录的 index.html 即恢复内嵌版，按记录中的提交号 git revert 并保留任务号。
- data/ux/review.json 记录当前派发，data/ux/提交号/cycle-轮次/ 保存检查、截图、decision 与 after。会话筛选「自动发起」可查具体任务。可用 `launchctl bootout gui/$(id -u)/local.lifeagent.ux-review` 暂停，当前机器可用 `launchctl bootstrap gui/$(id -u) "$HOME/Library/LaunchAgents/local.lifeagent.ux-review.plist"` 恢复。该作业随用户登录加载，依赖独立运行的 hub。若调整 data/ux/review.plist，需同步本机 LaunchAgents 副本并重新加载。

## 评审样例与控件复用

[团队列表前后对照](examples/team.png) · [派活弹窗前后对照](examples/handoff.png)。左侧是改前，右侧是改后。两侧均为手机 390px、深色莓果主题和同一组模拟角色。底部导航同时发生了 TASK-080 的调整，不能把这一差异归为按钮优化。

`web/src/packages/controls` 提供 `ActionMenu` 和 `ActionDialog`，依赖 React、lucide-react 和原生 details、dialog。宿主导入包、提供主题变量、动作回调和任务状态。菜单传入有名称的按钮作为子元素，弹窗设置 `data-initial-focus` 确定进入焦点，宿主在关闭后卸载弹窗。业务请求、草稿和幂等键由宿主处理。

```tsx
<ActionMenu label="管理团队"><button onClick={edit}>编辑</button></ActionMenu>
{open && <ActionDialog title="交给团队" busy={busy} onDismiss={close}>
  <textarea data-initial-focus aria-label="任务目标" />
  <button disabled={busy} onClick={submit}>生成计划</button>
</ActionDialog>}
```

## RSI 评估

见[实验记录和复现方法](rsi.md)。运行 `node web/scripts/ux-history.mjs` 查看原始自动合入与后续采纳。每轮读取 history.json 与两份 overview.jpg，详细验收仍查原图和流程。只收到搭档回复不能等同于最终补丁已通过复核。


### 工作台巡检（TASK-097、TASK-145）

- 检查 overview 中的 desk-today、desk-chat 和 desk-team，以及 inventory、flows、measures 的对应条目。从 `/#/today` 进入，记录整个工作台，覆盖运行概览、主导航、团队分工、任务进度和返回对话后的草稿。旧称和团队常驻检查只反映已知问题是否复发。文案是否易懂、新设计是否便于完成任务需另行验证。用 `node web/scripts/ux-desk.mjs` 检查带旧参数的书签与无参数入口是否仍显示相同的首页和新建页。
- 本机工作台服务与巡检调度分开运行。先检查 launchd 作业、最后日志、review.json、对应团队状态和 decision 文件。团队结束后可以沿用原团队环境运行 `node web/scripts/ux-review.mjs --no-dispatch`。该参数禁止派发下一轮，仍按原规则处理已完成任务的验收和合入。部署新版、重启 hub 不会自动恢复巡检。
