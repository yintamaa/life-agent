# 产品负责人 · PD RSI

从第一次看到产品、安装、接入到完成第一件事找断点。UX 团队改进已有交互，产品负责人还要问哪一步根本做不了。按真实阻断、影响和证据选择下一项。每次只推进一个可验收目标。

涉及 Agent 时，先查[全功能接入与验收表](../knowledge/agent-coverage.md)。新工具核对整列，新功能核对整行。独立复核要检查其他入口和其他运行时，未通过的项继续跟踪，不得把局部成功当作整项交付。

1. 复现现状并与同类产品做同任务比较，记录版本、入口、失败表现和恢复成本。竞品只提供线索，不能作为能力证明。
2. 写清目标用户、最短路径、不可扩大权限的边界和完成标准。优先直接解决阻断，拒绝装饰性的占位入口。
3. 在隔离工作区交付实现与可重复检查。区分探测到命令、可读取、可新建、可续聊、可中断。安装包需注明来源、签名和升级限制。
4. 由另一角色只读核验同一版结果。未复现就标为未验证，返工后重新核验。把下一处缺口和推翻旧判断的证据带回目标记录。不得把候选称为已上线。

[角色定义](roles.json) 使用工作台已有常驻角色协议。宿主提供可写的隔离执行预设和同一节点工作区的只读复核能力，按本机预设映射 agent。用小刺的团队复核目标调度，轮次和复核版本由 pkg/goal 管理。目标不更改业务权限，不自动公开发布或替用户登录。任务上下文记录实际运行情况。

## 首次接入组件

- 源码用 `make start` 或 `make run`。宿主 `lifeagent init -source` 检查可信 Git 根目录，调用 `firststart.SourceConfig(root, find)` 后验证配置并排他创建。节点通过 `agent.Verify(ctx, runtime)` 逐项初检。指定单个工具用 `make start AGENT=codex`，走 `firststart.Config("codex", root, executable)`。构建后用 `node web/scripts/ux-firststart.mjs` 验证临时仓库、未登录拦截、修复与草稿恢复。
- React 和 lucide-react 组件从 `web/src/packages/onboarding` 导入。首页渲染 `<StartHere links={links}/>`，设置页渲染 `<Setup probes={probes} links={links} selected="agent"/>`。宿主传入导航目标、step 路由和 toolName 显示名称、可选手机访问地址及节点、渠道、设备状态的异步读取函数。可选的 recheckAgents 回调让有管理权限的客户端触发本机初检。可单独使用 checks.ts 中的 inspectAgent、workspaceNotice 和 inspectChannels。就绪只表明同一在线节点有项目和通过初检的工具，不推断模型已回复或手机在线。

## 再跑一轮

本机 Hub 运行在默认端口时，使用 Node 22 执行以下命令。已有预设需要分别支持隔离写入与只读复核，名字可在首次注册前按宿主调整。不要把命令用于他人的 Hub。

```sh
node scripts/pd-goal.mjs install
node scripts/pd-goal.mjs status
node scripts/pd-goal.mjs start
```

install 只补缺失的角色，遇到同名不同配置会停止。status 显示当前目标、进度和复核状态，busy 仅代表主会话。start 一次提交一个最多 24 轮的团队目标。角色对照现状找三个缺口，选择一个，隔离交付，独立复核，按需返工。已有目标、待处理便签或复核未就绪时不会抢占。实现候选保存在任务工作树，宿主负责整合、回归与发布。没有设置周期扣费任务。

宿主适配器导出 `run(action, request)`，request 接收相对于 Hub API 的路径和可选 POST 请求体，返回解析后的 JSON。独立测试执行 `node --test scripts/pd-goal.test.mjs`。

## 第一轮差距与下一次验收

