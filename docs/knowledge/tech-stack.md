# 技术选型与轻量约束

[公开依赖与安装入口](public-dependencies.md)列出构建源和选装工具。默认构建不依赖个人技能仓库、专用注册表或公司网络。

## 能力包的移植与验收

[Windows 与跨平台复用](windows.md) 列出平台差异、公开调用与验证方法。工作台页面、授权、调度和数据协议三端共用。操作系统的文件、进程和本机桌面交互分别由 `pkg/localproc`、`pkg/localpath`、`pkg/toolcmd` 与 `pkg/desktop` 处理。Windows 版使用现有模块 `golang.org/x/sys/windows`，随程序静态编译。

**飞书项目与代码托管**见 [TASK-167](../../tasks/context/TASK-167.md)。[pkg/meegle](../../pkg/meegle) 与 [pkg/githubpr](../../pkg/githubpr) 只用 Go 标准库，可分别运行单包测试。前者用 `meegle.Resolve(ctx, exe, project, slug, input)` 核对链接，`meegle.Read(ctx, exe, project, id, false)` 查询后调用 `item.Fields()` 给只读流程使用。交付入口显式请求描述。后者构造 `githubpr.Request`，由宿主传入执行 `gh api --hostname github.com` 的函数，按阶段调用 Create、Check、Merge、MergedCommit。宿主控制授权、项目、源分支独占、命令执行、审批、去重、持久化及 Git 回读。上游命令和恢复路径见[交付说明](meego-delivery.md)。

**项目目录与首发目标**使用 [pkg/workspace](../../pkg/workspace)。调用 `p, err := workspace.Inspect(ctx, absolutePath, worktree)` 后展示返回的真实路径和模式。用户确认后再调用 `p.Check(ctx)`。只依赖 Go 标准库，独立副本需要 Git。可选的 `(*workspace.Location).Matches(path, worktree)` 仅核对目标，实际执行位置始终从节点读取。宿主负责权限、路径选择、持久化、工具确认和热更新兼容，见[工作区接入](session-workspace.md)。

**工作区选择**由 [workspace-picker](../../web/src/packages/workspace-picker) 提供。调用 `workspaceChoices(nodes)` 枚举可选项，新建页用 `defaultWorkspace(choices, last, usable)` 在已生效项目中预选，宿主传入工具可用性和 `workspacePreference(key, storage)` 读出的上次选择。其他派发入口用 `onlyWorkspace(nodes)` 仅预选唯一目标。React 组件 `WorkspacePicker` 和 `AddWorkspace` 使用局部 CSS、lucide-react 与语言包。宿主注入菜单、确认框和选择、检查、添加目录的操作，处理刷新、草稿和发送。用 `make test-packages`、前端 `tests/capabilities.test.mjs` 和 `tests/workspaces.test.mjs` 独立验证。

**Node 执行器交接**使用 [pkg/nodeupdate](../../pkg/nodeupdate)，依赖共享的 [pkg/localproc](../../pkg/localproc)，适用于 macOS、Linux 与 Windows。宿主调用 `s, err := nodeupdate.Open(dir, config, initial, installed)`，用 `s.Initial()` 启动首个执行器，再调用 `s.Serve(ctx, target)`。`Target.Apply` 校验已读取的配置并切换执行器，`Target.Status` 返回实际状态。`Start` 和 `Process.Check` 负责启动与预检，子进程在 `WorkerArg` 下用 `Serve` 接入私有管道。控制端用 `nodeupdate.Command(ctx, dir, "status")`。宿主负责授权、协议版本、任务归属、事件写入、退役和退出顺序，先释放执行器再关闭服务。调度由 [pkg/scheduler](../../pkg/scheduler) 的 `Pool.Resize` 统一调整。见[执行器宿主](../../internal/node/fleet.go)和[入口](../../cmd/lifeagent/node_update.go)。独立验证用 `make test-packages`，集成验证用 `make test-node-update`。

