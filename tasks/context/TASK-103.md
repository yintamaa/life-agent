# TASK-103 PD RSI 首次接入、Android 安装与 CLI 能力

用户要求产品负责人按 Goal 模式从真实用户缺口出发，持续对照 Persona。优先让新人接入，核验 Android 安装路径与 T3 Code、TRAE CLI 的实际支持层次。

已在本地注册产品负责人和独立验收，启动 24 轮上限的团队 Goal。首轮拆分 T3 与 TRAE 历史接入，退回只做命令探测的 TRAE 候选，要求可验证的读取路径。不会自动公开发布。

首次启动过去要手改配置，空白首页也会请求不可用的模型目录。新增 firststart、make start、首页入口和设置接入检查，按实际节点、工作区和工具给下一步，离线时跳过模型请求。只为指定的可信仓库开启所选工具，不覆盖已有配置。详见 docs/pd/README.md。

验证了独立 Go 包竞态测试、宿主初始化测试、独立组件类型检查、52 项前端测试、前端构建。隔离空白 Hub 上用 360 和 1366 宽度走默认及新版首页、指南和渠道，复现并修复模型 503。另一隔离 Hub 通过新配置连接本机 Codex，进入新会话并输入首条消息，未发送。Android 已有源码，复核本地构建 APK 的测试签名、最低系统与版本，未做真机验证。正式分发另见 TASK-104。

补上脚本化的角色安装、状态和团队目标启动。默认只看状态，显式启动后自动从三个缺口中选一项。脚本 2 项测试和实际 Hub 角色就绪检查通过。首轮使用相同的 Hub 协议直接发起，后续通过脚本可复跑。任务历史扫描全分支，已同步独立分支 TASK-104 的登记解决缺失引用。

整合 T3、TRAE 只读工具至 lifeagent 主命令和接入指南。复核指出同目录多项目、活跃 WAL 和 TRAE 列表漏检损坏历史库，已采用返工版。TRAE 读取脚本与测试统一收进 pkg/traediag，由 Go 嵌入，测试数据只进 testdata。入口、宿主职责及边界见 docs/pd/history.md。

在独立临时 HOME、无账号和仅本机回环的 T3 v0.1.11 中新建测试项目并生成一条输入，验证官方 list/show 导出和停止该隔离进程后的静态快照，均为 2 个线程、1 条消息。没有用此证明模型回复或控制能力。本机 TRAE 只有 IDE 启动器，离线格式测试 16 项通过，缺少独立 CLI 真机验证。单包竞态、Go 全量测试与 vet、前端 52 项及五宽度通过，返工后重跑命令包和两读取包。更新本机前端后，空白 Hub 两版本两宽度的接入检查和已有 Hub 新会话输入均无 5xx。独立角色仍在进行最终核对。

对照 Persona 从安装到配对的路径，再缩短源码构建前的步骤。首次配置已由独立命令合并到 lifeagent init，复用 firststart。make bundle 用系统 zip 只打包当前平台二进制、已提交的示例配置、启动脚本和说明。按 106f93f7707f 七文件差异补录自动同步。macOS arm64 使用 python3 scripts/test-local-bundle.py 加压缩包路径，校验清单、配置权限、临时 HOME 和精简 PATH 下的真实 Hub 启动与原配置保留。make test 通过。未经公证、未发布，Linux 路径未经验证。T3 返工版独立复核通过。

启动脚本在本机回环地址成功监听后才尝试打开浏览器，可设置 LIFEAGENT_NO_OPEN=1 跳过。将端口检查提前至创建数据库与调度之前。解压包自动测试关闭系统浏览器调用，覆盖端口冲突不创建数据、换端口恢复、保留配置。另用隔离 Git 目录实测 make start 指定本机 Codex，已占用端口安全失败，重复指定时拒绝覆盖。系统浏览器唤起未做桌面端到端验收。

独立复核追加复现历史库末页截断时列表仍可见。由新修复便签替代未通过的旧候选，关闭旧便签，未跳过复核或提高全局重试上限。集成共用的 SQLite 页长、文件整页数和有效库头页数校验。20 项 Python 测试覆盖末尾丢失 1 字节、半页和整页、合法页大小及旧库头。已重建本机包，重新通过解压启动、端口冲突、make test。该校验无法证明两库属于同一时间点。

