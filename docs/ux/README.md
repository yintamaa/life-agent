# UX 体验团队

在 Agent → 团队 → UX 体验团队点「交给团队」。固定的是角色和分工，每个团队任务有自己的上下文。要延续一个设计决定，在原任务追问。两位常驻角色也可分别派活，个人会话不会自动共享给团队。

- 主持预设 `ux-gemini` 通过 agy 使用 `gemini-4-neon-high`，长期指令依次使用 [讨论协议](lead.md) 和 [设计师职责](designer.md)。主持人提出假设、验收条件和证据，指定搭档提出反例，最终说明采纳或拒绝的理由。
- 唯一成员 `ux-codex` 使用 Codex 和 [搭档职责](partner.md)。它是讨论成员，沿用 Codex CLI 沙箱与本机权限。只讨论是指令约束，不能替代系统强制只读权限。原生团队由 hub 传递结果，每轮子任务单独开会话，主持人需转述前一轮观点。
- 团队使用配置中的预设指令。常驻角色的长期说明、聊天历史及费用限制不自动传播给固定团队。更换机器时，在同一个已授权工作区配置以上两个预设，开启运行时，在团队页选择主持和成员。编辑此处 Markdown 后需同步本机预设并重启。
- 可直接派发「走查主题保存失败。Gemini 先提出判断，Codex 找反例。按 390px 触控和桌面键盘分别验收，明确分歧、决定和未验证项。」需要实现时写明改动范围。自动实施由 Gemini 完成，主目录整合前验证最新版本。

## 变更巡检

从仓库根目录运行。使用已安装的 web 依赖、Chrome、Node 22 和已有的 playwright-core。环境变量 PLAYWRIGHT_CORE 可指定该模块绝对路径，不引入生产依赖。仅用于可信本地仓库。

- `web/scripts/ux-check.mjs` 导出 `capture(out)`。示例调用为 `node --input-type=module -e "import {capture} from './web/scripts/ux-check.mjs'; process.exitCode = (await capture('data/ux/manual')).length ? 1 : 0"`。独立 Vite 仅监听回环，使用示例数据，阻止浏览器请求业务 API 和外站。覆盖桌面浅色、手机深色、今天页、主题预览与存储失败、常驻列表、团队派活、慢网重复提交和焦点返回。另由 ux-pages.mjs 遍历主导航、标签和独立会话，检查来源切换、便签墙、待办增改与完成恢复、渠道深链和原会话发送。真实登录、外发、审批、配置写入和系统输入法需单独验证。
- `web/scripts/ux-review.mjs` 使用 UX_TEAM_ID 指定固定团队。本机 launchd 每分钟检查状态并收集完成的候选。距上次派发至少一小时且前轮已结束，才允许从 main 导出快照、走查并派发。新提交和中断重试也遵守相同间隔。工作区有改动、团队离线或模型不匹配时推迟。团队会消耗模型额度，生成工作树和本地截图。
- TASK-092 仅给隔离工作树中的 UX 主持预设开启 `implement_lead: true` 和 `single_review: true`（自动固定团队限一轮一个子任务）。由 ux-brief.mjs 指定逐页检查、反例、实现、复核。Gemini 在隔离工作树保留复杂交互修改。两人一致的多控件样式用 UX_STYLE 表达，ux-style.mjs 只解析有范围的数字与受限选择器。连续两次未合入转为只做行为修复，有失败先修复。ux-cycle.mjs 核对主持工作树和分支，从基线提取前端差异到 candidate.patch，用基线配置和本机编译器做静态检查。有补丁时优先保存交互候选，需独立复核整合。peerReplied 仅表示搭档有回答，不表示已验证实现。网页变更重新扫描，目录有未提交工作则等待。
- ux-repair.mjs 在隔离快照运行类型检查、前端测试、构建和双尺寸 Chrome 验证。自动样式合入要求两端流程逐项通过且脚本事件数一致。两种尺寸分别至少两个状态要减少偏小的控件，页面、控件数量需保持一致，不能新增溢出、未命名、异常提示或小目标。达标后只在本地提交样式并写入预览，未通过保留原因。触控尺寸只是筛查指标，仍需实际验证主任务。
- 本机预览启动时可设置 LIFEAGENT_UX_PREVIEW 指向 data/ux/published 的绝对路径。已验证资源先写带内容哈希的文件再原子替换 index.html，刷新页面生效，运行中的会话不需要重启服务。未设置时使用嵌入文件。回退先暂停巡检，移走该目录的 index.html 即恢复内嵌版，按记录中的提交号 git revert 并保留任务号。
- data/ux/review.json 记录当前派发，data/ux/提交号/cycle-轮次/ 保存检查、截图、decision 与 after。会话筛选「平台派生」可查具体任务。可用 `launchctl bootout gui/$(id -u)/local.lifeagent.ux-review` 暂停，当前机器可用 `launchctl bootstrap gui/$(id -u) "$PWD/data/ux/review.plist"` 恢复。退出系统登录后需重载本机会话服务和巡检作业。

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
