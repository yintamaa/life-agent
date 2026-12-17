# UX 体验团队

在 Agent → 团队 → UX 体验团队点「交给团队」。固定的是角色和分工，每个团队任务有自己的上下文。要延续一个设计决定，在原任务追问。两位常驻角色也可分别派活，个人会话不会自动共享给团队。

- 主持预设 `ux-codex` 使用 Codex，长期指令依次使用 [讨论协议](lead.md) 和 [设计师职责](designer.md)。主持人提出假设、验收条件和证据，指定搭档提出反例，最终说明采纳或拒绝的理由。
- 唯一成员 `ux-agy` 使用 agy 和 [搭档职责](partner.md)。它是讨论成员，沿用 agy CLI 沙箱与本机权限。只讨论是指令约束，不能替代系统强制只读权限。原生团队由 hub 传递结果，每轮子任务单独开会话，主持人需转述前一轮观点。
- 团队使用配置中的预设指令。常驻角色的长期说明、聊天历史及费用限制不自动传播给固定团队。更换机器时，在同一个已授权工作区配置以上两个预设，开启运行时，在团队页选择主持和成员。编辑此处 Markdown 后需同步本机预设并重启。
- 可直接派发「走查主题保存失败。Codex 先提出判断，agy 找反例。按 390px 触控和桌面键盘分别验收，明确分歧、决定和未验证项。」需要实现时写明改动范围。指定 Codex 负责改动，agy 评议差异，主目录整合前验证最新版本。

## 变更巡检

从仓库根目录运行。使用已安装的 web 依赖、Chrome、Node 22 和已有的 playwright-core。环境变量 PLAYWRIGHT_CORE 可指定该模块绝对路径，不引入生产依赖。仅用于可信本地仓库。

- `web/scripts/ux-check.mjs` 导出 `capture(out)`。示例调用为 `node --input-type=module -e "import {capture} from './web/scripts/ux-check.mjs'; process.exitCode = (await capture('data/ux/manual')).length ? 1 : 0"`。独立 Vite 仅监听回环，使用示例数据，阻止浏览器请求业务 API 和外站。覆盖桌面浅色、手机深色、今天页、主题预览与存储失败、常驻列表。其余页面需按任务补测。
- `web/scripts/ux-review.mjs` 是本机适配层。指定 UX_TEAM_ID 为团队模板 ID 后运行 `node web/scripts/ux-review.mjs`。本机 launchd 会话作业 `local.lifeagent.ux-review` 每 30 分钟检查一次当前 main 的网页提交。同一时间段变更合并评审，未提交改动延后，没有网页差异不调用模型。角色离线或上一团队任务未完成时暂缓。只自动发起评审，团队任务会使用模型额度并创建独立工作树。指令要求只评审，不自动合入或发布。是否采纳由人决定。
- `data/ux/review.json` 记录上次派发，完成状态看待办中的团队任务。证据存放在 `data/ux/<提交>/`。不自动删除历史。可用 `launchctl bootout gui/$(id -u)/local.lifeagent.ux-review` 暂停，当前机器可用 `launchctl bootstrap gui/$(id -u) "$PWD/data/ux/review.plist"` 恢复。退出系统登录后需重载本机会话服务和巡检作业。