新增并运行一次性 follow，绑定当前目标，成功后接续最多一轮。重点检查从空工作台到真实回复的阻断。脚本 3 项测试覆盖同名角色保护、忙碌保护、暂停或目标变化停止、通过后只发一次。UX 原定时巡检继续独立运行。

首轮团队目标第 19 轮后成功收尾，9 张便签均关闭，含被替代的旧候选。独立复核对残缺页修复建议通过，六条截断路径均拒绝。宿主再次从 Mac 包解压验证两条 T3 路径及 TRAE 诊断和测试格式。一次性接续进程已正常退出，Hub 确认第二轮团队目标 active，预算 24 轮。候选不会自动合并，安卓正式签名与 TRAE 真机验证仍未完成。

### 2026-12-20 第二轮 · 空白启动后接入本机工具

基线 88f5775899e5。参照 docs/competitive-analysis.md 的 Persona 9b5038a67（普通人、手机查看和主会话可用性）、docs/knowledge/native-harness.md 的 adb7866e8a（发现、输入和回执分开）。依据适用人群推断，无人数统计。排除 TASK-104 安装分发、T3/TRAE 只读历史、TASK-091 工作台交互、发送和恢复。

1. 默认启动后所有想用本机工具的新手都要改 YAML，阻断电脑和手机的首个任务，本地易复验。改前在隔离目录复制配置示例，临时 HOME 下运行 lifeagent init，再运行 lifeagent init -agent codex -project "$repo"（本工作树根）。实测退出 1，提示已有配置，cmp 与示例一致，node.enabled 仍为 false。接入指南 index.tsx 也只给出手改步骤。选此项。
2. 即使新装时指定工具，无已有提交的用户也无法直接开始。cmd/lifeagent/init.go 要求 Git HEAD，属于其中一部分，完全阻断，验证成本低。需要明确无项目时的隔离和写入范围。
3. 需要手机接入的用户另受限于默认回环监听和 device.enabled=false。docs/android.md 的 USB 路线也需先启用接口。可先用电脑，配对验收成本高，未接真机。

**候选**　分支 `life-agent/t261220-6603a4`，基线 `88f5775899e5cc4ebd48656d246de093ec39e6d8`。仅解决第 1 项。默认配置未改过时，在安装目录停止旧 Hub，运行 `./bin/lifeagent -open -agent codex -project "$repo"`，项目须是明确可信、已有提交的 Git 根目录。原 init 仍拒绝覆盖并给出新入口。沿用同一 Hub 和新会话流程，不新增网络配置接口。按项目规范路径与工具分开保存，避免不同项目恢复彼此的任务。代价是仍需终端，原待办不会带入；同路径换仓库、切换账号不会自动隔离。使用可信安装目录和原版示例，文件相等不证明来源。

**入口**　标准库包 pkg/firststart 使用 `CheckBlank(current, trustedTemplate)` 校验，再调用 `dir, data, err := firststart.Profile("codex", root, executable)`。宿主检查 Git、HOME、PATH，排他创建项目配置，重跑仅接受同内容。错误目录换根目录重试。配置或工具路径变化时停止，人工核对后可用 -config 打开对应文件。停止后按原方式启动即可返回。详见 README 快速开始。

**权限**　发现限工具路径、版本和 Git 根及 HEAD。读取限初始化配置和项目元信息，未取原会话或消息。项目配置允许后续新任务在指定仓库建工作树，沿用既有审批；发送须本人另行操作，未提交模型请求或外发。外部会话扫描和控制关闭，不改变登录、系统权限或手机接口。节点可用仅表示工具和工作区匹配。

**改后复核**　同一临时 HOME 和示例，改用上面新命令（实测省略 -open）。git init 的空目录退出 1，换成本工作树根后生成独立配置，再启动复用，cmp 原文件不变。沙箱拒绝监听回环端口，完整启动退出 1。未绕过。以进程内 HTTP 补验，临时库挂载前 /api/nodes 为空，挂载后唯一节点在线且项目匹配，/api/agents 唯一小刺 available，实测 codex-cli 0.179.0，仅执行 --version。未验证网页、登录、首条真实回复、Claude/agy 真机、手机配对或跨平台。下一项优先验证无已有提交用户的安全起步方案；真实回复需获准环境和用户主动发送。

