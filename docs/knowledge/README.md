# 知识库索引

项目中文名「小刺」，英文名「Moki」，双语写作「小刺 Moki」。[侧栏和配对页的首页入口](../../tasks/context/TASK-156.md)沿用「小刺 Moki」（英文为「Moki」）的无障碍名称。侧栏图标回到今天，旁边的名称可[切换工作台](hub-selection.md)，与「小刺」助理会话区分。公开仓库名为 `moki-xiaoci`（原名 `life-agent`）。[命名比较](../../tasks/context/TASK-156.md#github-命名建议)与[迁移记录](../../tasks/context/TASK-165.md)分开留存。

小刺发起的 [Antigravity ACP 连接](../../internal/node/agyacp/README.md)使用自己的客户端名。渠道管理显示插件的实际名称和版本。更新第三方代码时保留来源、许可与协议标识，核对初始化请求及工具搜索路径。macOS 系统弹窗应按请求进程排查，独立应用的权限不随工作台更名而改变。

仅迁移仓库和下载入口。原 Go 模块、`lifeagent` 命令、`LifeAgent` 工程、应用标识、签名、存储路径、工作区名和配对协议保留。已克隆的目录无需改名。不要复用旧仓库名，否则旧 Git 地址的重定向会失效。[GitHub 改名规则](https://docs.github.com/zh/repositories/creating-and-managing-repositories/renaming-a-repository)不保证 Pages 项目站点跳转，发布时应回读下载页并解码下载二维码。

Android 0.6.4 和 iOS 0.4.2 构建 13 起按仓库编号查询。Android [更新器](../../android/app/src/main/java/io/github/yintamaa/lifeagent/mobile/AppUpdates.kt)要求同一版本的清单与安装包来自同一仓库，校验软件包、证书、摘要和版本。[下载站](../../site/downloads/__init__.py)按发布来源核对附件。旧版若无法检查更新，按 [Android 覆盖升级](../android.md#检查更新) 或 [iOS 源码安装](../ios.md#检查更新)保留原配对。

[项目主页](https://yintamaa.github.io/moki-xiaoci/)沿用下载二维码的地址。GitHub 置顶卡片使用仓库 About 的 Description，修改 README 不会同步它。保留 `#demo`、`#start`、`#download`、`#update`、`#verify` 和 `#versions`。静态素材按 [build.py](../../site/build.py) 的清单发布，正式版和历史版本仍由[发布校验](../../site/downloads/__init__.py)生成。工作台改版后用隔离的示例数据复核中英文 README、截图、动图和视频。见 [TASK-170](../../tasks/context/TASK-170.md)。

最近整理：2026-12-27

[产品定位](../product-life.md#1-定位)与[独立启动](../guide.md#macos-独立启动)。小刺是轻量的协同平台，和 Persona 独立部署。复用开源实现时保留许可，兼容插件协议时保留协议标识。用空白用户目录和仅含系统工具的 PATH 复验工作台与本机节点启动。排查 macOS 权限提示时，分别核对访问程序、系统认定的责任程序和实际启动方式。普通进程组（PGID）分开后，子进程仍可能[沿用上级的系统资源分组](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_fork.c)（coalition）。检查服务归属要覆盖启动器、Hub、节点和执行器，具体权限请求以系统隐私记录为准。见 [TASK-178](../../tasks/context/TASK-178.md)。

[Windows 与跨平台复用](windows.md) · [TASK-175](../../tasks/context/TASK-175.md)、[TASK-180](../../tasks/context/TASK-180.md)。查阅原生桌面包、进程交接、工具启动、文件权限、历史和手机验证范围。浏览器显示所访问的 Hub 提供的页面。Windows 本机运行旧版 Hub 时，按 [Windows 指南](../windows.md#排查与更新)更新程序，再点名称切换。

[在已连接的电脑上开项目](session-workspace.md#已接入的选择和授权)（[TASK-182](../../tasks/context/TASK-182.md)、[TASK-183](../../tasks/context/TASK-183.md)，2026-12-27 核对）。[新建会话](../guide.md#新建会话选择工作区)沿用上次选择的电脑和项目，已有草稿保留原目标。点工作区可切换电脑、浏览、绑定或新建文件夹。配对页的「本机接任务」只选择本机接收任务的工作台。

[发现和识别电脑](../pairing.md#发现可加入的-hub)（[TASK-160](../../tasks/context/TASK-160.md)，2026-12-25 核对）。局域网默认可见，选中电脑后输入对应的 12 位码。已验证的同账号 Tailscale 个人设备在[手边确认一次](../pairing.md#首次免输码配对)，无需再到目标电脑批准。新版电脑工作台、Android 0.6.7 和 iOS 0.4.5 自动核实并保存。列表为空先检查线路、本机是否隐藏和本地网络权限。协议见[技术栈](tech-stack.md)和[选择工作台与节点授权](hub-selection.md)。

[Android 默认发布](../../AGENTS.md#实现任务的完成标准)（[TASK-146](../../tasks/context/TASK-146.md)，2026-12-24 核对）。手机检查更新读取 GitHub Releases。合并主线后由交付负责人按[发布步骤](../android.md#发布-android-安装包)推送版本标签，触发 [Android APK](../../.github/workflows/android-release.yml)，成功后 [Downloads](../../.github/workflows/downloads.yml) 刷新官网。排查版本滞后时依次核对正式附件、更新接口和下载页。

[TASK-068](../../tasks/context/TASK-068.md) 记录了 2026-12-17 本机主目录沿用旧预览数据和兼容链接、飞书同步正常的状态。[TASK-150](../../tasks/context/TASK-150.md) 复查时，当前工作台已无飞书连接配置。排查时以实际进程、配置与数据目录为准。保留仍在使用的路径和链接，参照[找回飞书](../extensions.md#找回飞书)核对原插件、系统用户和归档。

[工作台默认思考等级](../../tasks/context/TASK-138.md) 在「设置 → 工作台规则」里按工具保存，会话单独选择优先，空值恢复工具默认。生效顺序、排队与原窗口边界见[协同设计](../design-agents.md#工作台默认思考等级)。

本机改动通过验证后及时更新工作台。Hub 默认把 `web/dist` 嵌入程序，替换 `bin/lifeagent` 后已启动的进程仍会提供旧页面和旧接口。发布前将运行版本、磁盘版本和待发功能逐项核对，保留实际运行版供回退。从单进程或旧常驻节点首次迁移，先等运行、排队、待发、审批和临时配对结束。支持 [Node 交接](../guide.md#node-配置热加载与代码更新) 后可用 `make upgrade-all` 在任务执行时依次更新执行器和 Hub。`make node-status` 的 `current`、`draining` 与 `outside_owner` 分别指向接单、收尾和原窗口归属。运行版本与磁盘版本分开核对。见 [TASK-168](../../tasks/context/TASK-168.md)。用 `make hub-status` 对照切换前后 Hub 与 Node 的进程号、版本及页面入口，再在原入口复查资源、接口、节点和会话。进程交接和失败恢复见 [TASK-161](../../tasks/context/TASK-161.md)。仅替换文件或刷新浏览器不能证明上线。若启动器继承 `LIFEAGENT_UX_PREVIEW`，热更新后仍可能看到旧页面。升级前校验的是候选内嵌资源，`hub status` 中的 `entry` 记录 Hub 启动时的实际入口。可用预览目录时显示 `preview: true`。本机执行器不继承该环境变量。各次切换脚本只适用于对应的前后版本，见[合并上线记录](../../tasks/context/TASK-132.md)。

交付按 [AGENTS.md 的远端主线规则](../../AGENTS.md#默认推送远端-main)执行。后台同步按同名分支备份，无法保证任务分支的运行版本进入主线。先核对运行进程映射的文件，再用 `go version -m bin/lifeagent` 查构建提交及工作区是否干净。执行 `git fetch origin main` 后用 `git merge-base --is-ancestor <构建提交> FETCH_HEAD` 检查远端是否包含该提交。若构建时有未提交改动，还需独立重建并比对实际资源。见 [TASK-139](../../tasks/context/TASK-139.md)。

[原窗口的默认能力](../../tasks/context/TASK-164.md)沿用 [TASK-026](../../tasks/context/TASK-026.md) 的要求。工作台默认发现会话、显示历史并允许直连支持的在线窗口。明确只读、关闭发现和跨 Hub 隔离仍生效。[交互终端中的 agy](../guide.md#终端直接运行-agy) 可一次设置后直接运行。旧窗口未配对与[空闲后失去连接](native-harness.md#agy-打开时能连空闲后只读)要分开排查。排查时核对运行节点、实际 YAML 和首启模板。配置读取器允许直连，生成器仍可能显式覆盖它。见[外部会话](../guide.md#外部会话)和[模板回归](tech-stack.md)。

排查权限差异时，先确认任务实际使用的节点版本、启动时间、执行账号和工作目录。旧 Hub 会给普通 Codex 任务指定 `workspace-write` 和 `never`。[TASK-133](../../tasks/context/TASK-133.md) 改为默认沿用本机工具设置，普通交互式 Codex 和小刺均可转交命令及文件审批。系统限制、原有线程权限和显式只读复核仍有效，重启节点也无法修改已运行进程的权限。各工具差异与旧配置兼容见[审批与沙箱](../guide.md#审批与沙箱)。

本目录沉淀跨任务复用的稳定事实。一次性排障细节、未验证猜想写入 `tasks/context/`。

## 文档清单

| 文档 | 作用 | 何时阅读 |
| --- | --- | --- |
| [task-latency.md](task-latency.md) | 按真实请求拆分派发、首条进度、工具和长时间停顿 | 新任务或追问耗时长，想区分工作台排队、上游连接、主机睡眠和交付等待时 |
| [rsi-evaluation.md](rsi-evaluation.md) | PA 偏好实测、产品能力与团队迭代对照 | 想知道改口能否生效、换端能否接手、下一轮怎样衡量实际收益时 |
| [ux-iteration.md](ux-iteration.md) | 设计变更历史、决策和可复用工作台 skill | 评审界面、整理设计经验或追溯交互变化 |
| [session-finding.md](session-finding.md) | 后台进度同步、项目标签、正文搜索和子代理折叠 | 长任务回来进度滞后、按项目找最近会话、侧栏只显示八条、只记得一句话、手动列表混入子任务、找不回原窗口或比较 Orca 时 |
| [session-workspace.md](session-workspace.md) | 新建会话的工作区候选、节点授权与竞品源码比较 | 设计项目切换、同一工作台添加目录、手机选电脑和首发失败恢复时 |
| [inbox-triage.md](inbox-triage.md) | 每日提醒、聊天自动转待办、三档分拣与飞书 AI 授权 | 核对今日重点、误判恢复、截止日期、筛选和模型范围 |
| [public-dependencies.md](public-dependencies.md) | 构建与各能力的公开工具、下载入口及验证 | 安装、升级或检查新依赖时 |
| [meego-delivery.md](meego-delivery.md) | 飞书项目 CLI 与 GitHub 交付、方案与合入确认、测试证据和故障恢复 | 接入业务仓库、处理发布失败时 |
| [memory-dev.md](memory-dev.md) | 个人偏好、对话回执、项目范围、改口和撤销、资料同步、复盘与研发订阅 | 接入仓库或检查小刺记忆、自动化行为时 |
| [memory-comparison.md](memory-comparison.md) | 小刺记忆实测与 Multica、Persona 源码对照 | 判断换话题、切项目、改口或派给其他 Agent 后，哪些记忆会生效时 |
| [project-workflow.md](project-workflow.md) | Claude Code 项目工作流的 12 条做法与小刺对照 | 从持续推进到团队复核、定时维护和研发交付，判断哪里仍需本人介入 |
| [工作台设置](../guide.md#工作台设置) | 本机偏好、工作台规则和管理授权 | 找设置入口、核对生效时间和草稿范围时 |
| [用量统计](../guide.md#用量统计) | 三端入口、套餐余量与重置周期、Token、缓存和费用口径 | 核对未上报、升级前记录或[用量包](tech-stack.md#能力包的移植与验收)时 |
| [设备配对](../pairing.md) | [发现可加入的 Hub](../pairing.md#发现可加入的-hub)、Android 和 iOS 扫码、电脑接收任务的工作台、网络与授权 | 了解扫码、12 位直连、9 位中继与[三路状态和换网](../pairing.md#查看状态和换网)时 |
| [选择工作台与节点授权](hub-selection.md) | 名称切换、手机多工作台与电脑接收任务的工作台，见 TASK-180 | 想访问其他 Hub、分辨网页与节点目标、设计手机多工作台切换时。含[离线交互演示](../ux/hub-picker.html)，首次启动强制选择和浏览器输码访问仍属提案 |
| [../ios.md](../ios.md) | iOS 原生配对、信任、工作台和平台边界 | 构建 iPhone 端、检查消息和系统权限时 |
| [tech-stack.md](tech-stack.md) | 能力 package 边界与移植示例、后端语言、客户端形态与轻量约束 | 拆分能力、换语言、加外部服务或依赖、新增客户端前 |
| [../design-ui.md](../design-ui.md) | 网页端结构、[交互验收](../design-ui.md#交互验收)、视觉变量、小刺的心情规则与像素图、截图验证的坑 | 改 `web/` 的界面、操作流程或空状态时 |
| [../android.md](../android.md) | Android App：采集规则、各品牌设置、已知限制、接口与签名 | 改 `android/`、`internal/connector/device`、设备推送，或排查手机收不到数据 / 提醒时 |
| [../product-life.md](../product-life.md) | 产品定位、模块、数据源目录与优先级 | 规划功能、接入新数据源前 |
| [agent-coverage.md](agent-coverage.md) | Agent 全功能接入表、证据和已知缺口 | 新增或更换运行时、开发 Agent 功能、产品复核与验收时 |
| [agent-discovery.md](agent-discovery.md) | 源码首次启动、工具初检、按项目启停、TRAE 同名冲突与 Orca 清单对照 | 排查工具缺项、授权恢复或选择下一批编程 Agent 时 |
| [native-harness.md](native-harness.md) | 原会话输入、Persona 实现与取舍建议 | 评估原生执行、消息来源、追加、排队或兼容路径时 |
| [../design-agents.md](../design-agents.md) | 多 Agent 协同：hub / node 架构、协议、团队模式、小刺主会话（3.6）、原会话直连、分支与历史恢复（3.7）、agy 原生 ACP（3.8）、常驻 Agent、团队与原生工作流（3.9）、消息规则和确认回复（3.10）、远程重连恢复（3.11） | 改 node、任务、审批相关代码，或排查外部会话不显示前 |
| [../extensions.md](../extensions.md) | 插件管理、飞书消息与任务工具的边界、会话发送授权与防重、进程协议、账号授权和原版插件验证 | 接入插件、变更宿主或核对支持范围时 |
| [工作流插件](../workflow-plugins.md) | 可视化编排副本、模拟流程、只读飞书项目接入、流程绑定与恢复边界 | 复用业务流程或更换平台时 |
| [../connectors.md](../connectors.md) | 各消息连接器的配置、机器人可见范围和多渠道筛选 | 接入或排查连接器时 |
| [../feishu-personal.md](../feishu-personal.md) | 飞书个人会话指令、插件与账号网关的分工 | 评估本人回复、引用和防重时（个人服务仅模拟验证） |
| [../competitive-analysis.md](../competitive-analysis.md) | 竞品调研、借鉴清单与跟踪机制 | 做产品取舍、引用竞品做法时 |
| [orca.md](orca.md) | Orca 源码对照与 Life Agent 商业模式 | 确定自托管、跨网连接、可靠提醒和企业授权的边界时 |

## 维护规则

- 只记录长期有效、已验证的事实；记录了但未实测的设计须注明“未实测”。
- 任务完成时，长期事实同轮写入本目录。
- 每周一次及每个版本发布后，按 project-context-curation 全量整理，并更新“最近整理”日期。
- 发现与代码、配置不一致时，同一轮修正。
