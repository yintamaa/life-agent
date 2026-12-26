# 任务清单

`tasks/TASKLIST.md` 是本仓库任务状态唯一事实源。TASK 按功能点拆分。历史提交对应关系见[逐笔索引](HISTORY.md)。

状态取值：`pending`、`in_progress`、`blocked`、`completed`、`archived`。

| ID | 标题 | 状态 | 优先级 | Owner | 最近更新 | 上下文 | 验证 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TASK-185 | 小刺个性化与八小时自迭代实测 | in_progress | P0 | agent | 2026-12-27 | [context](context/TASK-185.md) | 个人偏好、工作台短名、今日重点已上线，Android 0.6.9 已发。四种工具通过跨话题学习和临时改口，继续复验和处理旧候选 |
| TASK-184 | 晚间 RSI 选题、运行条件与验证方案 | completed | P1 | agent | 2026-12-27 | [context](context/TASK-184.md) | PA 24 例对照定位 4 处差异，已核对工作台命名、跨端路径和巡检前提。交付评估方案，未启动调度 |
| TASK-183 | 新建会话默认上次工作区，原窗口连接成功后收起提示 | in_progress | P0 | agent | 2026-12-27 | [context](context/TASK-183.md) | 本机已热更新。正式页面、Android 正式包重开、断开重连与升级保留配对通过。iOS 缺模拟器运行时，界面待验 |
| TASK-182 | 同一工作台选电脑、浏览和创建工作区并免逐次审批启动 | in_progress | P0 | agent | 2026-12-27 | [context](context/TASK-182.md) | 本机节点已升级，原线程恢复，目录浏览通过。另一台电脑需更新节点，iOS 界面等验收仍待补齐 |
| TASK-181 | 排查手机端样式错位 | in_progress | P0 | agent | 2026-12-26 | [context](context/TASK-181.md) | 会话与更多已热更新，Android 360、411dp 通过。待核实首页重影与 iOS 界面 |
| TASK-180 | 简化工作台切换和电脑接单来源 | in_progress | P0 | agent | 2026-12-26 | [context](context/TASK-180.md) | 本机 Hub 已更新，Android 0.6.8 覆盖升级通过。Windows x64 解压包 6f7fa445 已核对，Windows 和 iOS 待整机验证，常驻节点待空闲重启 |
| TASK-179 | 部署最新小刺并核对 Tailscale 跨机连接 | in_progress | P0 | agent | 2026-12-26 | [context](context/TASK-179.md) | Hub、接单执行器和页面已更新至 a3cfc2a，Chrome 工作台菜单、接单来源和双 Mac 直连已核对。常驻 Node 待空闲重启 |
| TASK-178 | 小刺独立启动与协同平台定位 | in_progress | P0 | agent | 2026-12-26 | [context](context/TASK-178.md) | 原程序外置盘预检和两次独立服务交接演练通过。原工作台仍有任务和直连，待空闲切换 |
| TASK-177 | 外置盘本地测试 | in_progress | P0 | agent | 2026-12-25 | [context](context/TASK-177.md) | 本机 Go、Web、Android 通过，Xcode 初始化通过，待 iOS 组件和本地 Windows |
| TASK-176 | 开发缓存回迁与跨平台选盘 | completed | P1 | agent | 2026-12-24 | [context](context/TASK-176.md) | 回迁通用缓存，验证 Go 选盘，明确 Windows 测试盘规则 |
| TASK-175 | Windows 原生工作台与平台复用核查 | in_progress | P0 | agent | 2026-12-25 | [context](context/TASK-175.md) | Windows x64 测试包 63f76864 已构建，平台复用核查通过，缺本地 Windows 最新包、真实工具会话和手机实测 |
| TASK-174 | 缩短交付检查与 iOS 启动恢复 | completed | P0 | agent | 2026-12-24 | [context](context/TASK-174.md) | [主线复用](https://github.com/yintamaa/moki-xiaoci/actions/runs/51604446953) 实测 3 分 01 秒，iOS 启动与界面测试分开计时 |
| TASK-173 | 历史会话的单轮耗时与优化顺序 | completed | P1 | agent | 2026-12-24 | [context](context/TASK-173.md) | [排查方法](../docs/knowledge/task-latency.md)。核对首轮、追问、主机睡眠、上游重连和交付检查，逐轮报告仅留本机，未改产品 |
| TASK-172 | 拉取远端主线并部署本机小刺 | completed | P0 | agent | 2026-12-24 | [context](context/TASK-172.md) | Hub、常驻 Node、执行器及页面 5bbe1e5 均已上线，原 33 条任务的会话关联及两份配对文件已核对 |
| TASK-171 | Claude Code 项目工作流与小刺现状对照 | completed | P1 | agent | 2026-12-24 | [context](context/TASK-171.md) | [12 条做法和使用示例](../docs/knowledge/project-workflow.md)。核对在用 Hub、两版源码和隔离复验，区分可用、未配置及未实现的部分 |
| TASK-170 | GitHub 置顶简介、README 演示和项目主页 | completed | P1 | agent | 2026-12-24 | [context](context/TASK-170.md) | [主页与演示](https://yintamaa.github.io/moki-xiaoci/#demo)已上线。匿名核对置顶、中英 README、正式包和历史版，浏览器及两端模拟器检查通过 |
| TASK-169 | 同路径工具升级自动保留授权 | in_progress | P1 | agent | 2026-12-24 | [context](context/TASK-169.md) | 根据本机旧历史补录，保留隔离候选。公开主线未合入，需另行核对授权边界和迁移 |
| TASK-168 | Node 配置热加载与代码平滑更新 | in_progress | P0 | agent | 2026-12-24 | [context](context/TASK-168.md) | 节点更新及 AGENTS.md 默认推送条款已在远端 main 回读。旧节点待空闲首次重启，手机整机与两工具待验 |
| TASK-167 | 移除内部仓库同步与工具依赖 | in_progress | P0 | agent | 2026-12-24 | [context](context/TASK-167.md) | 已核对公开构建、正式 Hub 和手机模拟器，待本人授权工作项正例 |
| TASK-166 | 新建会话选择工作区，在当前工作台添加项目 | in_progress | P0 | agent | 2026-12-24 | [context](context/TASK-166.md) | 新建会话工具栏已恢复单行，本机 Web 和两端模拟器已验，待真机与正式执行器添加项目 |
| TASK-165 | 仓库改名 moki-xiaoci，保留旧版手机升级和已有配对 | in_progress | P0 | agent | 2026-12-24 | [context](context/TASK-165.md) | 仓库、官网和工作台已切换，0.6.4 正式覆盖验证通过。旧下载二维码跳转待独立站点授权 |
| TASK-164 | 恢复外部会话默认直连和历史，防止初始化回退 | in_progress | P0 | agent | 2026-12-25 | [context](context/TASK-164.md) | 已启用新 zsh 直接运行 agy 配对，正式工作台同会话续聊通过。旧节点空闲断开待完整重启复验，保留平台缺口 |
| TASK-163 | 运行 Agent 时手机流量消耗排查 | completed | P1 | agent | 2026-12-23 | [context](context/TASK-163.md) | 已核对热点用量、独立测试目录重复取包、清理后重下和应用商店续传，明细仅留本机 |
| TASK-162 | 手机断线仍能切换 Hub，区分 Tailscale 与会话只读 | in_progress | P0 | agent | 2026-12-24 | [context](context/TASK-162.md) | Hub c7b59c1、Android 0.6.5 覆盖升级与 iOS 0.4.3 模拟器断线恢复已验。独立窗口仍只读，无手机配对，待真机跨网核对 |
| TASK-161 | 本机 Node 独立运行与 Hub 热更新 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-161.md) | 正式工作台已切换，原会话续跑并在线更换 Hub，Node 进程保持。待真机与受限入口复验 |
| TASK-160 | 电脑和手机发现 Hub，启动自动尝试各连接方式 | in_progress | P0 | agent | 2026-12-25 | [context](context/TASK-160.md) | 已上线同账号直连默认免目标电脑批准，SSH 外置盘读写通过，Android 0.6.7 已发布，缺异机跨网和 iOS 实屏验证 |
| TASK-159 | 工作台内配对 | in_progress | P1 | agent | 2026-12-23 | [context](context/TASK-159.md) | 已在主内容区打开，正式服务 DOM 与三端 CI 通过，保留 Chrome 实屏核对项 |
| TASK-157 | 手机会话列表让出首屏空间，沿用原工作台动态样式 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-157.md) | 本机页面已生效。360 × 680 多项目样例首屏 3 条增至 5 条，Android、iOS 模拟器通过，待真机复验 |
| TASK-156 | 小刺品牌区与会话图片预览 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-156.md) | 保留现有形象与首页，先改品牌区，再解决图片只显示路径的问题 |
| TASK-155 | Hub 更新重启后自动续跑未完成会话 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-155.md) | 正式切换后 Codex 原线程已续跑一次，其他运行时、真机与受限入口仍待复验 |
| TASK-154 | 长任务离开会话后继续同步 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-154.md) | 本机 f176c1b 已上线。真实任务离开后自动同步，返回时拦住全部新请求仍见新增操作。Android、iOS 模拟器通过切页和重进，待真机挂起恢复 |
| TASK-153 | 手机底栏连续切换与会话图标 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-153.md) | 本机 Hub 已更新，会话和用量可直接切换，搜索与会话图标分开。待设备复验 |
| TASK-152 | 合并后清理本地任务分支 | completed | P1 | agent | 2026-12-23 | [context](context/TASK-152.md) | 本地分支从 59 个减至 1 个（main），保留 445 个工作树。52 份历史原稿可还原，未重新启用旧方案 |
| TASK-151 | 首页选择工作台、连接其他 Hub 与附近发现的现状和设计 | completed | P1 | agent | 2026-12-22 | [context](context/TASK-151.md) | [结论](../docs/knowledge/hub-selection.md)及[离线演示](../docs/ux/hub-picker.html)。核对三 Hub、Android 模拟器和 iOS 连接库，未上线新功能 |
| TASK-150 | 消息与会话分开、飞书渠道状态与恢复入口 | in_progress | P0 | agent | 2026-12-22 | [context](context/TASK-150.md) | 消息与会话已分开，飞书未登记。本机已装 b00bd4b，运行 0f88ee1。待空闲切换、原归档核对、飞书真实恢复和 iOS 原生验证 |
| TASK-149 | 小刺自动记忆、项目交接和纠错 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-149.md) | 远端主线已含记忆优化。本机升级、回退和忙时保护演练通过。正式切换结果见本机回执，待原生 iOS、真机及其余运行时验证 |
| TASK-148 | 在用量统计里查询套餐额度 | in_progress | P1 | agent | 2026-12-23 | [context](context/TASK-148.md) | 正式 Hub 已在后台读取 Codex 和 agy 快照，待真机及其余工具复验 |
| TASK-147 | 工作台右上角中英切换 | in_progress | P1 | agent | 2026-12-22 | [context](context/TASK-147.md) | 已合入本机主线并安装，Web、Android 模拟器双向切换与草稿恢复通过，待 Hub 空闲启用和 iOS 整机验证 |
| TASK-146 | 手机未配对时检查更新与应用内升级 | in_progress | P0 | agent | 2026-12-23 | [context](context/TASK-146.md) | Android 0.5.0 已正式发布，旧版接口和签名通过。修复下载页限流，待设备覆盖升级、iOS 与工作台复验 |
| TASK-145 | 移除旧版工作台，统一新建会话与各端入口 | in_progress | P1 | agent | 2026-12-22 | [context](context/TASK-145.md) | 已删旧版并合入本机主线。磁盘含更新，原进程有活动任务，空闲后切换并复验正式入口和 iOS |
| TASK-144 | 默认发现终端 agy 等活跃会话并恢复本机显示 | in_progress | P0 | agent | 2026-12-22 | [context](context/TASK-144.md) | 默认发现已合入并安装。本机 agy 1.6.2 已在原工作台显示。运行版仍有任务，用只读节点衔接，待内置节点接管与真机复核 |
| TASK-143 | 默认公网中继、免填地址配对与手机恢复 | in_progress | P0 | agent | 2026-12-22 | [context](context/TASK-143.md) | 本机已装，安卓模拟器三种入口与 Swift 核心通过。缺公网部署授权、在用工作台切版和手机真机验收 |
| TASK-142 | 新会话草稿提示与今天首页对齐 | in_progress | P1 | agent | 2026-12-22 | [context](context/TASK-142.md) | 已合入并安装 56e370a，浏览器和 Android 模拟器复验通过。Hub 有活动任务，待空闲切换、正式入口与真机复验 |
| TASK-141 | 小刺记忆成熟度与 Multica、Persona 对照 | completed | P1 | agent | 2026-12-22 | [context](context/TASK-141.md) | Hub 0f88ee1 只读核对，八组隔离对照、21 项回归和上游 14 项独立用例。记录项目范围、交接和检索缺口，未改产品 |
| TASK-140 | 源码首次启动自动连接本机工作区与逐工具初检 | in_progress | P0 | agent | 2026-12-22 | [context](context/TASK-140.md) | 本机 0f88ee1。Codex、Claude Code、agy 首发、追问和重启续聊通过，已拦截不支持的复核职责。T3、TRAE 和两端原生手机仍缺实测 |
| TASK-139 | 补推本机 Hub、核查后台同步并明确交付推送 | completed | P0 | agent | 2026-12-22 | [context](context/TASK-139.md) | GitHub main 已包含 9b07b02，三分支与主线回读通过。核实后台同步已卸载，写入当轮推送与验证要求 |
| TASK-138 | 工作台默认思考等级 | in_progress | P1 | agent | 2026-12-22 | [context](context/TASK-138.md) | 本机 9b07b02 已上线，配置和原会话保留。主线 Web、Android 和 iOS 模拟器检查通过，待真机及真实模型回复复验 |
| TASK-137 | 手机工作台去掉黑色标题栏、回退保留会话草稿与交互精简 | in_progress | P0 | agent | 2026-12-22 | [context](context/TASK-137.md) | 9b07b02 已随 TASK-138 上线。Android 0.4.1 实测返回、冷启动、重试和续聊，待正式签名和三端实机复验 |
| TASK-136 | 三端默认探测局域网、Tailscale 与公网中继并切换 | in_progress | P0 | agent | 2026-12-22 | [context](context/TASK-136.md) | a1e7dfc 已随 9b07b02 上线。隔离换网及心跳已测，待真实跨网、桌面浏览器和 iOS 验收 |
| TASK-135 | 公网中继为何限电脑节点与手机跨网接入说明 | completed | P1 | agent | 2026-12-22 | [context](context/TASK-135.md) | 核对本机与三端接入范围，补充配对和换网说明。未改产品或网络，未做真机跨网验证 |
| TASK-134 | 整理工作区改动并推送主线 | completed | P1 | agent | 2026-12-22 | [context](context/TASK-134.md) | 主工作区已对齐增量包，6c34ad9 与 255a49b 已推送，GitHub main 回读一致 |
| TASK-133 | 沿用底层 Agent 的原生权限与审批设置 | in_progress | P1 | agent | 2026-12-22 | [context](context/TASK-133.md) | b655124b 已安装，原进程 c44f49cf 仍在线。当前会话无法连接 tmux，待切换后复验真实回合 |
| TASK-132 | 本机工作台积压改动合并上线与后续及时更新 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-132.md) | c44f49cf 已在线，节点、网页、用量和 10 条会话关联复核通过。按要求立即升级，已修复一条中断任务状态。真机和续聊待验 |
| TASK-131 | 会话去重与单一停止入口 | in_progress | P1 | agent | 2026-12-24 | [context](context/TASK-131.md) | 发送键原位停止已上线，三种工具续聊与两端配对模拟器通过，补真机和原窗口实连 |
| TASK-130 | 共享 Codex 提示和会话中断入口排查 | completed | P1 | agent | 2026-12-21 | [context](context/TASK-130.md) | 核对 3 条平台任务和原窗口索引，三端离线复现提示与停止入口，未改产品 |
| TASK-129 | 最近会话与项目标签交叉筛选 | in_progress | P1 | agent | 2026-12-25 | [context](context/TASK-129.md) | 「全部项目」栏和下拉菜单 2116158 已在本机上线，Chrome 正式入口点选与查找恢复通过。待外置盘回归、两端设备验收和远端同步 |
| TASK-128 | 小刺 Moki 品牌更名 | in_progress | P1 | agent | 2026-12-25 | [context](context/TASK-128.md) | Hub 与共享页面 1f32c224 已上线，真实 agy 初始化为 Moki。待旧节点空闲重启和手机实测 |
| TASK-127 | 默认发现运行工具与 Orca 支持清单对照 | in_progress | P0 | agent | 2026-12-21 | [context](context/TASK-127.md) | 候选包已测 T3 项目启停与公网 TRAE 同名拦截，Orca 对照完成，待正式 Hub、CLI 回复和真机验收 |
| TASK-126 | 会话查找、紧凑显示、子代理折叠与 Orca 对照 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-126.md) | 列表显示按钮、正文检索和子代理折叠已打包，三端模拟及本机记录只读复验通过，待正式切换和真机验收 |
| TASK-125 | Orca 源码对照与商业模式 | blocked | P1 | agent | 2026-12-21 | [context](context/TASK-125.md) | 已核对 fd496e6 源码与商业边界，独立克隆受父目录写入与 GitHub 网络限制 |
| TASK-124 | 减少切换会话与调整思考等级时的扫描等待 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-124.md) | 候选节点同会话冲突读取中位 374→10 毫秒，隔离 Codex 后续档位应用和回读 160→51 毫秒，待正式切换和三端复验 |
| TASK-123 | 工作台 Agent 用量统计 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-123.md) | TASK-132 正式进程已升级，用量接口返回 30 天数据，三端模拟入口和草稿恢复通过，真机及实发待验 |
| TASK-122 | 会话切换与思考等级等待耗时排查 | completed | P1 | agent | 2026-12-21 | [context](context/TASK-122.md) | 节点 12 组冲突对照、4 组回放和独立 Codex 回读，定位扫描等待，未变更产品 |
| TASK-121 | 普通会话插话和后台排队 | in_progress | P0 | agent | 2026-12-21 | [context](context/TASK-121.md) | 本机正式 Hub 已更新，Codex 插话、单次排队、停止与续聊通过，Android 模拟器已测，待桌面实键、真机及其他运行时补验 |
| TASK-120 | 提高单机默认后台并发 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-120.md) | 本机在线节点及新建项目均为 20，隔离 Hub 满载、补位与取消通过。五种运行时真实并发验收待补 |
| TASK-119 | 新建会话选择工作区的源码调研与方案 | completed | P1 | agent | 2026-12-21 | [context](context/TASK-119.md) | 桌面实测唯一候选，核对三个上游源码和三组参考案例，交付设计建议，未变更产品 |
| TASK-118 | 每日优先事项与聊天自动转待办 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-118.md) | 第二版支持私聊接手、本人决策和初稿建议、新急事提醒。飞书提及补丁离线验证通过，待安装、正式 Hub 增量和真机验收 |
| TASK-117 | 统一模型与思考等级选择器 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-117.md) | 本机已更新，正式 Web 选模切档与 Android 模拟器回归通过，iOS 界面、真机和执行回执待验 |
| TASK-116 | 飞书历史日历和消息展示 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-116.md) | 原本地 091，与主线富文本合并，待三端实测 |
| TASK-115 | 业务流程可视化编排与复用 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-115.md) | 原本地 079，待正式绑定验证 |
| TASK-114 | 小刺目标模式自主协作 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-114.md) | 原本地 078，待真实运行时验证 |
| TASK-113 | 合并两份本地暂存与主线 | in_progress | P0 | agent | 2026-12-21 | [context](context/TASK-113.md) | 949c3b7 已推送并核对，待三端与真实运行时验收 |
| TASK-112 | 对话表格和飞书日程的结构化展示 | in_progress | P0 | agent | 2026-12-21 | [context](context/TASK-112.md) | 0f4508d 已部署。历史回放、76 项前端测试和日程样例通过，待原始日程与浏览器、真机复验 |
| TASK-111 | 三端会话思考等级、消息与 iOS 客户端 | in_progress | P0 | agent | 2026-12-21 | [context](context/TASK-111.md) | 已更新正式 Hub。双端模拟器完成配对、切档、消息和重开。待实体设备、真实外部渠道和运行时验收 |
| TASK-110 | 设备配对导航与设置页交互 | in_progress | P0 | agent | 2026-12-21 | [context](context/TASK-110.md) | 9d7adef 已部署。双工作台切换、设置冲突恢复、安装包和双版本只读检查通过，待浏览器复验 |
| TASK-109 | 使用自有域名验证公网中继 | blocked | P1 | agent | 2026-12-25 | [context](context/TASK-109.md) | 12 月 21 日的临时入口已撤下。本次指定主机 SSH 认证未通过，未部署。直连 443 超时，本机配对、传输、重连与撤销通过 |
| TASK-108 | Hub 扫码与配对码、电脑节点切换、Android 工作台 | in_progress | P0 | agent | 2026-12-20 | [context](context/TASK-108.md) | 0.3.3 已发布并部署。电脑工作台右上角常驻设备配对，返回保留草稿。实体手机和部分工具路径待验 |
| TASK-107 | 主动发现用户路径断点与交付复验 | completed | P0 | agent | 2026-12-20 | [context](context/TASK-107.md) | 单任务复核拦截默认配对阻断，完整路径及 PD 目标回归通过 |
| TASK-106 | 消息栏目与渠道端到端验收 | in_progress | P0 | agent | 2026-12-20 | [context](context/TASK-106.md) | 已撤下 12 类推荐，修复手机来源误报。四平台真实接入待授权和真机验证 |
| TASK-105 | 小刺日常对话减负与执行进度 | completed | P0 | agent | 2026-12-20 | [context](context/TASK-105.md) | 主工作台真实首问 263 token，追问、升级、工具进度及重载通过 |
| TASK-104 | Android 安装包与下载入口 | in_progress | P1 | agent | 2026-12-20 | [context](context/TASK-104.md) | 0.3.3 官网下载、系统安装器覆盖升级与首次配对通过，实体手机安装和通知待验 |
| TASK-103 | PD RSI 首次接入、Android 安装与 CLI 能力 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-103.md) | 当前节点只启用三项，初始化不会补配。T3 和公网 TRAE CLI 默认可见性、启用和正式运行待验 |
| TASK-102 | UX RSI 自动选型、适配与发布 | completed | P1 | agent | 2026-12-20 | [context](context/TASK-102.md) | 独立包 3 项、前端 50 项、五宽度、调度与热更新验证 |
| TASK-101 | README 首屏与上手指引 | completed | P1 | agent | 2026-12-20 | [context](context/TASK-101.md) | 链接、构建、配置测试和零连接器启动通过 |
| TASK-100 | 按节点选择 Hub、匹配码与公网中继 | completed | P1 | agent | 2026-12-20 | [context](context/TASK-100.md) | 独立包、全量 Go、双端浏览器与本机中继实测通过，真实外网待验 |
| TASK-099 | 手动 UX 巡检与 Android 工作台 | completed | P1 | agent | 2026-12-20 | [context](context/TASK-099.md) | 第 106 轮候选待整合，手机双入口、五宽度与 48 项前端测试通过 |
| TASK-098 | UX RSI 任务选题与结构对照验证 | completed | P1 | agent | 2026-12-20 | [context](context/TASK-098.md) | 独立包 2 项、前端 48 项、第 106 轮只读预演 |
| TASK-097 | 小刺对话主区、来源命名与新版巡检覆盖 | completed | P1 | agent | 2026-12-20 | [context](context/TASK-097.md) | 真实四宽度、独立包、46 项前端、Go 测试与新版巡检通过 |
| TASK-096 | 小刺新话题与已办历史分离 | completed | P1 | agent | 2026-12-20 | [context](context/TASK-096.md) | 独立上下文与过期请求测试、46 项前端、三宽度真实只读检查通过 |
| TASK-095 | 工作台敏感样例与演示入口清理 | in_progress | P0 | agent | 2026-12-22 | [context](context/TASK-095.md) | 主线与本机已清理，真实工作台断线恢复及隔离回归通过。旧分支、标签、历史与真机仍有缺口 |
| TASK-094 | 通用 UX Skill 与 RSI 设计评审重构 | completed | P1 | agent | 2026-12-19 | [context](context/TASK-094.md) | 双 Skill 校验、两场景推演、42 项测试、隔离回归 |
| TASK-093 | 工作台原型对照与 RSI 交付复盘 | completed | P1 | agent | 2026-12-19 | [context](context/TASK-093.md) | 共享记录、原型静态资源、双尺寸示例与 12 轮决策核对 |
| TASK-092 | 空白会话与 Gemini 每小时主持 UX 巡检 | completed | P1 | agent | 2026-12-19 | [context](context/TASK-092.md) | 109 状态、28 组流程、38 项前端测试、Go 工作包和三尺寸预览通过 |
| TASK-091 | RSI 交互补丁、停滞恢复与发送回执 | in_progress | P1 | agent | 2026-12-19 | [context](context/TASK-091.md) | 80–89 轮已整合，109 状态、28 组流程、35 项前端测试通过 |
| TASK-090 | 会话可靠发送、全站体验改版与常驻迭代 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-090.md) | 双尺寸 91 状态、三尺寸预览、22 项前端与 Go 全量通过 |
| TASK-089 | 工作台全站走查、输入交互与自动修复 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-089.md) | 双尺寸回归、20 项前端测试、Go、隔离自动提交与预览通过 |
| TASK-088 | 工作台前端配置入口 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-088.md) | 主服务 14 项配置、隔离写入、三尺寸 Chrome、20 项前端测试与 Go 全量通过 |
| TASK-087 | 移除独立任务页并按来源筛选会话 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-087.md) | 来源包类型检查、18 项前端测试、构建和三尺寸模拟验证通过 |
| TASK-081 | 工作台交互质感与快速评审 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-081.md) | 逐笔历史、设计 skill、双人巡检、14 项测试与三尺寸本地验证通过 |
| TASK-080 | 个人待办与 Agent 任务分离 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-080.md) | 主预览已更新，Go 全量、前端 14 项、双尺寸 Chrome 与模拟消息回归通过 |
| TASK-079 | 常驻 UX 巡检与团队验收 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-079.md) | Codex 和 agy 真实团队讨论、变更触发和去重、20 组对比度及失败恢复通过 |
| TASK-078 | 常驻 UX 设计师与工作台主题 | completed | P1 | agent | 2026-12-18 | [context](context/TASK-078.md) | 真实常驻续聊、主题包类型检查、构建、13 项测试和 Chrome 交互通过 |
| TASK-077 | 首页常驻今日重点与飞书事项追踪 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-077.md) | 主预览已更新，空列表、决策分区、小刺交接与失败重试模拟通过 |
| TASK-076 | 多业务工作流插件化首期 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-076.md) | 补录本地记录，合并复验见 TASK-115 |
| TASK-075 | 多业务工作流插件化设计 | archived | P1 | agent | 2026-12-21 | [context](context/TASK-075.md) | 补录本地设计，实施见 TASK-076 |
| TASK-074 | 记忆检索、审批、工作流与渠道拆包 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-074.md) | 9 包独立离线 race、宿主竞态回归、隔离全量测试与构建通过 |
| TASK-073 | 交互设计技能与项目验收约定 | archived | P1 | agent | 2026-12-21 | [context](context/TASK-073.md) | 补录本地设计约定，现行流程见仓库规则 |
| TASK-072 | 便签生命周期、任务调度与运行时适配包 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-072.md) | 三包独立离线 race、隔离全量测试、构建和宿主竞态回归通过 |
| TASK-071 | 长期角色分工与团队列表能力包 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-071.md) | 补录本地记录，合并复验见 TASK-114 |
| TASK-070 | 聊天图片预览关闭 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-070.md) | 补录本地记录，待三端实测 |
| TASK-069 | 小刺目标模式 UI 与能力包边界 | in_progress | P1 | agent | 2026-12-21 | [context](context/TASK-069.md) | 补录本地记录，合并复验见 TASK-114 |
| TASK-068 | 合并主目录和预览工作树 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-068.md) | 单工作树、Go 全量测试、网页构建和 12 项测试通过，主目录重启后飞书同步正常 |
| TASK-067 | 网页中文显示为问号 | in_progress | P1 | agent | 2026-12-15 | [context](context/TASK-067.md) | 内嵌网页已更新，资源与接口验证通过，待用户确认显示效果 |
| TASK-001 | 团队模式与 node 单机并发上限 | completed | P1 | agent | 2026-12-03 | [context](context/TASK-001.md) | 2026-11-23 团队模式真机验证；2026-12-03 提交合入 main，全量 go test 通过 |
| TASK-002 | 客户端方案：Android 原生采集端，iOS 继续 PWA | in_progress | P1 | agent | 2026-12-03 | [context](context/TASK-002.md) | 已实现，模拟器端到端通过；待真机验证 |
| TASK-003 | 网页端视觉改版：小刺猬吉祥物，参考 agent-dock | completed | P1 | agent | 2026-12-03 | [context](context/TASK-003.md) | 示例数据与真实 hub 截图检查（1440/1280/1100/1024、手机 390、深色）；待用户反馈 |
| TASK-004 | 小刺主会话：便签派活、督办、逐条验收、换代 | completed | P1 | agent | 2026-12-04 | [context](context/TASK-004.md) | 模拟 Agent 端到端测试 + Claude Code（haiku）真机跑通派活 → 督办 → 验收；待用户试用 |
| TASK-005 | 能看到正在执行的 Agent：常驻 Agent 列表、派活卡片、实时过程面板（参考 Persona） | completed | P1 | agent | 2026-12-05 | [context](context/TASK-005.md) | 单测 + 示例数据截图（1440/1280/1100/390）+ Claude Code（haiku）真机；Codex 评审 7 条已修；待用户试用 |
| TASK-006 | 界面上看到本机自己开的 Claude Code / Codex 会话（对齐 Persona） | completed | P1 | agent | 2026-12-11 | [context](context/TASK-006.md) | 单测 + 真实 hub（5 个 Claude Code、2 个 Codex）+ 截图 1440/1280/1100/深色/手机；Codex 评审 17 条已修；待用户试用 |
| TASK-007 | 接管外部会话、IM 回复与图片 | in_progress | P1 | agent | 2026-12-12 | [context](context/TASK-007.md) | Go 全量测试、构建及 DOM 交互通过，QQ 模拟集成 race 20 次通过，待真实账号和 CLI 验证 |
| TASK-008 | 外部会话重启恢复与历史回看 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-008.md) | 构建、全量测试、race、模拟强杀重启、DOM 交互和本机历史抽查通过 |
| TASK-009 | Antigravity CLI 会话发现和续聊 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-009.md) | 本机只读发现、构建、全量测试、race、DOM 和模拟 CLI 重启续聊通过 |
| TASK-010 | IM 渠道扩展与多源消息页 | in_progress | P1 | agent | 2026-12-13 | [context](context/TASK-010.md) | 五个新连接器、通知分流、多选收件箱、历史分页、可选 Slack 线程同步，待真实账号验证 |
| TASK-011 | 常驻 Agent 和组建 AgentTeam | completed | P1 | agent | 2026-12-13 | [context](context/TASK-011.md) | Go 全量与 race、DOM、临时 hub 重启续聊和固定团队汇总通过 |
| TASK-012 | 原生工作流 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-012.md) | 顺序步骤和确认点已实现，模拟 CLI、重启防重放、API 和 DOM 测试通过 |
| TASK-013 | IM 消息触发工作流、团队步骤与确认回复 | completed | P0 | agent | 2026-12-13 | [context](context/TASK-013.md) | 会话规则、团队审批与原会话回复已打通，全量与 race、DOM 联调和独立 hub 四次重启验证通过 |
| TASK-014 | 工作流定时触发 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-014.md) | 五分钟定时联调 20 次，覆盖跨周期等待、取消暂停、恢复与历史直达 |
| TASK-015 | 工作流条件与并行汇合 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-015.md) | 条件只匹配正文，按定义顺序汇合结果，四次重启只重试失败分支 |
| TASK-016 | 远程节点断线与团队恢复 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-016.md) | 102 轮独立进程长测，离线补交和继续执行各 34 轮，丢失现场 34 轮正确标记失败 |
| TASK-017 | 常驻 Agent 会话与用量管理 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-017.md) | 长期说明、单会话隔离、用量阈值与重置通过三轮实时时钟测试 |
| TASK-018 | 跨 IM 和 Agent 联合长时验证 | completed | P1 | agent | 2026-12-13 | [context](context/TASK-018.md) | 179 条消息各执行一次，11 次强制重启、102 轮远程故障与全量回归通过 |
| TASK-019 | 精简消息渠道和导航，修复最近会话折叠 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-019.md) | 构建、DOM 边界用例与 Chrome 预览页验证通过 |
| TASK-020 | 飞书实时收发与图片、视频预览 | in_progress | P1 | agent | 2026-12-14 | [context](context/TASK-020.md) | 真实同步、图片和视频通过，当前租户不允许本人发送授权，个人指令与 Messaging 适配器模拟验证通过，待获准服务实测 |
| TASK-021 | 兼容 Persona 进程扩展（只读连接器） | completed | P1 | agent | 2026-12-14 | [context](context/TASK-021.md) | 原版 larkx 离线归档和图片、feishu-sidebar 工具调用、全量测试和扩展并发检测通过 |
| TASK-022 | 页面管理扩展和飞书连接 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-022.md) | 本地页面管理、账号和审批测试通过，真实飞书同步正常，本人发送仍受限（TASK-020） |
| TASK-023 | 消息页移除 CLI 依赖，飞书通过 Persona 扩展接入 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-023.md) | 预览仅加载 larkx，旧来源只读，保留任务 CLI。扩展未登录，真实收发仍属 TASK-020 |
| TASK-024 | Persona 扩展消息收发验收 | blocked | P1 | agent | 2026-12-14 | [context](context/TASK-024.md) | 离线私聊与群聊文字收发、回执、防重、重启和页面交互通过。真实收发缺少获准的登录方式及测试账号 |
| TASK-025 | 消息页插件扫码登录 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-025.md) | 主预览已启用只读扫码，真实插件返回二维码，取消通过。手机确认和真实同步待用户操作 |
| TASK-026 | 预览版直连原会话，保留分支与历史恢复 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-026.md) | 全量测试、race、临时 Codex 原线程及预览页面验证通过 |
| TASK-027 | 多标签加载卡住与打开会话自动直连 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-027.md) | 多标签六连接回归、Chrome 五页、临时 Codex 自动连接和断开通过 |
| TASK-028 | 飞书渠道窗口内直接扫码 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-028.md) | 主预览验证真实二维码内嵌、切换取消。离线验证刷新和登录后显示会话，全量测试通过 |
| TASK-029 | 接入渠道目录与启停说明 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-029.md) | 主预览已验证飞书待登录和 11 个配置入口，离线验证停用、重新启用与历史去重 |
| TASK-030 | 原会话立即可输入，主动确认连接状态 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-030.md) | 慢连接草稿、发送保护、临时 Codex 和预览恢复通过 |
| TASK-031 | 飞书扫码后默认支持 Web 手动发送 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-031.md) | 主预览已加载发送能力，离线扫码、私聊与群聊、防重和拒绝测试通过。真实投递仍属 TASK-020 |
| TASK-032 | 飞书登录态持久化与断线恢复 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-032.md) | 已更新主预览。离线验证刷新、重启、崩溃、断网恢复、账号过期及退出清除 |
| TASK-033 | Persona 原会话控制与原生 Harness 方案评估 | completed | P1 | agent | 2026-12-14 | [context](context/TASK-033.md) | 源码对照、本机共享服务只读检查、协议 schema 与文档链接核对通过 |
| TASK-034 | 飞书媒体显示与内容选项 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-034.md) | 5 项显示偏好，补齐表情包索引。主预览已验证自动恢复登录、三类图片和聊天页渲染 |
| TASK-035 | 原生会话输入、队列、事件与 Claude 本人输入验证 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-035.md) | 已更新主预览。Codex 双线程、图片、技能、队列与增量通过。Claude 插件验证到本人输入记录，未验证模型回复 |
| TASK-036 | 移除旧版飞书历史来源 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-036.md) | 主预览仅保留 LarkAgentX，列表、搜索、统计、旧链接与重启登录验证通过 |
| TASK-037 | 复用 Persona 原会话交互逻辑 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-037.md) | 已更新预览。共享查询、重连与取消、Codex 双线程和 Claude 精确中断通过 |
| TASK-038 | 飞书消息回复 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-038.md) | 主预览手动发送和话题回复已取消二次确认。私聊、群聊模拟通过，真实会话仅预检和取消 |
| TASK-039 | 小刺长期记忆、主动贡献知识与研发事件自动化 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-039.md) | 已更新主预览。隔离知识与事件测试、构建、全量测试和新增竞态测试通过 |
| TASK-040 | 独立接入 Persona 的 agy 原生会话 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-040.md) | 本机预览已支持 ACP 恢复，真实隔离会话通过连接测试，模型回复受账号验证限制 |
| TASK-041 | 默认使用 Codex 与消息本人指令开关 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-041.md) | 主预览已使用 Codex，消息指令改为按会话开关。配置、接口与模拟交互验证通过 |
| TASK-042 | 链接知识源、定期同步和全库整理 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-042.md) | 主预览已更新，公开 Git、网页、隔离交互及只读归纳调度通过 |
| TASK-043 | 原会话自动接入、重连与能力声明 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-043.md) | 预览已更新。Claude 自动加载、agy 终端配对、断线重连与 ACP 提问验证通过，真实模型回复待验证 |
| TASK-044 | 飞书单篇与目录、旧仓库前缀订阅 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-044.md) | 当时的目录与迁移测试通过。仓库订阅已由 TASK-167 停用 |
| TASK-045 | Meego 需求交付工作流 | completed | P0 | agent | 2026-12-15 | [context](context/TASK-045.md) | 主预览已更新，隔离交付与恢复通过。真实业务发布需配置受保护仓库 |
| TASK-047 | 小刺工作台视觉改版 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-047.md) | 前端构建、Go 全量、交互测试与 Chrome 实测 |
| TASK-048 | LarkAgentX 飞书内置表情与回应 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-048.md) | 主预览已更新，消息正文与回应计数验证通过。上游 PR #2003 待合入 |
| TASK-049 | 小刺对话模型和推理强度选择 | completed | P0 | agent | 2026-12-15 | [context](context/TASK-049.md) | 主预览已更新，原生 Codex 参数、队列、换代和页面联动通过 |
| TASK-050 | 参考 Persona 的消息三档分拣 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-050.md) | 主预览已更新。三档筛选、已读与处理、模型回退、竞态及全量测试通过，AI 默认关闭 |
| TASK-051 | 飞书表情回应与上滑历史 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-051.md) | 预览已更新，真实飞书只读翻页、离线回应和话题回复验证通过。上游 PR #2006 |
| TASK-052 | 小刺切换原生运行时 | completed | P0 | agent | 2026-12-15 | [context](context/TASK-052.md) | 已更新主预览，Codex 与 Claude Code 切换、续聊及选模隔离通过 |
| TASK-053 | 飞书消息交互与 Persona 消息源 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-053.md) | 离线收发、真实只读翻页、重启和协议校验通过，插件 PR #2009 已合入 |
| TASK-054 | 小刺原生执行和并发调度 | completed | P0 | agent | 2026-12-15 | [context](context/TASK-054.md) | 主预览已更新，真实 Codex 插话与隔离后台审批验证通过。agy 待账号验证 |
| TASK-055 | Android 同步小刺新能力 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-055.md) | 新版预览已启用设备上报与提醒，签名 APK 模拟器及 USB 转发验证通过，实体机待接入 |
| TASK-056 | 飞书 AI 分拣独立选模 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-056.md) | 主预览默认关闭，模型目录、保存与恢复、切换取消、模拟 CLI 及页面交互通过 |
| TASK-057 | 主区会话和子任务预览 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-057.md) | 构建、Go 测试、DOM 回归、预览连接和主区会话只读验证 |
| TASK-058 | 飞书通用日程消息 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-058.md) | 本机预览已更新，历史日程标题和时间已恢复，重复读取未增加消息及未读数 |
| TASK-059 | 飞书低延迟收发、卡片和渠道核验 | completed | P1 | agent | 2026-12-15 | [context](context/TASK-059.md) | 已更新本地预览，离线收发、真实历史只读、卡片和 Discord 模拟接口通过，插件 PR #2016 已合入 |
| TASK-060 | Agent 会话整理和快速切换 | completed | P1 | agent | 2026-12-16 | [context](context/TASK-060.md) | 已更新预览，目录分组、置顶、别名、隐藏恢复、快捷查找和原生会话只读验证通过 |
| TASK-061 | 会话按时间或项目浏览 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-061.md) | 侧栏和查找区分时间与项目，前端测试与构建通过，待界面试用 |
| TASK-062 | Discord 聊天预览与实连 | blocked | P1 | agent | 2026-12-16 | [context](context/TASK-062.md) | 隔离预览和连接器测试通过，实连待 Bot 凭据 |
| TASK-066 | 飞书已读回执开关 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-066.md) | 主预览已更新，默认关闭，模拟回执通过，待真实双账号验证 |
| TASK-064 | 小刺按长期角色组织团队 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-064.md) | 模拟调度、只读复核、15 轮竞态与 Chrome 预览通过，待真实模型试用 |
| TASK-065 | 小刺目标模式、团队复核与方案比选 | completed | P1 | agent | 2026-12-17 | [context](context/TASK-065.md) | 构建、全量测试、模拟团队与控制操作、5 轮竞态和 Chrome 入口验证通过 |
| TASK-082 | 仓库初始化与历史追溯 | archived | P2 | agent | 2026-12-18 | [context](context/TASK-082.md) | 历史补录，已核对提交范围 |
| TASK-083 | 消息聚合与多设备同步 | archived | P2 | agent | 2026-12-18 | [context](context/TASK-083.md) | 历史补录，已核对提交范围 |
| TASK-084 | 平台定位与竞品调研 | archived | P2 | agent | 2026-12-18 | [context](context/TASK-084.md) | 历史补录，已核对提交范围 |
| TASK-085 | 任务执行、远程节点与审批 | archived | P2 | agent | 2026-12-18 | [context](context/TASK-085.md) | 历史补录，已核对提交范围 |
| TASK-086 | 跨设备 Agent 预设与通知 | archived | P2 | agent | 2026-12-18 | [context](context/TASK-086.md) | 历史补录，已核对提交范围 |
