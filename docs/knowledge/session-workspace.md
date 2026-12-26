# 新建会话时，让用户看清 Agent 在哪里工作

## 已接入的选择和授权

2026-12-27 · [TASK-183](../../tasks/context/TASK-183.md)、[TASK-182](../../tasks/context/TASK-182.md) 和 [TASK-166](../../tasks/context/TASK-166.md)。[使用步骤](../guide.md#新建会话选择工作区)。普通新建和指定工具入口共用上次的工作区。临时自定义派发只预选唯一目标，不读取或改变新会话偏好。

- 已有草稿的目标优先。新建空白会话时，先在在线且已生效的项目中按电脑、项目名、目录、执行方式匹配上次选择。没有匹配时，优先取能运行指定工具的第一项，未指定工具则优先能运行任一工具的项目。都没有工具时仍可选择项目和启用工具。上次项目失效且替代项目可发送时，提示核对当前工作区。侧栏历史、同名目录和待重启记录都不能提供授权。
- 从空列表等到第一批可用项目后才预选。选定后刷新、掉线或同名项目换目录都不改派，原项目恢复前需手动重选。旧草稿只比对已有字段。手动改选即记住，首发创建成功也会记住使用的项目。迟到的回执不覆盖此后改选的项目。
- Web 按工作台来源在本机保存一项 `life-agent.last-workspace.v1`，配对手机复用草稿的配对版本隔离。存储受限时仅本页记住。偏好中没有消息、工具授权或凭据。已点名的工具和草稿中的模型、思考等级仍走原有规则。

新建会话由 [new-session.css](../../web/src/components/new-session.css) 按输入区可用宽度排版。工作区、运行工具、模型和思考等级共享一排，右侧留出发送键。窄屏优先显示选中值，点开菜单核对完整项目、电脑、目录、执行方式和默认来源。模型读取中保持行高，自定义 ID、错误和重试另留空间。下方原调研的双排草图仅作历史对照。

- 节点由 Hub 确认本机或已配对身份，能力随 `GET /api/nodes` 的 `project_access` 返回。状态 `ready` 表示可用，`update` 表示旧节点，`disabled` 表示未开放，`pair` 表示连接需要配对，`restricted` 表示当前设备权限不够。网页端要登录且同源，手机要有管理授权。`POST /api/nodes/projects` 带 `X-Lifeagent-Admin: 1`，`node` 指定电脑，`action` 为 `browse`、`bind`、`create`。从空路径列出位置，沿返回的 `path` 逐层浏览。有 `next` 时用 `after` 翻页。绑定和创建用路径、名称、执行方式，返回更新后的节点。停止等待时不会自动重发。选工具经 `POST /api/nodes/tools` 验证项目与命令身份，不修改原生审批和全局配置。
- [工作区包](../../pkg/workspace/folders.go) 只依赖标准库。构造 `workspace.Folders{Roots: roots, Protected: state}`，调用 `Browse(ctx, path, after)`、`Check(path)` 和 `Create(ctx, parent, name)`。宿主提供已经解析的绝对目录和保护范围，控制谁能调用及如何保存。单层创建不覆盖，不列文件或隐藏目录，不跟随子目录链接。单包验证 `go test ./pkg/workspace`，配对联调 `go test ./internal/pairlink -run TestPairedProjectsAcrossClients`。
- [节点](../../internal/node/projects.go) 默认提供当前工作台数据目录下的 `projects` 专用位置及配置中按原目录开放的工作区。`project_folders.roots` 替代默认的原目录列表，`disabled: true` 关闭浏览及相关登记。独立节点用顶层配置，内置节点在 `node` 下设置，完整重启生效。配对连接沿用 `hubs/<身份>` 隔离目录，工具授权和新增项目各自保存。工作台浏览登记在 `runtime-access/workspaces.db` 的 `project_workspaces` 表，与旧版可见的 `local_workspaces` 分开，执行前重新校验。目录边界不限制原生工具的进程权限。
- 执行电脑连入、离线、重连和能力变化都通过 Hub 的 `nodes` 事件更新。在已打开的「新建会话」和设置中，`watchNodes` 复用工作台订阅。保留原选择和草稿，原目标恢复后按电脑、项目、路径和执行方式复核。iOS 合并原生通知。Android WebView 在已连接时也可能延迟交付事件，因此这些页面在前台每 5 秒复查一次，隐藏、读请求未返回或组件已退出时不追加检查。
- 前端 [workspace-picker](../../web/src/packages/workspace-picker/index.tsx) 用 React、lucide-react、语言包和局部 CSS。`workspaceChoices(nodes)` 仅生成项目列表，电脑选择另用完整的 `nodes`。宿主传入 `WorkspacePicker` 的菜单、对话框及 `FolderActions`，或在设置用 `WorkspaceSetup`。读请求随切换取消，写入完成才通知宿主。工具选择器根据 `choose_tool` 和当前工作区对应的键提供按项目启用，`project_tools` 控制停用。选择与实际发送分开，草稿保留原文。
- 原生选择文件夹和手动输入绝对路径仍只从本机工作台调用 `POST /api/nodes/workspaces`。macOS 的 `pick` 由系统选文件夹，`inspect` 解析用户指定的路径与模式，只有 `add` 保存。配对手机、代理和远程节点不调用这三种操作，使用上面的目录浏览接口。
- 同版本本机节点通过专用连接接收 `local_workspace`，在节点数据目录 `runtime-access/workspaces.db` 按节点名记录名称、真实路径和隔离方式。保存后重建工具清单，不复制旧项目的单独授权，不改 YAML。重试相同记录返回已有结果。切换到其他 Hub 时不分享这些目录。配置与已登记的同名目标不符时拒绝启动，先为配置中的另一个目录更名。
- 仅热换 Hub、旧执行器还在运行时，本机弹窗明确提示重启，只有再次确认 `after_restart` 才能登记。待生效记录只供本机保存草稿，不进入执行器的 `info.workspaces`，不提供给手机，不创建任务。等所有回合和审批结束后，正常停止并在原目录启动新版。原节点实际上报后再启用项目工具。
- 首发带可选 `workspace_target`，Hub 在建任务前比对，支持该字段的执行器在接收时再比对。执行目录来自节点记录。旧客户端仍可只报名称，旧节点无法做最后一次比对。已保存文件夹在执行和出队时重新验证，拒绝路径被改成别处的软链接。原目录的旧会话仍需满足原工具的恢复条件。
- `make build` 后运行 `node web/scripts/ux-workspaces.mjs` 和 `node web/scripts/ux-workspace-recovery.mjs`。前者使用临时目录、私有连接和本地工具样例，指定 `LIFEAGENT_LEGACY_BINARY` 为可信旧程序绝对路径可加测换版、回退和重启。后者以生产页面模拟两种手机通信方式，不代替设备验收。

## 原调研与建议

2026-12-21 · [TASK-119](../../tasks/context/TASK-119.md) · 源码调研与设计建议。以下为当时观察和建议。2026-12-22 [TASK-140](../../tasks/context/TASK-140.md) 已在源码首次启动接入当前仓库，区分电脑离线、缺少项目与工具初检失败。多项目首选和失效恢复以本文开头的[现行规则](#已接入的选择和授权)为准。

**建议保留点「新建会话」就能打字的体验。输入框下常驻「工作区」按钮，点开可以切换已授权项目，也可以了解怎样把其他文件夹加到当前工作台。** 项目侧栏再提供「在此新建」。第一次面对多个项目且没有明确目标时，允许先写，发送前再选。

## 为什么用户看起来没得选

在运行中的桌面 Web 从侧栏点「新建会话」，底部的「电脑名 · Codex · 项目名」能展开。点「节点 / 工作区」，实测只有一个候选。按 Esc 后仍在空白页，未提交任务。这个场景里，单独把下拉框挪出来仍然选不到第二个项目。

| 关口 | 现状与依据 | 对设计的影响 |
| --- | --- | --- |
| 发现入口 | [新建路由](../../web/src/App.tsx) 共用 `#/new`。[首发组件](../../web/src/components/HandoffModal.tsx) 在 `14ba6b6` 把工作区、运行工具、模型收进同一摘要。调研时另有 [TASK-117](../../tasks/context/TASK-117.md) 在把选择器移到输入框下 | 复用这次控件调整。入口仍需处理只有一项、找不到项目和断线 |
| 候选来源 | [节点声明](../../internal/node/node.go) 返回配置中的 `name / path / worktree`。[新建页](../../web/src/components/HandoffModal.tsx) 只展开在线节点的 `info.workspaces`，通常取第一项，从工具链接进入则找第一个支持它的节点 | 侧栏能看见的历史目录不一定可执行。列表顺序不代表用户意图 |
| 添加第二项 | [首次接入](../../web/src/packages/onboarding/index.tsx) 的 Mac「连接项目」会另开工作台。[初始化](../../cmd/lifeagent/init.go) 要求原配置符合空白模板，[生成的配置](../../pkg/firststart/start.go) 只含一个项目 | 当前工作台可在内置节点的 `node.workspaces` 或独立节点的 `workspaces` 配多项，由对应节点重启加载。现有首次接入流程不能给正在用的工作台追加目录 |
| 真正执行 | [请求](../../web/src/api.ts) 按 `node + workspace + runtime` 创建任务。[Hub](../../internal/work/work.go) 核对节点、工具与工作区，[节点](../../internal/node/node.go) 按名称查配置，`worktree: false` 用原目录，`true` 为任务创建独立 Git 工作树 | 项目名、执行电脑和执行方式都可能影响结果。选了工作区不等于本轮已开始，更不保证能看到原目录里未提交的改动 |

复现依据为本机浏览器走查及 Life Agent `14ba6b6`，其中 `HandoffModal.tsx` 的 `loadNodes`、`options`、`targetFields`、`submit` 和 `node.go` 的 `Info`、`RunTurn`、`prepareWorkdir` 可按符号查找。工作台可能在并行更新，实测页面与源码基线分别记录。

## 其他产品怎么做

三个点名项目均按调研时上游 `main` 的固定提交读取关键源码，未运行竞品。所有代码链接都固定到当时版本。额外案例以官方文档或注明版本的本地源码为准。

| 参考 | 从哪里选，选完会怎样 | 值得借鉴的部分 |
| --- | --- | --- |
| Persona `82bfa69` | [工作会话](https://github.com/nwverse/persona/blob/82bfa69b170df4c30c44245688a52a43030b08af/web/src/views/WorkSessionForm.tsx#L323-L367) 依次露出电脑、项目、工具和启动器。可选最近目录、当前目录和子目录，可向上浏览。换电脑会清掉旧路径，项目和工具重新就绪才能启动 | 在明确要求某个项目时把它放前面。工具、启动器不用在每次简单对话前都问一遍 |
| Collie `41ccbc4` | [启动面板](https://github.com/lihuanyu0w0/collie/blob/41ccbc4bcfbf960b43cf0f8062b6009b6204fa6e/web/js/20-input-menus-boot.js#L2463-L2491) 换电脑后读取这台电脑的最近目录，空时用 `~`。[目录选择器](https://github.com/lihuanyu0w0/collie/blob/41ccbc4bcfbf960b43cf0f8062b6009b6204fa6e/web/js/00-core-api-pickers.js#L2359-L2405) 合并服务端最近目录、同机活跃 Agent 和终端目录、浏览器历史，去重后最多展示十项，窄屏用面板 | 同机最近使用的排前面。Life Agent 需先与授权列表匹配，历史记录不能增加可写范围，也不应自动落到主目录 |
| Multica `4155615` | 输入框的[添加菜单](https://github.com/multica-ai/multica/blob/415561545282fee90df0cf46a3dcaa2c39dd54a7/packages/views/chat/components/chat-add-menu.tsx#L82-L114) 选项目，选完有[可见标签](https://github.com/multica-ai/multica/blob/415561545282fee90df0cf46a3dcaa2c39dd54a7/packages/views/chat/components/chat-input.tsx#L1029-L1062)。[草稿换项目](https://github.com/multica-ai/multica/blob/415561545282fee90df0cf46a3dcaa2c39dd54a7/packages/views/chat/components/use-chat-controller.ts#L833-L862) 只改选择，已有会话切到另一项目会保留 Agent 并开新对话，移除项目上下文则可以留在原会话 | 学习首发前后两种行为。它的 `workspace` 是协作空间，`project_id` 提供项目上下文，不能据此认定进程切到了某个目录 |
| [VS Code Agents 窗口](https://code.visualstudio.com/docs/agents/agents-window#_start-a-session) | 新会话输入区选文件夹，可选最近项目或浏览。目标运行环境与 [Worktree / Folder](https://code.visualstudio.com/docs/agents/agents-local#_use-worktrees-for-isolation) 隔离选项分开 | 最接近我们的主入口。先选在哪工作，原目录或独立副本标在旁边。当前协议由节点配置决定隔离，先显示实际值 |
| [Claude Code Desktop](https://code.claude.com/docs/en/desktop#start-a-session) | 先选本机或远程环境和目录，桌面端可以先写首条消息，选项就绪后再发送。[工作树](https://code.claude.com/docs/en/desktop#run-a-session-in-its-own-worktree) 将并行修改分开 | 目标尚未就绪也能写。只有明确要并行改代码时才需要更细的分支选择 |
| T3 Code `c9e22e5`，本地参考快照 | [侧栏只剩一个项目组时](https://github.com/pingdotgg/t3code/blob/c9e22e5ff422ebd20b99fe0c918eb138b5d1f1c7/apps/web/src/components/Sidebar.logic.ts#L815-L851) 可以跳过选择，组内优先沿用正在查看的环境。[默认项目](https://github.com/pingdotgg/t3code/blob/c9e22e5ff422ebd20b99fe0c918eb138b5d1f1c7/apps/web/src/hooks/useHandleNewThread.ts#L477-L505) 用环境和项目联合标识 | 从已知项目发起就带入目标。多个电脑上都有同名仓库时，组名本身不足以决定运行地点 |

### 影响结果的源码细节

- **Persona 有两条新建路径。** [通用 NewAgent](https://github.com/nwverse/persona/blob/82bfa69b170df4c30c44245688a52a43030b08af/web/src/views/NewAgent.tsx#L2001-L2072) 仍把文件夹放在高级设置里，有摘要和最近目录。[按电脑恢复](https://github.com/nwverse/persona/blob/82bfa69b170df4c30c44245688a52a43030b08af/web/src/views/NewAgent.tsx#L803-L835) 时区别显式指定、保存值和自动推荐。[异步检查](https://github.com/nwverse/persona/blob/82bfa69b170df4c30c44245688a52a43030b08af/web/src/views/NewAgent.tsx#L1146-L1214) 区分超时和确认丢失，迟到的推荐不会盖掉手选。另一路 [WorkSessionForm](https://github.com/nwverse/persona/blob/82bfa69b170df4c30c44245688a52a43030b08af/web/src/views/WorkSessionForm.tsx#L626-L648) 提交时重读电脑在线状态、信任和引擎，带 `machineId`、`cwd`、`workSession`。[Hub](https://github.com/nwverse/persona/blob/82bfa69b170df4c30c44245688a52a43030b08af/server/internal/hub/http.go#L1494-L1505) 对工作会话走专用启动方法，目标变更就拒绝。
- **Collie 把能浏览和能启动分开。** [目录接口](https://github.com/lihuanyu0w0/collie/blob/41ccbc4bcfbf960b43cf0f8062b6009b6204fa6e/internal/collie/dirs.go#L378-L446) 在远端离线时仍可给最近目录。[前端丢弃旧请求](https://github.com/lihuanyu0w0/collie/blob/41ccbc4bcfbf960b43cf0f8062b6009b6204fa6e/web/js/00-core-api-pickers.js#L2489-L2505)，[普通启动](https://github.com/lihuanyu0w0/collie/blob/41ccbc4bcfbf960b43cf0f8062b6009b6204fa6e/web/js/20-input-menus-boot.js#L2550-L2563) 向 `/api/agents` 交 `machine + cwd`。[执行端](https://github.com/lihuanyu0w0/collie/blob/41ccbc4bcfbf960b43cf0f8062b6009b6204fa6e/internal/collie/server.go#L1285-L1316) 检查目录是否存在，缺失返回 400。不要套用其他后台派活接口的自动建目录行为。
- **Multica 用项目给对话补背景。** [建会话请求](https://github.com/multica-ai/multica/blob/415561545282fee90df0cf46a3dcaa2c39dd54a7/packages/views/chat/components/use-chat-controller.ts#L456-L470) 分别传空间、Agent、项目。[服务端](https://github.com/multica-ai/multica/blob/415561545282fee90df0cf46a3dcaa2c39dd54a7/server/internal/handler/chat.go#L95-L146) 验证可见性、在所属空间中锁定项目并保存关联。[执行端](https://github.com/multica-ai/multica/blob/415561545282fee90df0cf46a3dcaa2c39dd54a7/server/internal/daemon/execenv/runtime_config_sections.go#L822-L844) 将项目标题、说明和资源写入任务背景。这个操作与授权机器读写目录分开考虑。

## 建议的操作路径

假设用户在手机上写好了“查一下刚才的改动”，家里和办公室的电脑上都叫 `shop`。仅显示项目名会选错电脑。再加上独立工作树，即便选对了电脑也可能看不到未提交的文件。

```text
查一下刚才的改动

[ 工作区 · shop · 办公电脑 ▾ ]   原目录
[ Codex ▾ ]  [ 模型 ▾ ]  [ 思考 ▾ ]                  [发送]

点工作区
  搜索项目、电脑或路径
  ✓ shop    办公电脑   ~/src/shop       原目录
    shop    家用电脑   ~/work/shop      独立副本 · 离线
    notes   办公电脑   ~/docs/notes     原目录
  ─────────────────────────────────────
  添加工作区…                      刷新
```

1. **从哪里开始。** 全局新建直接进空白输入页。项目组旁的「＋」仅在能唯一匹配已授权目标时预选。匹配多个就缩小候选范围，未匹配就提示「这个目录还没接入」。从历史页发起新建不携带历史消息。
2. **默认选谁。** 优先本草稿手选，其次明确从哪个工作区进入。全局入口可沿用同一工作台上一次成功首发的目标，按钮显示项目和电脑。没有记录且只有一个可用目标时自动选中。多个候选无依据时显示「选择工作区」。已选或记住的目标离线、被移除或不支持指定工具时保留提示，哪怕只剩一个别的选择也不自动改派。
3. **点开与返回。** 桌面用可搜索的弹层，手机用底部面板。按当前、最近、其他排序。只在授权候选中搜索，区分同名路径，显示原目录或独立副本。选择后保留正文，取消、Esc 和系统返回只关面板。工具、模型或思考等级不兼容时就地提示重选，迟到的响应不能覆盖手选。
4. **只有一个或一个都没有。** 保留可点的入口。明确区分「只接入了这一个项目」「电脑离线」「没有可用工具」。已有工作区用「刷新」。缺少项目时让用户在目标电脑批准将文件夹加入当前节点，手机显示操作指引和刷新。批准前不向手机暴露未授权目录。现阶段给出[内置节点](../../config.example.yaml)和[独立节点](../../node.example.yaml)的配置指引，明确重启影响，避免引导已有用户另建工作台。
5. **发送以后。** 首发时冻结目标并使用原有幂等键。回执不明时先核对原请求，避免换目标重复执行。创建成功后展示实际电脑与工作区，节点开始后再展示真实目录和分支。已有会话要换工作区就提供「在其他工作区新建」，保留原会话，不自动搬运历史或重发。

## 怎样落地和验证

**先解决本机只有一个项目的情况。** 将「切换已有」和「添加新项目」放在同一菜单。前者可沿用 [节点列表与任务 API](../../web/src/api.ts)，后者需要独立的节点授权流程。优先做在原工作台内追加可信项目并刷新，明确何时生效、失败时保留原配置。Git 项目的路径规范化、排除主目录和检查首个提交可复用 [projectPaths](../../cmd/lifeagent/init.go) 的规则。原目录与隔离副本要说明写入位置。在启用 agy 时，非隔离目录还参与[历史会话恢复资格](../../internal/node/agy.go)，新增授权时应明确这一影响。暂缓任意远程目录浏览、多仓绑定和逐次切换分支。

**实现边界。** 复用 `TASK-117` 的选择菜单。工作区候选、排序、失效与选择规则可独立测试，由宿主注入节点和已授权工作区，沿用 `node + workspace` 提交，按 Hub 隔离偏好。名字可以复用，目标路径或隔离方式改变应要求重选。若要保证提交与执行之间也不会被同名配置替换，需节点校验目标版本，现有名称协议不能单独保证。工作区按钮只影响本次新会话，小刺、今天、常驻 Agent、团队和原生续聊沿用各自的绑定与权限。

| 待验证的场景 | 可观察结果 |
| --- | --- |
| 新用户只有一个项目，随后想用第二个 | 可以直接首发。添加另一个项目后在原工作台选到，原消息、配对、草稿都还在。拒绝添加后仍能用原工作区 |
| 两台电脑同名，选完后旧列表才返回，目标随后断线 | 手选保持不变，发送被阻止，重连后核对同一目标。原目标已删除时要求重选 |
| 用户要看未提交改动 | 能辨别原目录和独立副本，启动后核对实际路径。工作树创建失败不能悄悄改用原目录 |
| 手机上打开键盘、选择、返回，随后首发超时 | Android 返回或 iOS 关闭先退出选择器，草稿保留。同一请求重试只产生一个任务 |
| 首发后换项目，回到旧会话再追问 | 新对话独立，旧对话仍使用原工作区。对五种运行时分别检查不可用提示与重试 |

以上为设计走查和后续验收目标。仅桌面现状做了实际页面检查，Android、iOS 核对了共享工作台入口，未做真机操作、目录授权或实际派发。