**Hub 进程交接**由 [pkg/hubupdate](../../pkg/hubupdate) 提供，依赖共享的 [pkg/localproc](../../pkg/localproc)，适用于 macOS、Linux 与 Windows。宿主主程序遇到 `hubupdate.WorkerArg` 时调用 `hubupdate.RunWorker(runWorker)`，正常启动调用 `hubupdate.Supervise(ctx, tcp, hubupdate.Options{DataDir: dir, Config: cfg, Executable: exe, NodeEnabled: true})`。本机管理端调用 `hubupdate.Command(ctx, dir, "status")` 或传入 `upgrade`、`rollback`。包负责监听句柄、私有控制通道、程序快照、就绪握手、单实例和失败回退。宿主提供配置检查和子进程环境，分别实现 Check、Node、Hub，接入 `Worker.HTTP`、`Worker.Link`，设置页面标识 `Entry`、交接前检查 `BeforeUpgrade`，对账完成后调用 `Ready()`。跨版本须兼容已有存储和节点协议。见 [宿主入口](../../cmd/lifeagent/workers.go) 和 [交接约束](../design-agents.md#运行中热更新-hub)。独立验证用 `make test-packages`，集成验证用 `go test ./cmd/lifeagent -run TestHotUpgrade`。

**界面语言**由 [@life-agent/language](../../web/src/packages/language/index.tsx) 提供。React 18 及以上和 lucide-react 沿用宿主依赖。宿主启动前调用 `initLanguage({ "今天": "Today" })`，根组件订阅 `useLanguage()` 并设置文档语言和标题，标题栏放 `<LanguageButton/>`，全局放一次 `<LanguageNotice/>`。文案通过 `tr("今天")` 或 `tr("剩余 {0}", value)` 在渲染时取值。无 React 的入口为 `@life-agent/language/locale`。宿主注入 [英文文案](../../web/src/i18n/en.ts)，传入的消息、设备名等值不作翻译。无脚本框架的 `pkg/pairpanel` 用显式标记维护自己的界面文字。两者共享同源本地存储键 `life-agent.language.v1`，取值 `zh-CN` 或 `en`。无需外部翻译服务。在 `web/` 运行 `node --experimental-strip-types --test tests/language.test.mjs tests/capabilities.test.mjs` 检查本地存储、文案参数和独立打包。

**用量统计**沿用共享包 `pkg/agent`。调用 `report := agent.NewUsageReport(now)`，在 `[report.Since(), now]` 内对每条已去重的 `result` 或 `usage` 调用 `report.Add(at, node, workspace, agent.ReadUsage(payload, runtime))`。宿主负责鉴权、回执持久化、远端重放去重和选择时区。只读 `GET /api/usage` 按 Hub 自然日、小时、工具、模型、工作区和节点合并，不返回正文、路径或会话 ID。旧小刺可切换运行时，无法确认的归属留空。新节点记录本轮运行时及可获知的模型，缺少工具回传时采用本轮配置。

`usage.input_tokens` 包含缓存读写，`output_tokens` 包含推理。Codex 交互通知仅在当前回合累计值增长时加 `last`，不用跨轮 `total` 求和。轻量升级和中断前已观测的消耗单独记 `usage`，不产生回复。顶层 `input_tokens` 保留首请求语义。完整的旧 `result.input` 按原格式读取。费用覆盖数与用量覆盖数分开统计。

前端从 `web/src/packages/usage` 导入 `<UsageButton load={load} names={runtimeLabels}/>`、独立页面的 `UsagePanel` 和单轮 `<TurnUsage usage={usage} cost_usd={cost}/>`，依赖 React、lucide-react 和局部样式。按钮打开时才读取数据。宿主按 `AbortSignal` 获取 `UsageReport` 并提供工具名称映射。`UsageShortcut` 通过 `renderDialog` 把浮层挂在页面根部，避免在横竖屏切换时跟随侧栏或底栏隐藏。详见[用量统计](../guide.md#用量统计)。

**套餐额度**也在 `pkg/agent`。宿主核对当前工具、登录状态和项目授权后，调用 `agent.SupportsQuota(rt)` 和 `snapshot := agent.ReadQuota(ctx, rt)`。适配器用已配置的本机 CLI 读取账号周期，返回受限的 `agent.Quota`。比例为 0 到 100，重置时间为 Unix 秒，未报数值留空。接收远端结果先检查工具名、连接归属，再调用 `snapshot.Checked(time.Now())`。不要记录原始响应、诊断输出或账号标识。无需额外依赖、外部服务插件或数据表。

在 `UsageButton` 或 `UsagePanel` 传入稳定的 `quota={api.quota}` 引用。省略时只提供历史统计。宿主实现 `QuotaSource` 的 `list(signal)` 与 `read(node, runtime, signal)`，负责鉴权和取消。工作台对应 `GET /api/usage/quota` 与 `GET /api/usage/quota?node=…&runtime=…`，列表附带 result 与毫秒时间 at，打开和每 15 秒只读列表，单项重试才用带参数接口。Hub 启动即采集，每 30 秒扫描，仅 ready 且 5 分钟未检查的工具自动读取。内存按节点和工具保留最近成功值，超时、临时失败或离线标明旧值。远端重新注册清空。本机 Node 只在同一工作台连接周期内通过私有 hello 的可选 local_quotas 带回最近一次成功值和最后一次失败状态。每个 agent.QuotaReading 带原始检查时间 at，单位为毫秒。仅 Quota.KeepsPrevious() 允许保留上次结果。Hub 重新核对授权状态、有效期和来源，再按原检查时间调度。无此字段的旧端沿用首次采集路径。切换工作台、变更工具授权或完整重启会清除对应值。手机沿用配对通道。切走即取消等待，不写入对话回执、浏览器存储或 HTTP 缓存。

**流程包**沿用 `pkg/workflow`，调用 `plan, err := pack.Resolve(binding, authorize)`，用 `run.Arguments(completed)` 解析每步输入，`run` 为 `workflow.PackRun`。宿主提供授权回调、存储、派发和恢复时校验。前端从 `web/src/packages/workflow-packs` 引入 `PackLauncher`，依赖 React 和 lucide-react，注入 `list`、`preview`、`start`、`newKey` 与 `onRun`。配置与进程协议见[工作流插件](../workflow-plugins.md)。

2026-12-17 起按 `AGENTS.md` 的 package 约束交付。先确定最小可复用单元和依赖方向，再编写宿主适配。可以直接复制整个目录或从公开入口导入，无需先建独立仓库、发布包或引入框架。

**编排副本**用 `plan.Compose(spec)` 从同一绑定的 `workflow.Composition` 重建执行计划，执行和恢复时均按原指纹校验。前端为 `PackLauncher` 注入 `storage={() => window.localStorage}` 开启本机副本，存储键按绑定分开。正式流程需显式启用 `compose`。

以下 Go 包位于 `github.com/yintamaa/life-agent/pkg/`。移植时把能力包、测试与直接依赖的同级包一并复制。保留模块导入路径或按宿主改写。Windows 的本机接口另需 go.mod 锁定的 x/sys 版本，在目标系统上运行 `go test ./...` 即可验证独立性。使用项目指定的 Go 工具链。

在 macOS 或 Linux 运行 `make test-packages`，按每个包及其必要同级依赖创建临时模块，关闭工作区和依赖下载后跑竞态测试。新增目录自动纳入。Mac 外置工作树另有 `make test-windows-cross`，共用同一份包依赖清单，额外按仓库锁定版本引入 Windows 所需的 x/sys。它检查 Windows x64 整库和脱离宿主的包能否编译，不执行 Windows 程序。

**历史飞书消息**从 `web/src/packages/message-display` 导入 `messageText(text, type)`、`messageSummary(text)` 和 `calendarEvent(text)`。仅依赖 TypeScript 标准环境。宿主按平台选择入口，旧日程把可见字段交给 `richtext` 的 `Agenda`，不传原始回调。其他日程和表格保留富文本解析。`channel.CalendarPreview(text)` 在截断前生成主题，旧预览由存储层按会话、来源、时间、原文前缀查回，原文不变。验证用 `go test ./pkg/channel ./internal/store` 和 web 下的 `node --test tests/feishuCard.test.mjs tests/richtext.test.mjs`。

**结构化正文**从 `web/src/packages/richtext` 导入 `Md`，用 `<Md text={reply} />` 显示回复，依赖 React、lucide-react、marked 和包内 CSS。TASK-112 需要同时处理表格中的链接、转义、强调、代码和分段回复，采用无运行时依赖的 marked 做 Markdown 分词，避免多套正则分别处理嵌套语法。只用分词结果创建 React 节点，不注入 HTML、不加载远端图片。宿主保留原文，负责选择可显示的消息、工具与审批边界，以及链接和卡片偏好。

**正文配图**复用 `richtext` 和 `gallery`。独立使用 `<Md text={reply} imageURL={resolve} openImages={show} />`，宿主为文件引用提供受控地址及看图回调。工作台 `web/src/lib/md.tsx` 传入会话键、事件序号，原生端沿用已配对的同源 GET。没有会话来源时不读文件。外链不自动请求。消息附件仍走原渠道。

[Go 图片读取](../../pkg/dialog/image.go)只依赖标准库。宿主用 `dialog.ReferencesImage(reply, ref)` 核对指定回复，在已授权的工作区调用 `dialog.ReadImage(dir, ref)`。Hub 从存储还原工作区，外部会话由节点从已列出的记录核实来源。节点的 `session_image` 请求不接受浏览器指定的工作目录。仅允许普通栅格图片，限制 12 MiB，拒绝隐藏项、符号链接和越界。响应为私有且不缓存。旧节点读取失败时保留路径，更新节点后重试。用 `go test ./pkg/dialog ./internal/node ./internal/work ./internal/api` 和 Web 的 `tests/richtext.test.mjs` 复查。

**项目归属**由会话所在电脑解析。[pkg/sessionproject](../../pkg/sessionproject) 只用 Go 标准库。每次收集时声明 `var projects sessionproject.Resolver`，按配置顺序先传工作区路径，再传原窗口目录给 `projects.Root(dir)`。同一批按文件系统确认目录身份，Git 关联工作树需核对双向指针。解析失败返回空串。用 `go test ./pkg/sessionproject` 独立验证。节点通过工作区和原窗口可选的 `project_root` 上报显示分组，旧节点回退到原路径。执行、授权和原路径搜索仍用各自的 `path`、`workdir` 或 `cwd`。

**项目标签**从 `web/src/packages/project-tabs` 导入 `useProjectTabs` 和 `ProjectTabs`，依赖 React、lucide-react、`@life-agent/language/locale` 和包内样式。宿主调用 `const projects = useProjectTabs(choices)`，侧栏和查找共用 `<ProjectTabs {...projects} Menu={ChoiceMenu} />`。从 `web/src/packages/model-picker` 注入的 `ChoiceMenu` 负责定位、键盘操作和手机底部菜单。每项传入稳定的 `key` 和快捷位名称 `name`，`detail` 供悬停核对位置，另可传 `menu: { label, detail }` 分开显示原名和位置。`menuOnly` 项在手动展开更早项目后才列出。宿主用电脑和项目根目录分组，可传 `aliases` 对应离线时的电脑和工作区名。精确键优先，仅在别名唯一匹配时恢复选择。宿主决定近期范围，用 `projects.value?.key` 筛选后再分组、分页，另行提供不按项目筛选的历史列表，并负责打开会话和恢复滚动位置。

**任务来源**从 `web/src/packages/origin` 导入 `isAutomaticSession(task)`、`classifyWindows(tasks, windows)`、`byOrigin(rows, "manual")` 和 `<OriginSwitch label="会话来源" value={origin} onChange={setOrigin} />`，仅依赖 React 和包内 CSS。宿主合并任务、保存偏好并打开目标。两路数据按节点、工具和原生会话 ID 匹配。`managedBy` 仅指向唯一执行中或等待审批的任务。宿主在原窗口保留处理审批的能力，遇到 `managedBy` 时提供任务链接，并让该任务负责停止。`all` 也会过滤有唯一执行方的重复记录。

**发送与停止**从 `web/src/packages/composer/TurnStop` 导入 `TurnButton`、`TurnOptions` 和 `TurnStop`，依赖 React、lucide-react、语言包和包内样式。用 `<TurnButton onSend={send} disabled={!draft} stop={live ? { kind: "turn", onStop: stop, disabled: busy } : undefined}/>` 在原位切换。省略 `onSend` 时，发送使用所在表单，停止始终是独立按钮。运行中有草稿可在前面加 `<TurnOptions onQueue={queue} onSteer={steer}/>`。没有输入框时可用 `<TurnStop kind="turn" onStop={stop} shortcut={false}/>`。宿主负责权限、目标校验、请求和回执，按真实能力选 `turn`、`request`、`wait` 或 `queue`。把停止回调交给 `composerKeyDown`，Esc 暂时另有用途时设置 `shortcut: false`。

自动提交任务时传 `automatic: true`。详情、父任务的子项和无来源参数的列表保留原始触发标记。团队继承发起来源，常驻会话按最近一次派活更新，普通续聊沿用原来源。`origin=manual|automatic|approvals` 返回面向会话列表的 `automatic`，由触发标记、非空父任务编号或 `sub`、`note` 角色共同判断。分类在限量前完成，审批查询跨来源。旧 Hub 若按原始标记分流，客户端合并两路再归类，超出旧限量的记录仍需升级 Hub。列表标记不用于调度或授权。见[会话查找](session-finding.md)。

**会话列表**用 `sessionBranches(rows, catalog)` 从当前可见行和项目范围内的完整列表计算主项、子项与归属。宿主从 `GET /api/tasks?children=1` 取直接子任务摘要，补齐未进入活动列表的子项。旧 Hub 忽略参数时仍可整理已加载的任务。原窗口的可选 `subagents` 仅承载展示摘要。`web/src/packages/preferences` 的 `<SessionDisplay value={preferences} onChange={setPreferences}/>` 依赖 React、lucide-react、局部 CSS 和本机存储。宿主用 `readPreferences(pages)` 读取 `life-agent.preferences.v1`，在查找器传 `picker`，应用 `groupSize` 与 `compactSessions`。手机面板复用 `<SessionDisplayOptions picker value={preferences} onChange={setPreferences}/>`，宿主管理开关、返回和筛选。

**会话摘要**从 `web/src/packages/inbox/activity` 导入 `ActivityContent`。在 `className="activity-item"` 的按钮中传 `<ActivityContent status={badge} title={title} summary={preview} source={source} time={time}/>`。可省略摘要或增加 `trailing` 图标。沿用 React、语言包、lucide-react 和包内样式。宿主提供当前状态和内容，负责打开、整理与本机已读标记，列表和动态互不改写已读状态。

**正文检索**用 Go 标准库包 `pkg/dialog`。调用 `matcher, err := (dialog.Search{Query: term}).Compile()`，验证通过后由 `matcher.Find(text, &hit)` 匹配单条可见消息并截取片段。宿主提供消息类型、角色、权限、分页和导航。`POST /api/tasks/search` 查 Hub 事件，`POST /api/outside/{node}/search` 经可选 `outside_search` 请求在线节点读取已列出的文件。请求体为 `query` 与可选 `before`，下一页传上页 `next`，响应禁止缓存。只新增事件排序索引，不另存正文。旧服务无接口时可回到标题查找，旧节点或离线返回明确失败。

`web/src/packages/session-search` 的 `<DialogueSearch term={term} change={setTerm} useResults={useResults} nodes={nodes} title={title} open={open} back={back} touch={touch}/>` 依赖 React、lucide-react 和局部样式。宿主注入支持取消、重试和错误反馈的查询钩子，绑定别名、电脑列表与原文入口，按需用 `position` 恢复。小刺动作块由 Hub `work.StripActions` 和前端 `packages/topics` 的 `stripActions` 处理。独立验证用 `go test ./pkg/dialog` 和各前端包入口的严格类型检查。

**个人待办**使用标准库包 `pkg/todo`，例如 `c, err := (todo.Change{ID: "a", Title: "提交报销"}).Normalize()`。版本 0 创建，后续提交携带原版本。宿主负责鉴权、去重、版本检查和 SQLite 持久化。创建任务可选传 `personal_id`，在派发前同一事务写入任务及关联，个人完成状态单独维护。

前端从 `web/src/packages/todo` 导入 `Checklist` 和 `Entry`，依赖 React、lucide-react 与包内 CSS。最小用法为 `<Checklist items={items} today="2026-12-18" newID={newID} save={save} delegate={delegate} openChat={openChat} openTask={openTask} />`。宿主提供本地日期、唯一 ID、按截止日期排序的列表、任务状态文案、保存与刷新、委托弹窗及导航。独立验收在 web 下执行 `pnpm exec tsc --strict --noEmit --target ES2020 --module ESNext --moduleResolution bundler --jsx react-jsx --skipLibCheck src/packages/todo/index.tsx`。

**自动记忆和检索**用标准库包 `pkg/memory`。宿主先验证输入来源，`ws := memory.NewWorkspace(node, name, configuredRoot)`，用 `memory.Capture(text, ws, assistant)` 识别直接用户陈述，或在完成验收和独立复核后用 `memory.ReviewedLesson(text, ws)`。`memory.ResponseStyle(text)` 识别独立的格式要求，`memory.StyleAfterQuestion(text)` 识别一个短问题后的同类要求。用 `style, mixed, ok := memory.StyleInTurn(text)` 统一判断含独立风格要求的短请求。只返回固定选项，宿主按个人或已确认的工作区分别执行 7 天 3 个不同话题的策略。回执中可选的 `with_question` 表示本轮还回答了问题，保留保存实际结果的入口。宿主负责持久化、版本校验和事务撤销。使用 `q := memory.PlanFor(text, ws, worker)` 取查询范围，宿主按范围和相关度检索，`q.Context(hits, budget)` 返回提示及所附版本和可选的 `reason`。场景只限制背景，不扩大任何条目的可见范围。手工偏好仅在同批候选中处理可确定的互斥格式。`Hit.Sequence` 为旧版相同毫秒的记录提供次序，`Hit.InPrompt` 标记本轮已明说的内容，仍可遮住旧规则。旧的 `memory.Plan`、`Format` 仍支持只供小刺的检索。前端 `web/src/packages/memory` 的 `MemoryReceipt`、`MemoryContext`、`LearningSwitch`、`PreferenceLink`、`MemoryActivity` 接收宿主数据与操作回调，依赖 React、`@life-agent/language/locale` 和局部样式。`memorySource(source, task)` 只翻译与任务匹配的三种系统来源，保留自定义原文。`web/src/packages/team-dispatch` 的 `dispatchChoice` 只依赖 TypeScript，宿主负责草稿、幂等提交与角色资格，服务端 `pkg/workflow.RosterTarget.Matches` 比较成员快照。

**工具审批**用 `policy := approval.Policy{}.WithDefaults()` 初始化，通过 `policy.Decide(tool, input, workdir)` 取得决定和原因。显式空名单保留为空。只读任务单独调用 `approval.DecideReadOnly(tool, input)`。节点处理人工审批、超时和执行，路径判断仅做词法检查。

**工作流**用 `workflow.Run[Delivery, Trigger]` 保存快照。两个类型参数由宿主提供，不需要附加信息时都可用 `struct{}`。宿主生成唯一任务 ID，先持久化预留结果再派发。`Action` 检查版本与操作，宿主负责鉴权、递增版本、事务和取消实际任务。串行结果用 `Complete` 冻结，并行用 `CompleteBranch` 写入各分支，`Join` 成功后再调用 `Prepare`。

```go
run := workflow.Run[struct{}, struct{}]{
    Steps: []workflow.RunStep{{Step: workflow.Step{Agent: "reviewer", Confirm: true}}},
}
run.Prepare(nextID)
effect, err := run.Action("confirm", run.Revision, nextID)
```

**消息渠道**实现 `channel.Connector` 和宿主侧 `channel.Sink`。用 `status := channel.NewStatus(source, onChange)` 建立状态，再用 `channel.Manage(ctx, source, status, sink, enabled)` 管理启停，退出时调用 `Close()`。轮询渠道可使用 `channel.PollLoop(ctx, status, interval, round)`。平台协议、登录和真实收发由原适配器或插件实现，宿主控制授权和发送时机。

**便签生命周期**由 `note.New` 创建，`AfterTurn` 根据任务回报生成变更，`Decide` 处理验收、返工、转交用户及取消，`Resume` 处理继续执行。`Verified` 区分有完整证据的交付与用户直接关闭。`Patch` 的空指针表示保留原字段，方法不会直接修改便签。

```go
current, err := note.New(note.Draft{
    ID: "page", Title: "分页", Instruction: "给列表分页", DoneWhen: []string{"能翻页"},
})
if err != nil {
    return err
}
patch, changed := current.AfterTurn("idle", "")
```

宿主保留任务和便签之间的关联、锁、权限检查、通知与持久化。回合结束先写督办再保存变更，取消运行中的任务先确认节点已接收停止请求。`Decision.User` 只由已验证的用户操作设置，角色验收传入 `RequireEvidence` 和真实的 `Successful`，返工上限通过 `MaxRework` 传入。`internal/store/notes.go` 保留类型别名和原有 JSON、SQLite 字段。

**agy 终端配置**。标准库入口 `firststart.AgyShell("zsh", executable)` 接收终端和启动器绝对路径，返回可审阅的配置片段。宿主 `lifeagent agy-shell` 只打印，用户选择加载位置。不会修改 PATH 或 agy 安装文件。启动器 `agyterminal.Run(args)` 只为支持的独立交互调用配对。节点复用本轮文件持有者快照调用 `agyterminal.Owner(dir, id, held)`，实际操作由启动器重新核对。见[复验](native-harness.md#agy-打开时能连空闲后只读)。用 `go test ./pkg/firststart ./internal/node/agyterminal ./cmd/lifeagent -run 'TestAgyShell|TestAgyTerminal|TestFirstStartFindsLiveAgy'` 检查。

**原窗口默认值**由共享包 `pkg/firststart` 的 `SourceConfig(root, find)`、`ConfigWithModel` 和 `ProfileWithModel` 共用。宿主加载配置、处理切换 Hub 和扫描。旧项目用 `MatchesProfile` 精确校验，旧纯任务配置通过 `UpgradeProfile(name, current, generated)` 取得保留原可见范围的助手模板。同步核对 `config.example.yaml` 与 `node.example.yaml`，独立节点以已选择的 Hub 为目标。启动配置要通过实际读取器验证发现、历史、直连及分享范围。用 `go test ./internal/config -run TestOutside` 同时覆盖缺省配置和生成的 13 种配置。修改示例需同步检查 `CheckBlank` 对旧版空白包的识别。验证见 [TASK-164](../../tasks/context/TASK-164.md)。

**任务调度**用 `scheduler.NewPool(limit)` 创建共享并发池，零表示无限制。节点主会话独占一个容量为 1 的池，后台使用 `max_concurrent`。新安装模板、独立节点示例和 `firststart.ConfigWithModel`、`firststart.ProfileWithModel` 默认 20。手写 YAML 省略该字段仍不限。调整模板时要核对 `firststart.CheckBlank` 对原版模板的识别和 `firststart.MatchesProfile` 对旧项目的逐字节校验，保留已有配置。排队顺序以 `Reserve` 为准，在启动等待协程之前申请。每张票都要释放，取消等待和重复释放不会多让出名额。

```go
ticket, immediate := pool.Reserve()
defer ticket.Release()
if !immediate {
    if err := ticket.Wait(ctx); err != nil {
        return err
    }
}
```

定时运行使用 `scheduler.NextDeadline(due, now, interval)`，周期必须为正。保留原节奏并跳过错过的周期。工作流有上次定时记录时，`scheduler.AfterRun` 对已完成、失败或取消、仍未结束的运行分别返回 `Start`、`Pause`、`Skip`。宿主负责数据库事务、防重、派发和暂停后的人工恢复。

**执行适配器**从 `pkg/agent` 导入。`agent.Runtime` 的 `Name`、`Detect`、`Run` 统一 CLI 调用及 `agent.Event` 事件。`var runtime agent.Runtime = &agent.Codex{}` 可替换为 `&agent.ClaudeCode{}` 或 `&agent.Agy{}`。执行单轮用 `runtime.Run(ctx, spec, emit)`。实际执行依赖已安装、已登录的对应 CLI。移植时宿主须提供工作目录、权限策略、审批通道和取消上下文，尤其是 Claude Code 的 `Spec.HookCommand`。原生外部会话接管仍由节点负责。

**日常对话**用标准库包 `pkg/dialog` 的 `dialog.Eligible(text)` 初筛，`dialog.Prompt(text, history, memory)` 组装对话，`dialog.Visible(partial)` 隐藏动作块。宿主检查目标与工作状态、限制记忆与历史、保留升级提示并校验结果来源。独立的 `pkg/agent` 通过 `spec.Chat = &agent.Chat{Instructions: identity, Prompt: prompt, Escalate: marker}` 给交互式 Codex 提供可选无工具尝试。仍须设置完整的 `spec.Prompt` 和 `PublishInput`，可传 `Preview` 回调和 `NativeWorkdir` 延迟创建执行目录。前端 `web/src/packages/topics/progress.ts` 的 `turnProgress(events, preview)` 只依赖 TypeScript，宿主提供按序事件、刷新、滚动和最终答案。协议和回退见[小刺](../design-agents.md#36-小刺常驻主会话)。

**目标调度**用 `github.com/yintamaa/life-agent/pkg/goal`，仅依赖 Go 标准库。以下代码在返回 `error` 的函数中完成一次提交。

```go
current, err := goal.New("report", "生成周报", "focus", 12)
if err != nil {
    return err
}
if !current.BeginTurn() {
    return errors.New(current.Reason)
}
return current.Finish(goal.Delivery{Evidence: "周报已生成并核对总数", Lesson: "先按事件 ID 去重，再汇总"})
```

宿主负责串行化、加载和保存状态、执行任务与核验原始证据。每轮执行前调用 `BeginTurn`，未交付时以 `Advance(goal.Progress{...})` 的返回值决定是否立即安排下一轮。等待、暂停或结束时不自动续跑。用 `Control` 暂停、恢复或退出。`team` 和 `compare` 模式下，宿主将已验收的执行和复核记录转换为 `Result`，提交当前版本、复核指向和复核版本。包检查目标归属、复核版本、选中项和比选数量。接入参考 `internal/work/assistant_goal.go`，存储用类型别名兼容原 JSON。

目标派活使用 `route, err := (goal.Policy{Routine: "small", Complex: "large"}).Select("routine", "固定格式核对", false)`。最后一个参数表示独立复核。宿主提供可用模型映射，校验返回值并将 `route.Model` 交给运行时，空值沿用预设。宿主填充 `Assignment` 记录和已确认的 `Result.Lesson`。前端 `web/src/packages/goal` 的 `GoalPanel` 接收 `goal`、实时 `items` 和可选 `openTask` 回调，旧任务移出实时列表后仍能按快照打开。配置与验收边界见[目标模式](../design-agents.md#目标模式)。

**长期角色与临时分工**用 `github.com/yintamaa/life-agent/pkg/roles`，只依赖标准库。宿主筛掉不可用的角色后，用 `roles.Ready(available, limit)` 检查同节点和工作区是否有执行、复核两类成员。每次派活都从原角色生成副本。

```go
worker := roles.Role{ID: "dev", Kind: roles.Worker, Name: "开发", Agent: "local"}
request := roles.Request{Specialty: "分页"}
assigned, err := worker.Assign(request)
```

`assigned` 带临时分工，原角色不变。复核用 `roles.Request{ReviewOf: targetID}`。派活前在宿主锁内执行 `request.CheckCapacity(open, limit, requireReview)`，团队目标的执行任务要留一个复核名额。宿主负责加载最新角色、检查审批和运行环境、核对原任务状态、强制只读及持久化。`pkg/goal` 负责判断目标是否要求复核和验收结果版本，两包不相互引用。

**网页组件**按目录移植，依赖 React、lucide-react 和支持 CSS 导入的 TSX 构建环境。每个包自带样式。宿主用受控参数保存选择，注入控制请求、知识编辑器和任务跳转。听写仅追加草稿。

```tsx
import { GoalPicker } from "./packages/goal";
import { VoiceDraft } from "./packages/voice-draft";

<>
  <GoalPicker mode={mode} choose={setMode} limit={limit} setLimit={setLimit} />
  <VoiceDraft append={appendText} error={showError} />
</>
```

`mode` 初值为 `""`，`limit` 初值为 `12`。`GoalPanel` 不传 `onControl` 时只读。使用 `lessonMarkdown` 可取得复盘文本，无需触发浏览器下载。

聊天大图组件从 `web/src/packages/gallery` 导出。宿主提供非空图片地址列表、起始下标和卸载回调，例如 `<Gallery urls={urls} start={0} close={hidePreview} />`。组件管理原生对话框、缩放、切图和关闭，宿主负责媒体地址和访问权限。

团队列表从 `web/src/packages/roles` 导入 `RoleBoard`，最小调用为 `<RoleBoard title="团队" roles={members} assignments={items} />`。传入的任务按 `roleId` 归组，`open` 回调可选。`AssistantTeam.tsx` 负责从便签转换数据，注入管理链接和起草按钮。

验证运行 `go test ./pkg/... ./internal/work` 和 `cd web && node --test tests/*.test.mjs`。`capabilities.test.mjs` 自动发现 `web/src/packages` 下的各包，分别打包 `index.ts` 或 `index.tsx`，检查产物的模块来源和样式。换宿主时也要在目标环境独立检查类型和构建。

> 2026-12-03 整理，来源：[TASK-002](../../tasks/context/TASK-002.md) 的讨论。

## 1. 后端语言：继续用 Go，不改 Rust

**决策（2026-12-02）**：hub 和 node 继续用 Go。

**实测基线**（2026-12-02，Go 1.27.2，空缓存目录从零编译）：

| 项目 | 数值 |
| --- | --- |
| 后端代码 | 约 1.02 万行（含测试） |
| 直接依赖 | 11 个 |
| 首次完整编译 | 10.7 秒 |
| 编译 + vet + 测试代码全部编完后的缓存 | 235 MB |
| 可执行文件 | 21 MB |

**不改 Rust 的理由**：

- **编译缓存**：本机 Go 缓存膨胀来自所有 Go 项目共用的全局缓存，主要是体量大的其它仓库，不是本项目。Rust 的 `target/` 按项目、按 worktree 各存一份，同等依赖下 debug 产物通常在 GB 级，首次编译以分钟计（经验估算，未实测），缓存问题只会更严重。
- **性能**：hub 是单用户服务，接几个 node 和客户端，只做编排和存储。消息量估计每天几千条，平均每秒不到 1 条（估算，未压测）；耗时大头是 LLM、外部 API 和 node 上的 CLI 进程，换语言改变不了。Rust 的吞吐和内存优势在大规模服务上才划算。
- **成本**：改写要重做全部包和 5 个消息连接器，并逐个确认非官方接入在 Rust 生态的可用性；Agent 子进程、长连接和多源轮询用异步 Rust 写，开发和调试都更慢。
- **“变重”的根源是范围，不是语言**：Persona 本身就是 Go 写的，重在多端原生客户端、Postgres 和每天几百个提交。

**可能的性能点**：`modernc.org/sqlite` 是 C 版 SQLite 自动翻译成的纯 Go 实现，通常比原生慢。微信全文归档变大、搜索变慢时，先优化索引和 FTS 表设计，再考虑换成 `mattn/go-sqlite3`（需要 cgo）。两者都只改存储层。

## 2. 客户端：Android、iOS 和 Web 共用工作台

三端回归使用 [本地测试](task-latency.md#主线交付如何减少重复等待)。移动端在隔离的本机模拟器中用 `scripts/mobile-test.sh` 运行。测试 Hub 仅编入 `mobiletest` 测试程序，只监听回环地址，使用临时库、真实配对和只读工作台，桌面确认、样本任务和模型目录由测试提供。Apple 调试模拟器只能在专属测试环境变量下解析保留码。发布构建和 iPhone 真机不包含该入口。此检查不代替真机、签名发布和真实模型执行。

**决策（2026-12-21，TASK-111）**：手机需要一致的首次配对、设备身份和工作台体验。保留 PWA，同时提供 Android 和 iOS 原生宿主。下表为系统能力边界，实际实现与验证见各端文档。

| 能力 | PWA | 原生 iOS | 原生 Android |
| --- | --- | --- | --- |
| 看消息、任务和审批 | ✅ | ✅ | ✅ |
| [切换工作台](hub-selection.md) | 本站快捷网址，独立登录 | 选择钥匙串中的配对 | 选择 App 私有存储中的配对 |
| 接收提醒 | Web Push，iOS 16.4+ 需添加到主屏幕 | 当前 App 仅前台事件流 | 前台服务和通知权限 |
| 读短信 | ✗ | ✗ | ✅ |
| 读其他 App 的通知 | ✗ | ✗ | ✅ |
| 健康、HomeKit | ✗ | ✅ | 部分 |
| 小组件、锁屏实时活动 | ✗ | ✅ | ✅ |

- **PWA**：现有 `web/` 前端，`web/public/manifest.webmanifest` 与 `web/public/sw.js`，hub 用 Web Push 推送（`internal/push/push.go`）。一套代码覆盖手机和电脑，界面功能都在这里做。
- **Android App**　与电脑共用工作台，原生部分负责首次配对、固定 Hub 身份的网络连接、文件选择、移动审批、可选采集和提醒。Kotlin、WebView、ZXing 和 AndroidX 依赖见 [android.md](../android.md)。
  - 推送不走 FCM：App 用前台服务和 hub 保持 SSE 长连接（`GET /api/device/stream`），hub 的每条提醒同时发给 Web Push 和这条长连接（`internal/push/feed.go`）。
  - 上报走 HTTP 批量接口（`POST /api/device/ingest`），没有复用 node 的 WS 协议：手机通过工作台派活和审批，电脑执行任务，消息 ID 由 hub 按内容计算，重试天然幂等，HTTP 加本地队列就够了。
  - **Android 15 会对第三方 App 隐藏“像验证码”的通知内容**，含“尾号 1234”的银行通知也会被隐藏（模拟器实测）。银行动账以短信为主，通知只作补充。
- **iOS**：Swift、WKWebView、Keychain 和系统扫码，与 Android 共用配对协议和工作台。iOS 不向普通 App 开放其他 App 通知和短信收件箱。系统能力、提醒和安装边界见 [ios.md](../ios.md)。

### 排查手机流量

手机直接看工作台时，Android、iOS 和 Web 会读取页面、[会话进度](session-finding.md#离开会话后如何更新)及用户访问的附件。[执行节点](../design-agents.md#3-架构)负责模型请求和工具下载。若执行电脑连接手机热点，电脑上其他应用联网也会消耗热点流量。工作台的[用量统计](../guide.md#用量统计)展示工具额度和 Token，无法据此换算运营商扣费。

排查时先对齐手机的统计日期、热点时段和执行电脑。区分网络实收、安装包大小、解压大小和本地回环传输，避免重复相加。模拟器验收即使要用干净设备，也可在版本、架构、镜像类型和校验值一致时复用安装包，单独创建测试数据。复核方法见 [TASK-163](../../tasks/context/TASK-163.md)。

### 手机应用更新

仓库更名时，宿主指定不变的公开仓库编号。Android 用 `AppUpdates(repository, certificate, repositoryId, previousName)` 走 GitHub 的编号接口，只认同一所有者的新旧两个仓库名，两个附件必须同时匹配同一名称和版本。旧调用不提供编号仍只认指定名称。iOS 宿主向 `SourceVersion.latest(project:)` 传入按编号构造的 GitHub Contents 地址，包向 GitHub 请求原始工程文件。两端的版本查询都不跟随重定向。下载站使用 Actions 实际仓库名，解析清单时只信任该地址。[迁移验证](../../tasks/context/TASK-165.md)。

[TASK-146](../../tasks/context/TASK-146.md) 的更新入口由本机绘制。配对、WebView 加载和 Hub 授权均不影响本机版本检查。只在点「检查更新」后访问公开源，使用不带 Hub 凭据和 Cookie 的独立客户端。Web 复用手机设置入口和安装指南，不传入 APK 地址或发起安装。

- Android 的 [mobile 包](../../android/app/src/main/java/io/github/yintamaa/lifeagent/mobile/AppUpdates.kt) 依赖 Kotlin、`org.json` 和已有 OkHttp。用 `val policy = AppUpdates(repository, certificate)` 注入仓库名和证书 SHA-256，`val source = ReleaseDownloads(policy)` 后在工作线程调用 `source.latest()`。用 `policy.status(release, installed)` 判断，只有 `AVAILABLE` 才读 `source.update(release, installed)`。用户确认后 `source.download(update, output, progress)` 边写边核对长度和摘要。宿主提供本机与归档包信息、调用 `update.matches(archive)`、管理私有缓存和取消，在 `PackageInstaller` 写入前再次通过 `update.copyVerified(input, output)` 核验。宿主决定何时请求安装授权和展示系统确认。版本来自正式 Android Release 与 `android.json`，缺字段、签名不同或非递增版本均不能安装。
- iOS 的 [LifeCore](../../ios/Sources/LifeCore/SourceVersion.swift) 仅依赖 Foundation。通过 `try await SourceVersion.latest(project: url)` 读取公开主线工程中唯一应用目标的 Release 配置，与 `try SourceVersion(version, build: build)` 比较。宿主提供固定 HTTPS 工程地址，读取 Bundle 并说明 Xcode 更新方式。版本字段不表示已经发布可安装包。

## 3. 轻量约束

新增外部服务、直接依赖或客户端前，对照以下约束；要突破时先写明理由：

- **部署**：hub 保持单个二进制加 SQLite，不引入 Postgres、消息队列等外部服务。
- **客户端**：遵循 [三端同步约束](../../AGENTS.md)。业务界面集中在 Web，移动端只做必要的系统集成，Android 与 iOS 同步维护。
- **职责**：hub 只做编排和存储，执行留在 node（见 [design-agents.md](../design-agents.md) 第 2 节）。
- **依赖**：新增直接依赖要写理由，同一类功能只保留一个库。
- **二维码**：使用 `github.com/skip2/go-qrcode` 在宿主本地生成 PNG，避免将登录内容提交给第三方服务，也无需引入前端二维码库。
- **规模**：定期对照第 1 节的基线（行数、依赖数、冷编译时间、缓存大小），明显变大时回头审视。

## 节点配对

[TASK-160](../../tasks/context/TASK-160.md) 的手机工作台在 React 挂载前调用 `web/src/packages/phone` 的 `resetPhoneMenuOnLoad()`。同一台 Hub 重新配对时，WebView 可能保留「更多」的历史状态，原生端却已清掉上一页。仅在已配对手机重新载入带此状态的文档时丢弃这条临时状态，保留当前网址。普通浏览器和同一文档内从手机设置返回的路径不变。

[TASK-162](../../tasks/context/TASK-162.md) 的 `web/src/packages/desk` 依赖 React、lucide-react 和语言包。传入 `<ConnectionNotice message={text} settings={url} checking={busy} retry={read}/>`，宿主预留顶部空间并限制只重试读取。浏览器包 `web/src/packages/phone` 的 `syncPhoneConnection(offline)` 只向声明 `LifeAgentRecovery/1` 的配对主框架发送状态。返回 false 时沿用网页提示与 `phoneSettings()`。原生宿主独立提供打开页面前的恢复入口，状态消息不触发导航、选路或授权。Android 的 `mobile.LinkReport` 与 Swift 的 `LifeCore.LinkReport` 只对已核验的同一 Hub 调整优先级。宿主保留临时选择、重建事件订阅、显示实际使用线路。新配对和客户端进程重开恢复默认顺序。

同一工作台用无外部依赖的 `web/src/packages/session-sync` 创建一个 `const recovery = createReadRecovery()`。只为读取失败且还在显示的编辑器调用 `const stop = recovery.watch(read)`，离开或恢复后调用 `stop()`。宿主按实际计数请求结果调用 `recovery.report(ok)`，连续失败后的首次成功触发补读。不订阅提交、审批或发送操作。

独立包 `github.com/yintamaa/life-agent/pkg/pairing` 只用 Go 标准库。首次用 `seed := pairing.NewSeed()` 创建设备身份，宿主私密保存并在重启时复用。调用 `id, err := pairing.FromSeed(seed)`，检查错误后用 `ch, err := id.Connect(ctx, conn, server, pin)` 建立双向 TLS 1.3。宿主提供有超时的 `net.Conn`，处理错误并关闭连接。第一次没有 pin 时只能进入待核对流程。双方通过独立可信页面交叉核对 `ch.Verify` 的前后六位，核对成功才允许信任 `ch.Peer`。后续节点固定 Hub 身份，Hub 按客户端证书指纹和节点名核对授权。宿主实现过期、撤销、原子存储与重连。

`internal/pairlink` 复用项目现有 WebSocket 依赖。宿主在回环地址提供页面和受保护的同源管理接口。跨内网且没有直达地址时需要公共会合点，可选的 `lifeagent relay` 子命令使用同一个二进制，无额外存储服务。见[节点配对与中继](../pairing.md)。

[TASK-136](../../tasks/context/TASK-136.md) 在同一包提供 `Routes`、`MultiInvite.QR()`、`CheckRoutes(ctx, routes, probe)` 与 `Preferred(checks)`。宿主设截止时间，并行执行只读、核实对端身份的探测。局域网、Tailscale、中继按此顺序选择。明确撤销后不换路绕过。节点在已认证的 `probe` 中获得地址，手机在固定 Hub 公钥并出示凭据后用 `GET /link/routes` 读取。常规浏览器的 `GET /api/device/info` 只带公开状态摘要。版本 1 二维码与 12 位码仍可直连。版本 2 使用 `life-agent:pair:2:` 和无填充的 Base64URL JSON，字段为 `Code`、`Pin`、`LAN`、`Tailscale`、`Relay`，不带注册密钥、永久码和设备凭据。

[TASK-143](../../tasks/context/TASK-143.md) 增加跨网邀请。Go 入口 `pairing.RelayInvite{Code: code, Pin: phonePin, Node: nodeID, Relay: origin}.QR()`，读取用 `pairing.ParseRelayInvite(text)`。协议前缀 `life-agent:pair:3:` 后是无填充的 URL 安全 Base64，负载为四个字符串。9 位码是限时路由，两个指纹分别绑定手机和电脑的既有身份。Kotlin 和 Swift 的 `Invite` 同时支持扫码与粘贴。二维码不携带长期匹配码、私网地址、授权或注册密钥。原有直连二维码和已保存身份按原协议恢复。

`pairing.DefaultRelay()` 只读取构建时的 `pkg/pairing/default-relay.txt`。Android 在 Gradle 校验后注入 BuildConfig，iOS 从同一资源读取。Go 宿主可用 `LIFEAGENT_DEFAULT_RELAY` 覆盖待选服务。读取和选择线路不代表启用。电脑点击启用时提交 `Op=relay`、`UseDefault=true` 和界面显示的精确地址。宿主验证匹配并持久化，明确停用后清除。跨网发码提交 `Op=invite` 和 `Relay=true`，`Network.Ready` 表示往返自测和两个临时路由均已就绪。`pkg/pairpanel.Page(routes)` 只渲染页面，宿主提供本机权限控制、邀请期限和接入状态。

`pairlink.ManagedRelay()` 和 `pairlink.Relay(secret)` 是互斥的服务模式。前者用 `Identity.Register` 和 `Registration.Owner` 验证与本次挑战、路由绑定的登记响应，后者保留密钥登记。外层使用已有 WebSocket 包，Go 协议包仍仅依赖标准库。代理、来源限流、部署容量和运行时授权属于宿主，见[部署说明](../../deploy/relay/README.md#提供默认中继)。仅有登记成功时不能承诺手机可达。先做完整手机 TLS 回环自测，再在真实手机网络上验证。

手机手输 9 位匹配码时用 `pairing.PhoneRoute(code)` 查找手机配对通道，首次核对请求取得身份后，查询、取消和工作台连接都改用已固定的手机服务公钥指纹。中继在登记和会合后只转发二进制帧。手机侧桥接仅绑定临时回环地址，系统 HTTPS 客户端核验隧道内的 Hub 证书与指纹，外层 WSS 验证中继域名。Hub 只在用户开启的私网接口接收连接，自动添加 Tailscale 时需核实本机客户端或接口，不能仅凭共享地址段判断。macOS 上只给探测子进程传入 [`TAILSCALE_BE_CLI=1`](https://tailscale.com/docs/reference/tailscale-cli?tab=macos)，使没有终端的后台进程也能调用内置命令行。旧配置保留单接口，前往「设备配对」启用其他直连。参见[配对与恢复](../pairing.md)。

[跨网发现](../pairing.md#在-tailscale-上发现另一台电脑)沿用标准库包 `pkg/pairing`。宿主取得系统客户端状态，调用 `account, peers := pairing.TailscaleAudience(statusJSON, localIPv4, expected)`。启用直连且本机未隐藏时自动发现。默认传零，旧配置已有账号限制时传原值。宿主仅在内存保留核实的账号，账号变化后更换标记并清除旧申请。认证过期、共享或带标签设备不发布。Hub 向同账号个人设备发送 `candidate.PersonalDatagram(pin, name)`。普通局域网、跨账号及中继仍需原邀请和核对。

[同账号配对](../../internal/pairlink/personal.go)由宿主从实际直连套接字取两端地址，用本机 [Tailscale CLI](https://tailscale.com/docs/reference/tailscale-cli#whois) 的 status 与 whois JSON 调用 `device, ok := pairing.TailscaleIdentity(status, whois, local, remote)`。同时核对个人账号、节点标识、公钥和精确地址。名称、客户端提交的字段、代理头和地址段都不能替代身份。Node 校验外层证书摘要后，通过原双向 TLS 请求 `personal`。Hub 核实可见性、当前标记、来源和账号。首次同账号连接只在发起端确认，无审批开关。Node 收到 `Automatic` 后复核对端并探测已固定的 Hub，通过才保存。手机固定公告公钥，沿用 `pending → check → approved`，首次查询须经同一私网来源复核，之后用设备凭据读回工作台。响应的 `Automatic` 只控制提示和首次查询时机，旧客户端仍可查询。手机号、账号和凭据不进入公告。免输码无法打开管理权限或自动切换接单。测试用 `go test -race ./pkg/pairing ./internal/pairlink ./pkg/pairpanel`、`web/tests/nearby.test.mjs` 和两端 Nearby 用例。

[撤销记录](../../pkg/pairing/personal_access.go)复用标准库包 `pairing.PersonalAccess`。宿主在验证身份和直连后调用 `access.Allows(id, device)`，配对与撤销用 `access.Paired(id, device)`、`access.Revoke(id)` 返回新值，与设备授权一起原子保存。凭据和两台设备间的身份摘要只在本机用于识别已撤销设备。旧记录没有摘要时仅能匹配原凭据。撤销后需人工允许才能恢复，普通配对码、中继及各工具自身审批不变。

本机 Hub 用 `pairlink.LocalNodePanel` 包装回环受限的 Node 代理，给旧驻留进程的候选补充展示信息。默认没有旧版免输码能力。仅 macOS 允许在用户私有目录 `~/Library/Application Support/Moki/personal-pair` 预装指定设备的旧版迁移适配器。宿主核对文件归属、权限和固定摘要，拒绝不唯一、已保存或过期的候选。适配器须经预先信任的连接独立核验两端和原有请求，按旧协议核对双方数字，不输出邀请或身份信息。禁用时移走该私有目录并热更新 Hub，已有配对可在「已配对设备」撤销。

电脑配对页的 `View.ShortID` 取该端证书指纹前 10 个十六进制字符，便于用户对照同名目标。授权和切换仍使用完整身份，九位匹配码只用于首次找路。两个 Hub 可使用同一中继地址。切换前先探测已授权的目标，探测失败时保留当前连接。中继可部署在支持 WebSocket 的 HTTPS 隧道后，仅转发 `/link/wait` 和 `/link/join`。公网试用范围见 [TASK-109](../../tasks/context/TASK-109.md)。

可选的 [Linux 中继部署](../../deploy/relay/README.md) 使用独立的 systemd 服务和 Caddy。中继只监听回环，代理绑定指定网卡，用 TLS-ALPN-01 在 TCP 443 验证域名。检查端口占用要看具体绑定地址，已有程序监听回环时仍可在另一网卡绑定同一端口。云平台地址转换、DNS 指向和入站规则由宿主负责。隔离网络中的测试 CA 可验证签发流程和证书复用，正式域名仍需从外网验证。

### 三端会话与消息（TASK-111、TASK-150）

- `pkg/reasoning` 仅依赖标准库。`reasoning.Levels(runtime)` 提供各工具允许的档位，`reasoning.Valid(runtime, value)` 校验输入。宿主负责持久化 `reasoning.Defaults`、核对节点与模型能力、提交时记录档位。用 `go test ./pkg/reasoning` 单独验证。
- 配置表单的 `configedit.Field{Kind: "choice", Options: values}` 对应 `web/src/packages/preferences` 的下拉选择。宿主提供 `optionLabel` 和带权限、版本的读写。思考等级菜单接收 `catalog.workspace_effort` 和可选 `settingsHref`，仅在与模型兼容时标注工作台默认。详见 [TASK-138](../../tasks/context/TASK-138.md)。
- `web/src/packages/model-picker` 依赖 React、lucide-react 和包内样式。最短调用为 `<ModelPicker catalog={catalog} value={model} onChange={setModel}/>` 和 `<EffortPicker catalog={catalog} model={model} value={effort} onChange={setEffort}/>`。`ChoiceMenu` 处理桌面浮层、手机底部面板、焦点、搜索和取消。受控手填框用 `ModelMenu`，原窗口用 `EffortMenu` 的 `pending` 模式。宿主负责取得目录、按目标隔离草稿、切换模型时复核档位、提交和保存回执。普通会话在 `tasks.effort` 保存覆盖值，续聊省略时沿用、空串时恢复默认。小刺沿用每轮选择。远端节点通过 `model_catalog` 声明并提供目录。
- `internal/node/persona` 只依赖 Go 标准库。宿主在已连接、授权的原线程上读取 `model/list` 和 `thread/read`，核实模型、等级、租约和轮次后调用 `Call.SetEffort(ctx, id, turn, scope, level)`。后续设置回读校验，本轮设置只接受 applied，拒绝后不走另一路径。
- 排查会话等待时，先区分普通会话的 `Node.Models` 目录、原窗口读取和「应用」。[TASK-122](../../tasks/context/TASK-122.md) 定位到节点在进程探测期间拿着读请求也需要的锁。[TASK-124](../../tasks/context/TASK-124.md) 将发现串行化放在 `scanMu`，用 `mu` 保护已发布的路径表和连接。不要让扫描目录、调用 `lsof`、更新历史索引或释放旧订阅占用读请求的锁。Codex 原窗口连接和改档只复核本机已发现的目标，持锁进程、记录、租约、模型和轮次须与操作匹配。性能复验分开测扫描期间的历史读取、查连接、目标核验、原生回执和面板回读。
- `web/src/packages/inbox/channels.tsx` 依赖 React、lucide-react、`@life-agent/language/locale` 和包内样式。渠道与插件均读取成功后调用 `channelGroups(sources, connections)`，按来源 ID 去重，分出已配置、仅本地历史和缺少飞书。宿主提供 `/api/sources?counts=1` 的统计、管理权限、重试与显式登录。用 `<FeishuRecovery icon={icon}/>` 展示说明，`history` 标记只剩本地记录。插件继续负责账号、扫码与归档。未配置不会自动启动插件。
- `web/src/packages/inbox/activity.tsx` 依赖 React、lucide-react、`@life-agent/language/locale` 和局部样式。在查找会话中使用，消息页不接收任务数据。宿主给 `ActivityInbox` 提供 items、state、onOpen、onRefresh、onCreate，输入由 `lib/workMessages.ts` 从任务及在线会话映射。本机已读只记录标识、类型和时间，不同步为外部已读或关闭审批。
- `ios/Sources/LifeCore` 是独立 Swift 包，使用 Foundation、Security、Network 和 CryptoKit。`HubClient.refresh()` 供前台、网络变化和系统后台刷新复用。配对及原生宿主职责见 [iOS](../ios.md)。私网 TLS 叶证书 180 天，在 90 天后首个握手换证，保留原公钥。Apple 系统实际拒绝旧十年期证书。
- [TASK-162](../../tasks/context/TASK-162.md) 的 iOS 宿主用 `try await client.events("/api/device/stream", since: lastNotice) { event in … }` 接收前台提醒，工作台变更使用 `/api/events`。宿主分别保存进度并在换网时重新订阅。LifeCore 为 [异步字节流](https://developer.apple.com/documentation/foundation/urlsession/bytes%28for%3Adelegate%3A%29) 显式传入同一端点的 `HubTrust`。用新连接验证这两条路径，已有的读取连接可掩盖订阅没有收到身份校验回调的问题。保持[服务端身份校验](https://developer.apple.com/documentation/Foundation/performing-manual-server-trust-authentication)和配对公钥约束，身份不符和设备授权失效分别处理。

### Hub 配对码和移动工作台（TASK-108、111）

- `pkg/pairing` 使用 Go 标准库。用 `pairing.Invite(addrPort, pairing.Code())` 生成 12 位配对码，`pairing.ParseInvite(input)` 解析。仅支持私网 IPv4 或 100.64.0.0/10 及 32160–32191 端口。邀请不是访问凭证。宿主选择网络、建立加密监听、限制请求频率、设置 3 分钟单次邀请和 2 分钟核对期限。没有授权设备和有效邀请时关闭监听。节点在此通道里继续用前述双向身份校验。独立节点和内置节点各自保存选择，切换前检查并阻止并发接单。
- [附近发现](../pairing.md#发现可加入的-hub)复用 `pkg/pairing` 的 `NewBeacon`、`Candidate`、`NearbyList.Observe`、`Live` 和 `Nearby.DirectCode`。宿主随已启用的局域网监听公告 `_moki-hub._tcp`，TXT 仅附用户主动设置的公开名称，默认不附系统设备名。Tailscale 兼容 `MOKI1 <id> <port>`，定向扩展 `MOKI2 <id> <port> <SPKI SHA-256> <name>` 仅同账号个人设备可见时发送。接收端始终按来源地址构造候选。新旧消息同时到达不重复，旧消息不能清除或续期新摘要。标记和本机备注只帮助识别，不授予权限。隐藏本机保留已有授权。验证见 [TASK-160](../../tasks/context/TASK-160.md)。
- `android/app/src/main/java/io/github/yintamaa/lifeagent/mobile/Invite.kt` 和 `Routes.kt` 使用 Kotlin、JDK 与 Android 自带的 org.json。用 `Invite.parse(text, qr, relay)` 解析并以 `LinkReport.probe(routes, check)` 检测，宿主负责凭据、持久化和前台服务。Android 8 没有平台 WebSocket 客户端，`RelayBridge` 使用 OkHttp 4.12.0 传输密文，业务请求继续用原生 HTTPS。调用 `Invite.parse(text, qr)`，失效格式返回 null。二维码还带有 Hub 公钥指纹。首次配对只提交手机随机凭证的摘要。手机通过 `Invite.digits(pin, device, challenge)` 生成 8 位确认数字，电脑用 `pairing.PhoneDigits` 复核。核对后手机才向已固定公钥的 Hub 出示凭证。两端有相同的互操作测试向量。私网 HTTPS 的自签证书包含非空签发者名称和所选 IP。标准 Java 17 会在应用核对公钥前拒绝空签发者。重启时继续使用原公钥，更新证书元数据不要求手机重新配对。
- 同一 Kotlin 包的 `ConnectionIssue.fromResponse(code, previous)` 选择恢复动作，只依赖标准库。明确 401 后仅提供重新配对。暂时离线允许重试或在换网后配对。系统 WebView 缺少消息能力时由宿主传入 WEBVIEW 引导更新，新的加载清空上一次错误。界面和重试入口归 Android 宿主。
- 同包 `ReminderCheck.next(app, approvals, tasks, target)` 只依赖 Kotlin 标准库。宿主读取通知总开关、审批与任务频道和当前工作台的连接。断线用 null，只有全设备测试的旧版本用空串。新版从 `hello` 获取当前连接的临时标识，服务端由 `internal/push.Feed.SubscribeDevice` 和 `TestDevice` 管理。不持久化、不用于认证。宿主将请求的回执和 Android 通知栏当前提醒的编号传给 `ReminderCheck.received(expected, posted)`。在线人数和请求成功都不能证明本机已显示提醒。测试见 `ReminderCheckTest.kt`。
- `web/src/packages/desk` 依赖 React 和 lucide-react。用 `<Overview meta={date} title={summary} mascot={icon}>{actions}</Overview>` 渲染问候。卡片内的插图和标题换行由包内 CSS 控制，宿主提供内容、操作、主题和页面列宽。远程浏览器用 `<HubConnections read={readConnections}/>` 显示 Hub 自测，宿主提供只读摘要。本机用 `<PairingURL.Provider value={href}><DeskActions/></PairingURL.Provider>` 共享入口。宿主确认顶层浏览器的 `GET /api/device/info` 返回 `pairing: true`，排除 Android、iOS 和已配对的手机后，才传入 `#/settings?section=pairing`。标题栏、目录和接入指南都使用设置详情的返回路径。`&node=1` 切换到本机节点，替换当前历史记录。草稿和滚动位置留在工作台。管理页和接口仍由 `LocalPanel` 校验本机来源，独立页禁止嵌入。`todo` 的 `Checklist` 默认显示标题，宿主另有页头时支持 `showTitle={false}`。未提供本机链接时，`onboarding` 只说明从哪里进入。
- `web/src/packages/phone` 只使用浏览器标准 API。宿主通过 `request(path, init)` 调用。浏览器沿用 fetch，配对的 Android WebView 在按 Hub 隔离的来源中通过原生客户端请求资源和事件流。写操作使用 AndroidX WebKit 1.12.1 的 WebMessageListener，只接受指定来源的主框架和指定 API。宿主负责 TLS、公钥核对、按手机授权、避免凭证进入页面、重连和撤销。更新 Android System WebView 后再重试缺少该能力的设备。不得跳过 WebView 证书错误。
- iOS 的 `LifeCore` 通过 `HubClient.events` 分别订阅工作台变更和前台提醒。WKWebView 的主框架请求由同一 phone 包转给原生端，变更由 `lifeagent:changed` 通知页面重新读取，资源通过隔离的 `lifehub` 来源加载。Apple 的 `AsyncBytes.lines` 会跳过空行，不能直接用来区分 SSE 事件。需要保留空行、跨包的 CRLF 和多字节字符。用过期事件编号重连时要验证实际收到 `changed`，收到 `hello` 后再验前台提醒。
- 模拟器与桌面验证步骤见 [TASK-108](../../tasks/context/TASK-108.md)。二维码的公开下载入口与本机配对入口分开。旧版已保存的直接连接仍由原授权机制处理。

### 手机标题、键盘与本机草稿（TASK-137）

- `web/src/packages/composer/drafts.ts` 只依赖 TypeScript 标准环境。用 `const book = createDrafts({ storage, namespace })`，以 `const old = book.read(key)` 读快照，用 `book.replace(key, old, { text, fields })` 写新版本，成功回执调用 `book.clear(key, submitted)`。旧回执不能删除重新输入的同一句话。未传存储时只保存在内存，提供存储时仅恢复最近 24 小时的文字和经宿主挑选的字段。读写受限时仍可编辑，宿主订阅 `book.limited` 提醒刷新风险。
- 宿主按会话、入口和工作区隔离草稿，重新核对目标和可用工具。新建首次发送沿用已有幂等接口。恢复未知回执只供人核对和手动重试。不要持久化自动发送、审批、外部消息回复、文件或临时控制权。运行时无专用缓存分支。
- `web/src/packages/phone` 只依赖浏览器 API。宿主调用 `draftStorage(namespace, revision)`。浏览器使用 sessionStorage，已配对新版手机按 Hub 来源和配对代次使用 localStorage。代次由原生宿主提供，不能用设备令牌。工作台挂载后用 `useEffect(syncPhoneAppearance, [])` 和 `useEffect(fitKeyboard, [])` 同步系统栏与键盘高度，卸载即停止。原生宿主只响应受信主框架里用户点击的固定本机链接。未收到菜单就绪信号时保留原生入口。
- 在 web 目录运行 `node --experimental-strip-types --test tests/drafts.test.mjs tests/phone.test.mjs`。手机再实测返回、页面重建、断线和切换配对。

### 设备管理页与设置目录

2026-12-23 按 [TASK-159](../../tasks/context/TASK-159.md) 核对。`pkg/pairpanel` 共用 `panel.html`、`panel.css` 和 `panel.js`，无外部运行依赖。独立 Node 和旧书签通过 Go 标准库入口 `pairpanel.Page(pairpanel.Routes{API: "/api/pairing"})` 渲染，宿主可另传导航与下载地址。工作台在 `PairingSettings` 将包内静态模板和样式放入 ShadowRoot，调用 `mountPairPanel(root, routes)`。宿主提供两个本机接口、角色、语言、下载链接和导航回调。切换语言用 `setLanguage`，离开详情用 `dispose()` 取消读取、轮询和事件监听。查看配对不会生成邀请。宿主 `internal/pairlink/state.go` 提供 View 与 Action 接口、禁止缓存和内容安全策略。独立验证与本页开头相同。

工作台从 `web/src/packages/preferences` 导入 `SettingsDirectory`、`useConfigEditor` 和 `ConfigForm`，依赖 React、lucide-react 和包内 CSS。目录的最小调用为 `<SettingsDirectory categories={categories} query={query} setQuery={setQuery} open={open}/>`。宿主提供可见项目、检索词和导航。规则编辑可单独用 `<ConfigForm groups={groups} load={load} save={save}/>`。要保留切页草稿，在宿主外层调用 `const editor = useConfigEditor({load, save, active, authorized})`，每个子页只传 `<ConfigForm groups={[group]} editor={editor}/>`。读取和写入函数保持稳定引用。草稿按组提交，撤权时传入 `authorized: false` 清空。宿主负责校验权限、版本和字段，发布实际配置与生效范围。

`web/src/packages/onboarding` 的 `useConnectionStatus(probes, enabled)` 汇总工具和渠道状态，详情用 `<Setup embedded selected={id} probes={probes} links={links}/>`，导航由宿主提供。核对独立包可在 web 下对两个入口分别执行 `pnpm exec tsc --noEmit --strict --target ES2020 --module ESNext --moduleResolution bundler --jsx react-jsx --skipLibCheck src/packages/preferences/index.tsx`，另一个入口为 `src/packages/onboarding/index.tsx`。

### Android 扫码与更新（TASK-104）
用户要求在原生入口扫码连接。采用 JourneyApps ZXing Embedded 4.3.0 和它的 AndroidX 依赖，复用取景、对焦、相机生命周期和本地二维码解码，不依赖 Play 服务，不上传照片。Hub 复用已有 go-qrcode。仅在手机主动检查时访问公开 GitHub Releases，下载和安装交给浏览器及系统。其余工作台继续复用 WebView。
ZXing 的取景 Activity 在运行时需要 AndroidX Core 的 ContextCompat，模拟器启动相机时验证该依赖不能省略。

### Android 公开下载页（TASK-104）

公开仓库使用 GitHub Pages 只发布生成的静态下载页，解决电脑端到手机端的安装交接。构建时用 GitHub Releases 的公开元数据和已签名附件，不公开 Hub、配置或工作树。页面不需要令牌、数据库或第三方脚本。版本选择、来源与校验规则放在独立 Python 标准库包，发版后由 GitHub Actions 刷新。

调用 `site/downloads.catalogue(releases, repository, certificate, fetch)`，fetch 接收地址和字节上限并返回字节串。宿主 `python3 site/build.py OUTPUT` 负责网络和静态文件，`python3 -m unittest discover -s site` 测试版本及附件。安装包由 GitHub 直供，Android APK 工作流成功后触发 Downloads。失败保留上一版，可从 Actions 手动重跑。二维码固定指向公开下载页，工作台的连接码另行生成。页面复用项目内小刺像素图。

## 结构化正文的集成与验证（TASK-112）

工作台保留 `web/src/lib/md.tsx` 作为导出入口。移植时复制 `web/src/packages/richtext` 即可。在消息列表中用 `<Md text={text} links={prefs.links} cards={prefs.cards} fallback={plainBody}/>` 保留原先的普通消息与媒体处理。不给 `fallback` 时按 Markdown 解析。小刺历史通过 `TopicHistory` 可选的 `renderLine` 回调交给宿主渲染，原调用方式不变。

飞书卡片使用同包的 `<CalendarCard text={text} fallback={card}/>`，传入相同的 `links` 与 `cards` 选项。没有日程数据时交回原卡片处理，避免把操作字段作为正文。列表、搜索和引用标签用 `richPreview(text) ?? text` 提取图名、列名或日程摘要。配图和比较表前的简短说明随摘要显示，截断的图片地址无需补全。工作台动态把可读文字放在可选字段 `preview`，保留原 `summary` 供检索。

独立检查在 web 目录运行 `pnpm exec tsc --strict --noEmit --target ES2020 --module ESNext --moduleResolution bundler --jsx react-jsx --skipLibCheck src/packages/richtext/index.tsx`。集成测试为 `node --experimental-strip-types --test tests/richtext.test.mjs`。只读摘要协议见[插件说明](../extensions.md)。

## 开发存储

项目和大体积测试环境优先外置。按设备、系统和架构分开构建缓存与可写测试数据，跨机器只复用兼容的项目文件。Codex 运行环境、包管理器、Go 模块和日常依赖默认保留在本机，确保外置盘离线时仍能在本地项目工作。

macOS 远程登录成功但通过 SSH 读取外置盘报 `Operation not permitted` 时，用同一个登录用户对比本地与 SSH 实际读写。检查[远程登录](https://support.apple.com/zh-cn/guide/mac-help/mchlp1066/mac)的「允许远程用户对磁盘进行完全访问」。该设置影响已有远程登录用户且范围包含其他受保护目录，不能靠更改仓库文件模式解决。

Windows 选择目标卷时用 PowerShell 的 `Get-Volume` 核对卷标、盘符、文件系统与剩余空间，在实际运行账户下试写。为新部署分别确认程序、测试实例数据、虚拟磁盘和输出的实际落点。若挂载盘不兼容或工具要求系统盘，记录限制，保留可迁移的大文件在可用外置卷。不要为了复用磁盘格式化已有卷或改变权限。

Go 可在构建入口按次选择 `GOCACHE`。外置盘缺失时保留本机默认值，避免把外置路径写死到全局 Go 配置。用 `go env GOCACHE GOMODCACHE` 核对编译缓存和依赖目录，分别在有盘、缺盘、重新挂载时从本地项目构建。直接调用 SDK 的工具可能绕过命令行入口，应单独核对。