- 将 pkg/firststart 的 Go 文件复制到独立空目录，go mod init example.com/check 后 GOPROXY=off go test -race ./... 通过。
- `LIFEAGENT_TEST_LOCAL_CODEX=1 go test -count=1 -v -run '^Test(Profile|Config)' ./cmd/lifeagent ./pkg/firststart` 四项通过。恢复测试含缺参、子目录、目录链接、重试和配置修改保护。真实工具测试须在有 Git HEAD 和可信 codex 的环境显式开启。
- `go build -buildvcs=false -o bin/check/after ./cmd/lifeagent` 和 `go vet ./pkg/firststart ./cmd/lifeagent` 通过。未构建前端或跑全量回归。
- 同版复核包含未跟踪测试。仓库根运行 `(git rev-parse HEAD; git ls-files -m -o --exclude-standard | LC_ALL=C sort | xargs shasum -a 256) | shasum -a 256`，对照交付摘要。未提交、未发布，待独立复核。

### 第一次返工 · 接入入口与端口恢复

改前候选 798d618d。对照 TASK-091、main 和同基线工作树目标文件差异，未见并行修改。首页「接入电脑上的 Agent」指向设置 setup=agent，未就绪时只教手改 node.enabled。包内 README.txt 只提供首次运行前的 init。端口占用统一要求停止原服务，无法判断占用者。此次限引导、错误恢复和测试，不改布局、发布及账号行为。

返工后，从首页进入设置「电脑与 Agent」的未就绪分支，或解压后读 README.txt，均可找到同一条免改 YAML 命令。停止原工作台，选择可信且已有提交的 Git 根目录，独立数据按项目与工具复用，停止后原方式返回。自定义配置仍走手工路径。未修改布局、依赖、打包清单或启动脚本行为。

端口占用无法单凭错误码判断进程身份。只在确认是自己的原工作台后等任务结束再停止。其他程序或不明占用保持运行，确认该项目工作台未运行，核对日志中独立配置的项目和工具，只改该文件 listen 端口，保留回环地址，之后用 `./bin/lifeagent -open -config "$profile"`。不覆盖默认文件，不自动换端口，不探测占用者。原有目录和配置保护继续生效。

复测（临时 HOME、隔离工作树，未登录或发送）：

- web 下 `node --experimental-strip-types --test tests/*.test.mjs` 53/53，含 onboarding 3 项，服务端渲染实际 Setup 组件并检查默认展开的未就绪说明。onboarding 单包严格类型检查、整站 tsc --noEmit 和 vite build 通过，存在大于 500 kB 的构建提示。离线安装缺少缓存，核对锁文件相同后复制本地已安装依赖到隔离目录。未实测浏览器点击与真机。
- 复用上文 Go 命令，5 项通过。新增 TestProfilePortRecovery 注入 EADDRINUSE 校验两种处理方式与实际生成的路径，EPERM 不冒充端口冲突。改独立配置端口后普通入口拒绝覆盖，显式加载成功。原配置不变。宿主 API 再次报告小刺 available，Codex CLI 0.179.0。单包竞态、go vet、go build -buildvcs=false -o bin/lifeagent ./cmd/lifeagent 通过。
- `sh scripts/local-bundle.sh` 后 `python3 scripts/test-local-bundle.py bin/life-agent-Darwin-arm64.zip --offline` 通过，检查 ZIP 四文件、README.txt 和解压初始化。移除 --offline 可复验真实非 Hub 套接字持续占用、独立配置换端口启动、原配置保留和启动器回归。本环境在测试套接字 bind 即 EPERM，未验证真实监听和 HTTP 恢复。另实测本机二进制在临时目录初始化，按上述项目命令省略 -open，独立文件 listen 从 7788 改到 7790 后指定 -config，报错地址随之切换，两次均因 EPERM 退出 1，原文件字节不变且未建库。未验证模型回复，授权边界与下一项不变。

返工涉及 web/src/packages/onboarding/index.tsx、web/tests/onboarding.test.mjs、scripts/local-bundle.sh、scripts/test-local-bundle.py、cmd/lifeagent/main.go、cmd/lifeagent/profile_test.go 和本文件。加上原候选 README.md、cmd/lifeagent/init.go、pkg/firststart/start.go、pkg/firststart/start_test.go 共 11 份源码和文档，沿用上文摘要算法。仅保留本地测试构建供核对，未发布。