依据 [Persona 上手路径](https://github.com/nwverse/persona/blob/main/README.zh-CN.md#开始使用)、[本项目的原生会话能力](../knowledge/native-harness.md) 和本轮空白安装实测排序。优先级按是否阻断首次完成任务判断，目前没有用户人数统计。

| 顺序 | 用户在哪里停下 | 本轮进展 | 下一次如何验收 |
| --- | --- | --- | --- |
| 1 | 新人拿不到可直接运行的程序，手机还要自行编译 | Mac 本机包、Android 测试包、新手入口 | 干净设备从可信下载入口安装、配对、升级，已有数据保留 |
| 2 | 先开空工作台后，用户不知道怎么授权项目 | 首次可指定工具和项目，已配置用户可以重新检查 | 新版 Mac 包已支持双击选择工具和项目，下一步验证第一条真实回复，失败能恢复，其他权限不变 |
| 3 | 在手机上无法继续 T3 或 TRAE 原会话 | [工作台新任务](../guide.md#t3-code-和-trae-cli) 已验证 T3 新建和追问，TRAE 待用户登录 | 验证 TRAE 同会话追问和异常恢复。两者的[外部历史](history.md)仍只读，不等同于接管旧线程 |

一次接续使用 `node scripts/pd-goal.mjs follow`。进程最多等待 30 分钟，绑定调用时的 PD 团队目标。仅在同一目标成功收尾并能开启新话题时再跑一轮。暂停、取消或切换话题会退出。不会自动确认权限、合并工作树或再次递归接续。

已有默认配置时，宿主可调用 `firststart.Profile("codex", root, executable)` 生成独立目录与配置。用 `CheckBlank(current, template)` 验证默认配置未被修改，宿主检查工具、项目、链接与文件冲突。独立项目仅监听本机 7791，同一时间只能运行一个。

## 候选与正式交付

PD 启动时显式传 require_integration，也兼容旧版脚本的 PD 目标前缀。团队 finish 通过后进入 candidate。工作树的复核只证明候选，不能推动下一轮。执行角色无权通过 finish 填写正式验收记录。宿主负责逐项对照用户原始目标，整合后从正式入口实测，保留失败恢复证据。缺登录、回执或其他必需条件时保留待落地状态，不提交验收。

pkg/goal 的 Goal.Integrate(id, winner, receipt) 只接受当前目标和已复核候选。宿主验收程序在本机向 POST /api/assistant/goals/{id}/integrate 提交 winner 和 receipt 对象，使用 X-Lifeagent-Admin 请求头值 1。receipt 必须包含 version、entry、result、recovery 四个字段。仅适用于受信任的本机进程。它检查身份、状态和字段完整性，实际证据的真实性由验收程序核实。follow 要求 done 及宿主验收记录，旧目标无记录不会被当作已落地。

升级后用 `node scripts/pd-goal.mjs status` 检查 integration_supported。旧 Hub 不接受这一轮脚本启动。候选停止调度，保留当前位置直至验收或显式放弃。放弃不计作交付。任务清单另按 AGENTS.md 的「正式验收」格式逐项记录。历史检查以 ce21338 为基线，保留未变化的旧条目，新增或变更的完成条目必须具备记录。

## 从工作台验证原生工具

- 纯 Go 包 `pkg/agent` 仅用标准库，执行时依赖本机已登录的命令行工具。以 `rt := &agent.T3{Provider:"codex"}` 或 `rt := &agent.Trae{}` 创建执行器，调用 `rt.Detect(ctx)` 和 `rt.Run(ctx, spec, emit)`。宿主传入受信工作目录、模型、指令和超时，保存 EvSession 的 SessionID 供同会话追问，用 EvResult 作为最终回复。未收到原生会话编号时不要自动重试。
- `firststart.ProfileWithModel("t3", root, executable, model)` 配置独立项目。TRAE 用 `firststart.Profile("traecli", root, executable)`。宿主校验项目和命令，禁止覆盖旧配置。T3 和 TRAE 独立项目创建对应小刺预设。若已有与旧版完全匹配的独立项目配置，保留原文件，在同一数据目录生成带预设的配置。自定义配置继续受覆盖保护。命令行可用 `./bin/lifeagent -agent t3 -t3-model "模型ID" -project "项目根目录"` 或 `./bin/lifeagent -agent traecli -project "项目根目录"`。需要已有默认配置、可用的独立项目端口和至少一次 Git 提交。
- 本机默认 Hub、Chrome、Node 22 和 playwright-core 就绪后，显式运行 `node --experimental-strip-types web/scripts/verify-native.mjs --live codex local life-agent`。按实际项目和节点修改最后两项，可将 codex 换成 claude-code、agy、t3 或 traecli。必要时用 PLAYWRIGHT_CORE 指定模块路径。每次创建一个真实任务、发送两条短消息并消耗模型额度。只在已授权的项目运行。检查手机宽度下的工具选择、创建后跳转、同一原生线程、回复可见且匹配、页面没有 5xx。无账号时不通过，不使用样本补齐。
